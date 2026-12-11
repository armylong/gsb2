"""列式批量引擎: 紧凑 numpy 存储 + 跨工位深度波向量化。

:class:`~thermal.batch.BatchEngine` 用 Python dict 承载每个待处理小段,
百万小段会产生百万个 Python 对象, 峰值内存失控、且向量化被逐段调度开销
吃掉。本模块换一套列式布局:

* 每个工位生命周期只持有少量紧凑 numpy 数组(发射概率矩阵、kind/seq/
  confirm 列), 没有逐段 Python dict;
* 正常加工小段按"相对深度"组织成跨工位深度波, 一次矩阵运算推进一批工位;
* 填充 / 停机 / 乱序缺口是少数事件, 退回单工位标量慢路径处理, 数值原语
  仍来自同一个 :class:`~thermal.model.ProcessModel`, 结果与参考路径一致。

语义(去重、填充、停机断链、确认点、缺历史、回填只替换未定结果、槽位
代次隔离)与 :class:`~thermal.batch.BatchEngine` 完全相同, 两者在测试中
交叉校验。
"""

from __future__ import annotations

from collections.abc import Callable, Iterable

import numpy as np

from .model import ProcessModel
from .records import Flag, Kind, SegmentRecord, SegmentResult, one_hot

Sink = Callable[[str, SegmentResult], None]


class _Column:
    """单个工位生命周期的列式状态。"""

    __slots__ = (
        "station",
        "generation",
        "K",
        "belief",
        "frontier",
        "started",  # None=从未开工 False=历史丢失 True=链连续
        # 已接收但尚未最终化的小段, 按 seq_no 升序紧凑存放
        "seq",
        "kind",
        "confirm",
        "emit",
        "n",
        # 缺口期临时结果(列式, 不产生逐段 Python 对象):
        # tent_seqs 与 tent_probs/tent_flags 行对齐
        "tent_seqs",
        "tent_probs",
        "tent_flags",
        "tent_n",
        "tent_dirty",
        "n_results",
    )

    def __init__(self, station, generation, K):
        self.station = station
        self.generation = generation
        self.K = K
        self.belief = np.zeros(K, dtype=np.float64)
        self.frontier = -1
        self.started: bool | None = None
        self.seq = np.empty(0, dtype=np.int64)
        self.kind = np.empty(0, dtype=np.int8)
        self.confirm = np.empty(0, dtype=np.int64)  # -1 表示无确认
        self.emit = np.empty((0, K), dtype=np.float64)
        self.n = 0
        self.tent_seqs = np.empty(0, dtype=np.int64)
        self.tent_probs = np.empty((0, K), dtype=np.float64)
        self.tent_flags = np.empty(0, dtype=np.int32)
        self.tent_n = 0
        self.tent_dirty = False
        self.n_results = 0

    def _tent_sort(self) -> None:
        if self.tent_dirty and self.tent_n > 1:
            order = np.argsort(self.tent_seqs[: self.tent_n], kind="stable")
            self.tent_seqs[: self.tent_n] = self.tent_seqs[order]
            self.tent_probs[: self.tent_n] = self.tent_probs[order]
            self.tent_flags[: self.tent_n] = self.tent_flags[order]
        self.tent_dirty = False

    def capacity_grow(self, extra: int) -> None:
        """按需扩容(倍增),  amortized O(1)。"""
        need = self.n + extra
        if need <= self.seq.shape[0]:
            return
        cap = max(need, self.seq.shape[0] * 2, 4)
        self.seq = np.resize(self.seq, cap)
        self.kind = np.resize(self.kind, cap)
        self.confirm = np.resize(self.confirm, cap)
        self.emit = np.resize(self.emit, (cap, self.K))

    def _tent_grow(self, extra: int) -> None:
        need = self.tent_n + extra
        if need <= self.tent_seqs.shape[0]:
            return
        cap = max(need, self.tent_seqs.shape[0] * 2, 4)
        self.tent_seqs = np.resize(self.tent_seqs, cap)
        self.tent_probs = np.resize(self.tent_probs, (cap, self.K))
        self.tent_flags = np.resize(self.tent_flags, cap)

    def tent_index(self, seq_no) -> int:
        """返回某 seq 在临时区的行号(不存在返回 -1), 临时区按 seq 升序。"""
        if self.tent_n == 0:
            return -1
        self._tent_sort()
        pos = np.searchsorted(self.tent_seqs[: self.tent_n], seq_no)
        if pos < self.tent_n and int(self.tent_seqs[pos]) == seq_no:
            return int(pos)
        return -1

    def tent_remove(self, seq_no) -> bool:
        pos = self.tent_index(seq_no)
        if pos < 0:
            return False
        last = self.tent_n - 1
        if pos != last:  # 末尾行覆盖删除, 置脏; 下次查找前重排
            self.tent_seqs[pos] = self.tent_seqs[last]
            self.tent_probs[pos] = self.tent_probs[last]
            self.tent_flags[pos] = self.tent_flags[last]
            self.tent_dirty = True
        self.tent_n -= 1
        return True

    def tent_append(self, seq_no, probs, flags) -> None:
        self._tent_grow(1)
        i = self.tent_n
        self.tent_seqs[i] = seq_no
        self.tent_probs[i] = probs
        self.tent_flags[i] = flags
        self.tent_n += 1
        self.tent_dirty = True  # 追加也可能破坏有序(回填后重新临时产出时)

    def append(self, seq_no, kind, confirm, emit) -> None:
        self.capacity_grow(1)
        i = self.n
        self.seq[i] = seq_no
        self.kind[i] = kind
        self.confirm[i] = -1 if confirm is None else confirm
        if kind == Kind.NORMAL:
            self.emit[i] = emit
        self.n += 1

    def compact(self, drop: int) -> None:
        """丢弃前 drop 条已最终化记录, 回收列空间。"""
        if drop <= 0:
            return
        self.seq = self.seq[drop:]
        self.kind = self.kind[drop:]
        self.confirm = self.confirm[drop:]
        self.emit = self.emit[drop:]
        self.n -= drop


class ColumnarBatchEngine:
    """列式布局的多工位批量引擎, API 与 :class:`BatchEngine` 对齐。"""

    def __init__(self, model: ProcessModel, sink: Sink | None = None):
        self.model = model
        self.K = model.K
        self._sink: Sink = sink if sink is not None else (lambda kind, r: None)
        self._cols: dict[tuple[object, int], _Column] = {}
        # 去重不再用全局 Python tuple 集合(百万 tuple 上百 MB);
        # 改为每列用紧凑 numpy seq 数组做 np.isin 判定, 见 _dedupe。

    @property
    def active_stations(self) -> int:
        return len(self._cols)

    def release(self, station, generation) -> None:
        col = self._cols.pop((station, generation), None)
        if col is not None:
            col.tent_n = 0
            col.tent_dirty = False

    def _col_for(self, rec) -> _Column:
        key = (rec.station, rec.generation)
        col = self._cols.get(key)
        if col is None:
            col = _Column(rec.station, rec.generation, self.K)
            self._cols[key] = col
        return col

    # ------------------------------------------------------------------ #
    # 入口
    # ------------------------------------------------------------------ #
    def ingest(self, records: Iterable[SegmentRecord]) -> list[SegmentResult]:
        return self._run(records, vectorized=False)

    def ingest_vectorized(self, records: Iterable[SegmentRecord]) -> list[SegmentResult]:
        return self._run(records, vectorized=True)

    def ingest_arrays(
        self,
        station,
        generation: int,
        seq_no: np.ndarray,
        features: np.ndarray,
        kind: np.ndarray | None = None,
        confirm: np.ndarray | None = None,
    ) -> list[SegmentResult]:
        """高速流式入口: 直接喂某工位一批小段的 numpy 数组, 不构造逐段对象。

        参数
        ----
        seq_no: (L,) 本批各段原始作品编号(可乱序, 内部按列排序归位)。
        features: (L, F) 特征矩阵; 非 NORMAL 段对应行被忽略。
        kind: (L,) 段性质, 缺省全为 NORMAL。
        confirm: (L,) 确认点标签, -1 或 None 元素表示无确认。

        返回本批新产出的结果(同时走构造 sink)。处理完的连续段立即 compact
        回收, 故常驻内存只与"在途工位数 × 未消化窗口"相关, 不随总段数增长。
        """
        seq_no = np.asarray(seq_no, dtype=np.int64)
        features = np.asarray(features, dtype=np.float64)
        L = seq_no.shape[0]
        if kind is None:
            kind = np.full(L, Kind.NORMAL, dtype=np.int8)
        else:
            kind = np.asarray(kind, dtype=np.int8)
        if confirm is None:
            confirm = np.full(L, -1, dtype=np.int64)
        else:
            confirm = np.asarray(confirm)
            # 兼容 object 数组里的 None 元素: 统一映射为 -1 哨兵
            if confirm.dtype == object:
                confirm = np.array([-1 if c is None else int(c) for c in confirm])
            confirm = confirm.astype(np.int64, copy=False)

        col = self._cols.get((station, generation))
        if col is None:
            col = _Column(station, generation, self.K)
            self._cols[(station, generation)] = col

        # 去重: 已最终化(seq<=frontier)、已在列中(历史批次待处理)或本批内
        # 重复的 seq 一律剔除, 不进入列、不移位。用紧凑 numpy 判定, 不保留
        # 全局 Python tuple 集合。
        finalized = seq_no <= col.frontier
        if col.n:
            seen_hist = np.isin(seq_no, col.seq[: col.n])
        else:
            seen_hist = np.zeros(L, dtype=bool)
        # 本批内部去重: 保留每个 seq 的首次出现
        _, first_idx = np.unique(seq_no, return_index=True)
        first_mask = np.zeros(L, dtype=bool)
        first_mask[first_idx] = True
        keep_arr = np.nonzero(~finalized & ~seen_hist & first_mask)[0]
        if keep_arr.size == 0:
            return []
        seq_no = seq_no[keep_arr]
        kind = kind[keep_arr]
        confirm = confirm[keep_arr]
        features = features[keep_arr]

        # 仅对 NORMAL 段批量算发射概率
        normal_mask = kind == Kind.NORMAL
        emits = np.zeros((seq_no.shape[0], self.K), dtype=np.float64)
        if normal_mask.any():
            emits[normal_mask] = self.model.emission(features[normal_mask])

        emitted: list[SegmentResult] = []

        def both(word: str, r: SegmentResult) -> None:
            emitted.append(r)
            self._sink(word, r)

        # 追加到列(扩容倍增), 再排序归位
        col.capacity_grow(seq_no.shape[0])
        end = col.n + seq_no.shape[0]
        col.seq[col.n:end] = seq_no
        col.kind[col.n:end] = kind
        col.confirm[col.n:end] = confirm
        col.emit[col.n:end] = emits
        col.n = end
        self._sort_column(col)

        self._drain_vectorized([col], both)
        return emitted


    def _run(self, records, vectorized: bool) -> list[SegmentResult]:
        records = list(records)
        emitted: list[SegmentResult] = []

        def both(kind: str, r: SegmentResult) -> None:
            emitted.append(r)
            self._sink(kind, r)

        records.sort(key=lambda r: (str(r.station), r.generation, r.seq_no))
        self._precompute_emissions(records)

        touched: dict[tuple[object, int], _Column] = {}
        # 先按列收集本批记录, 再用每列 numpy seq 去重(不使用全局 Python 集合)
        grouped: dict[tuple[object, int], list] = {}
        for rec in records:
            grouped.setdefault((rec.station, rec.generation), []).append(rec)

        for key, recs in grouped.items():
            col = self._cols.get(key)
            if col is None:
                col = _Column(key[0], key[1], self.K)
                self._cols[key] = col
            existing = set(col.seq[: col.n].tolist())
            seen_local: set[int] = set()
            for rec in recs:
                # 已最终化 / 待处理 / 本批重复 均视为重复, 静默且不移位
                if (
                    rec.seq_no <= col.frontier
                    or rec.seq_no in existing
                    or rec.seq_no in seen_local
                ):
                    continue
                seen_local.add(rec.seq_no)
                col.append(
                    rec.seq_no,
                    int(rec.kind),
                    rec.confirm,
                    rec.emission if rec.kind == Kind.NORMAL else None,
                )
            touched[key] = col

        ordered_cols = list(touched.values())
        # 列内按 seq 排序(上传可能乱序), 保持紧凑升序
        for col in ordered_cols:
            self._sort_column(col)

        if vectorized:
            self._drain_vectorized(ordered_cols, both)
        else:
            for col in ordered_cols:
                self._drain_scalar(col, both)
        return emitted

    def _precompute_emissions(self, records) -> None:
        idx = [
            i
            for i, r in enumerate(records)
            if r.kind == Kind.NORMAL and r.emission is None and r.features is not None
        ]
        if not idx:
            return
        X = np.stack([records[i].features for i in idx]).astype(np.float64)
        E = self.model.emission(X)
        for k, i in enumerate(idx):
            records[i].emission = E[k]

    @staticmethod
    def _sort_column(col: _Column) -> None:
        if col.n < 2:
            return
        order = np.argsort(col.seq[: col.n], kind="stable")
        col.seq[: col.n] = col.seq[order]
        col.kind[: col.n] = col.kind[order]
        col.confirm[: col.n] = col.confirm[order]
        col.emit[: col.n] = col.emit[order]

    # ------------------------------------------------------------------ #
    # 标量慢路径(也用于回填与特殊段), 与参考路径同运算
    # ------------------------------------------------------------------ #
    def _drain_scalar(self, col: _Column, sink: Sink) -> None:
        # 回填: 此前有缺口且本次补齐(列头重新接得上 frontier)
        if col.tent_n > 0 and col.n and int(col.seq[0]) == col.frontier + 1:
            self._backfill(col, sink)
            return
        self._finalize_scalar(col, sink)
        # 连续段耗尽后仍是缺口: 对缺口之后的已到段临时产出
        if self._has_gap(col):
            self._tentative(col, sink)

    def _has_gap(self, col: _Column) -> bool:
        return col.n > 0 and int(col.seq[0]) != col.frontier + 1

    def _finalize_scalar(self, col: _Column, sink: Sink) -> None:
        m = self.model
        drop = 0
        i = 0
        while i < col.n:
            seq_no = int(col.seq[i])
            if seq_no != col.frontier + 1:
                break  # 缺口
            kind = int(col.kind[i])
            if kind == Kind.FILL:
                col.frontier = seq_no
                i += 1
                drop = i
                continue
            if kind == Kind.STOP:
                col.belief = np.zeros(self.K, dtype=np.float64)
                col.started = False
                col.frontier = seq_no
                i += 1
                drop = i
                continue
            missing = col.started is False
            if col.started is not True:
                col.belief = m.initial_belief()
                col.started = True
            confirm = int(col.confirm[i])
            if confirm >= 0:
                probs = one_hot(confirm, self.K)
                flags = Flag.CONFIRMED
            else:
                probs = m.filter_step(col.belief, col.emit[i])
                flags = Flag.NONE
            if missing:
                flags |= Flag.MISSING_HISTORY
            col.belief = probs
            col.frontier = seq_no
            col.n_results += 1
            was_tent = col.tent_remove(seq_no)
            word = "revised" if was_tent else "final"
            sink(word, SegmentResult(col.station, seq_no, probs, flags, col.generation))
            i += 1
            drop = i
        col.compact(drop)

    def _tentative(self, col: _Column, sink: Sink) -> None:
        m = self.model
        # 列头即缺口之后第一个已到段(列已升序; 更深缺口在循环里 break)。
        # 临时链从列头开始, 而非从缺失的 gap 段开始。结果写入列式临时区,
        # 不产生逐段 Python 对象。
        temp_belief = m.initial_belief()
        i = 0
        expect = int(col.seq[0])
        while i < col.n:
            seq_no = int(col.seq[i])
            if seq_no != expect:
                break  # 更深缺口
            kind = int(col.kind[i])
            if kind == Kind.FILL:
                expect += 1
                i += 1
                continue
            if kind == Kind.STOP:
                temp_belief = m.initial_belief()
                expect += 1
                i += 1
                continue
            confirm = int(col.confirm[i])
            if confirm >= 0:
                probs = one_hot(confirm, self.K)
                flags = int(Flag.CONFIRMED | Flag.MISSING_HISTORY)
            else:
                probs = m.filter_step(temp_belief, col.emit[i])
                flags = int(Flag.MISSING_HISTORY)
            temp_belief = probs
            col.tent_append(seq_no, probs, flags)
            sink(
                "tentative",
                SegmentResult(col.station, seq_no, probs, flags, col.generation),
            )
            expect += 1
            i += 1
        # 临时段同时保留在主列里(回填时要重算), 不做 compact。

    def _backfill(self, col: _Column, sink: Sink) -> None:
        self._finalize_scalar(col, sink)
        if self._has_gap(col):
            self._tentative(col, sink)

    # ------------------------------------------------------------------ #
    # 向量化快路径: 连续段整段批量滤波
    # ------------------------------------------------------------------ #
    def _normal_run_len(self, col: _Column) -> int:
        """从列头开始、seq 连续且全部为正常段(无确认点)的长度。"""
        if col.n == 0 or int(col.seq[0]) != col.frontier + 1:
            return 0
        length = 0
        expect = col.frontier + 1
        for i in range(col.n):
            if int(col.seq[i]) != expect or int(col.kind[i]) != Kind.NORMAL:
                break
            if int(col.confirm[i]) >= 0:
                break
            length += 1
            expect += 1
        return length

    def _filter_run(
        self, col: _Column, run_len: int, sink: Sink, base_missing: bool
    ) -> None:
        """对列头前 run_len 个连续正常段一次性批量滤波。

        逐段仍是"预测-加权-归一化", 但把整条 run 的发射概率作为 (L,K)
        矩阵参与运算, 用 Python 循环 L 次但每次是 numpy 向量级操作,
        避免跨工位深度波那种大量 (B,K) 小矩阵的调度开销。
        """
        m = self.model
        missing = col.started is False or base_missing
        if col.started is not True:
            col.belief = m.initial_belief()
            col.started = True
        belief = col.belief
        emits = col.emit[:run_len]
        for t in range(run_len):
            belief = m.filter_step(belief, emits[t])
            seq_no = int(col.seq[t])
            flags = Flag.MISSING_HISTORY if (missing and t == 0) else Flag.NONE
            was_tent = col.tent_remove(seq_no)
            word = "revised" if was_tent else "final"
            col.n_results += 1
            sink(
                word,
                SegmentResult(col.station, seq_no, belief, flags, col.generation),
            )
        col.belief = belief
        col.frontier = int(col.seq[run_len - 1])
        col.compact(run_len)

    def _step_one_scalar(self, col: _Column, sink: Sink) -> None:
        """处理列头单个连续正常段(允许带确认点), 运算与参考路径一致。"""
        m = self.model
        seq_no = int(col.seq[0])
        missing = col.started is False
        if col.started is not True:
            col.belief = m.initial_belief()
            col.started = True
        confirm = int(col.confirm[0])
        if confirm >= 0:
            probs = one_hot(confirm, self.K)
            flags = Flag.CONFIRMED
        else:
            probs = m.filter_step(col.belief, col.emit[0])
            flags = Flag.NONE
        if missing:
            flags |= Flag.MISSING_HISTORY
        col.belief = probs
        col.frontier = seq_no
        col.n_results += 1
        was_tent = col.tent_remove(seq_no)
        word = "revised" if was_tent else "final"
        sink(word, SegmentResult(col.station, seq_no, probs, flags, col.generation))
        col.compact(1)

    def _drain_vectorized(self, cols: list[_Column], sink: Sink) -> None:
        # 0) 回填(此前缺口本次补齐): 单工位标量重算, 数值原语一致
        for col in cols:
            if col.tent_n > 0 and col.n and int(col.seq[0]) == col.frontier + 1:
                self._backfill(col, sink)

        # 每个工位反复: 连续正常段整段批量算; 填充/停机标量处理; 缺口退出。
        remaining = [c for c in cols if c.n > 0]
        progressed = True
        while progressed and remaining:
            progressed = False
            next_remaining: list[_Column] = []
            for col in remaining:
                if col.n == 0:
                    continue
                head_seq = int(col.seq[0])
                if head_seq != col.frontier + 1:
                    continue  # 缺口: 留给临时产出
                kind = int(col.kind[0])
                if kind == Kind.FILL:
                    col.frontier = head_seq
                    col.compact(1)
                    progressed = True
                    if col.n:
                        next_remaining.append(col)
                    continue
                if kind == Kind.STOP:
                    col.belief = np.zeros(self.K, dtype=np.float64)
                    col.started = False
                    col.frontier = head_seq
                    col.compact(1)
                    progressed = True
                    if col.n:
                        next_remaining.append(col)
                    continue
                # 列头是连续正常段: 先尝试整段批量滤波
                run_len = self._normal_run_len(col)
                if run_len:
                    self._filter_run(col, run_len, sink, base_missing=False)
                    progressed = True
                    if col.n:
                        next_remaining.append(col)
                else:
                    # 列头是正常段但带确认点(run 不吸收它): 逐行标量处理一格,
                    # 下一轮继续, 确保不丢段。
                    self._step_one_scalar(col, sink)
                    progressed = True
                    if col.n:
                        next_remaining.append(col)
            remaining = next_remaining

        # 连续最终化结束: 仍有缺口的工位产出临时结果
        for col in cols:
            if self._has_gap(col):
                self._tentative(col, sink)
