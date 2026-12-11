"""批量路径: 多工位并行的在线滤波引擎。

与参考路径(:mod:`thermal.reference`)共用 :class:`~thermal.model.ProcessModel`
的同一组数值原语, 但把"逐工位、逐小段"的推进组织成跨工位的向量化批次,
并处理参考路径不需要关心的工程问题:

1. **乱序与局部重叠** —— 上传段的记录顺序可互相打乱, 同一 ``seq_no`` 可能
   重复上报。引擎以原始作品编号为准归位, 重复上报只标记 DUPLICATE, 不会
   让后续确认移位。
2. **填充 vs 真停机** —— 填充位置不产出概率且不触碰信念; 真停机断开历史
   链, 下一段从先验重新开始并标记缺历史。
3. **槽位复用** —— 工位以 ``(station, generation)`` 标识一个生命周期。
   标记完成的工位释放后, 新工位占用同一槽位(代次 +1)时拿到全新状态,
   概率不受前一个工位影响。
4. **缺历史显式标记 / 后补只替换未定结果** —— 缺口期间先按缺历史临时产出
   (tentative, 带 MISSING_HISTORY); 补齐后从缺口处重算, 只替换尚未确定的
   临时结果。已经最终化、且其下游也已消费的结果保持不变。

内存: 每个在途工位只保存当前信念(K 个 float64)、紧凑的乱序缺口表, 以及
缺口之后尚未确定的少量临时结果; 不保存整条历史链, 因此在途上千工位、
百万小段时峰值额外内存有界。
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Sequence

import numpy as np

from .model import ProcessModel
from .records import Flag, Kind, SegmentRecord, SegmentResult, StationState, one_hot

# 结果回调: 每产出/修订一个真实小段就回调一次。
# kind: "final" = 已最终化; "tentative" = 缺历史的临时结果;
#       "revised"  = 回填后对临时结果的替换(只针对尚未确定者)。
Sink = Callable[[str, SegmentResult], None]


def _collector():
    """返回 (结果列表, sink)。重复 seq_no 的修订就地替换, 保留首见顺序。"""
    out: list[SegmentResult] = []
    index: dict[tuple[object, int], int] = {}

    def sink(kind: str, r: SegmentResult) -> None:
        key = (r.station, r.seq_no)
        if kind == "tentative" and key not in index:
            index[key] = len(out)
            out.append(r)
        elif kind in ("revised", "final"):
            pos = index.get(key)
            if pos is None:
                index[key] = len(out)
                out.append(r)
            else:
                out[pos] = r
        else:  # pragma: no cover - 防御
            index[key] = len(out)
            out.append(r)

    return out, sink


class BatchEngine:
    """接收乱序批量上报、向量化推进的多工位引擎。"""

    def __init__(self, model: ProcessModel, sink: Sink | None = None):
        self.model = model
        self.K = model.K
        self._sink: Sink = sink if sink is not None else _collector()[1]
        self._states: dict[tuple[object, int], StationState] = {}
        # 已见过的 (工位, 代次, seq_no), 用于重复上报去重
        self._seen: set[tuple[object, int, int]] = set()

    # ------------------------------------------------------------------ #
    # 工位生命周期
    # ------------------------------------------------------------------ #
    def release(self, station: object, generation: int) -> None:
        """显式释放一个工位生命周期, 回收其全部状态。

        之后同一 ``station`` 以更大代次上报时, 会得到干净的新状态,
        不受被释放工位历史的影响。
        """
        key = (station, generation)
        st = self._states.pop(key, None)
        if st is not None:
            st.pending.clear()
            if getattr(st, "tentative", None) is not None:
                st.tentative.clear()
        self._seen = {
            s for s in self._seen if not (s[0] == station and s[1] == generation)
        }

    def _state_for(self, rec: SegmentRecord) -> StationState:
        key = (rec.station, rec.generation)
        st = self._states.get(key)
        if st is None:
            st = StationState(
                station=rec.station,
                generation=rec.generation,
                K=self.K,
                belief=np.zeros(self.K, dtype=np.float64),
            )
            # 缺口之后、尚未最终化的临时结果: seq_no -> SegmentResult
            st.tentative = {}
            self._states[key] = st
        return st

    @property
    def active_stations(self) -> int:
        return len(self._states)

    # ------------------------------------------------------------------ #
    # 入口
    # ------------------------------------------------------------------ #
    def ingest(self, records: Iterable[SegmentRecord]) -> list[SegmentResult]:
        """喂入一批(可乱序、可重叠)小段, 返回当前已产出的结果快照。

        结果同时通过构造时给定的 sink 回调(含 tentative / revised / final)。
        重复上报不会再次产出, 也不会移动任何编号。
        """
        emitted, local_sink = _collector()

        def both(kind: str, r: SegmentResult) -> None:
            local_sink(kind, r)
            self._sink(kind, r)

        records = self._normalize(records)
        for rec in records:
            st = self._state_for(rec)
            key = (rec.station, rec.generation, rec.seq_no)
            if key in self._seen:
                # 重复上报: 静默忽略, 不改 frontier / 信念 / 编号
                continue
            self._seen.add(key)
            st.pending[rec.seq_no] = self._make_payload(rec)

        for key in self._groups(records):
            self._drain(self._states[key], both)
        return emitted

    def ingest_vectorized(self, records: Iterable[SegmentRecord]) -> list[SegmentResult]:
        """与 :meth:`ingest` 语义一致, 跨工位同深度批量滤波的高速路径。

        向量化只改变运算组织(多个工位同一步同时算), 每个工位的
        预测-加权-归一化仍走 :meth:`ProcessModel.filter_batch`, 逐行求和
        顺序与单工位 :meth:`ProcessModel.filter_step` 一致, 结果相同。
        """
        emitted, local_sink = _collector()

        def both(kind: str, r: SegmentResult) -> None:
            local_sink(kind, r)
            self._sink(kind, r)

        records = self._normalize(records)
        touched: set[tuple[object, int]] = set()
        for rec in records:
            st = self._state_for(rec)
            touched.add((rec.station, rec.generation))
            key = (rec.station, rec.generation, rec.seq_no)
            if key in self._seen:
                continue
            self._seen.add(key)
            st.pending[rec.seq_no] = self._make_payload(rec)

        self._drain_vectorized([self._states[k] for k in touched], both)
        return emitted

    # ------------------------------------------------------------------ #
    # 公共辅助
    # ------------------------------------------------------------------ #
    def _normalize(self, records: Iterable[SegmentRecord]) -> list[SegmentRecord]:
        records = list(records)
        records.sort(key=lambda r: (str(r.station), r.generation, r.seq_no))
        self._precompute_emissions(records)
        return records

    @staticmethod
    def _groups(records: Sequence[SegmentRecord]) -> list[tuple[object, int]]:
        keys: list[tuple[object, int]] = []
        seen: set[tuple[object, int]] = set()
        for r in records:
            k = (r.station, r.generation)
            if k not in seen:
                seen.add(k)
                keys.append(k)
        return keys

    def _precompute_emissions(self, records: Sequence[SegmentRecord]) -> None:
        """对所有只给了特征的小段批量算发射概率, 回填到记录上。"""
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
    def _make_payload(rec: SegmentRecord) -> dict:
        return {
            "kind": int(rec.kind),
            "emit": None
            if rec.kind != Kind.NORMAL
            else np.asarray(rec.emission, dtype=np.float64),
            "confirm": rec.confirm,
            "seq_no": rec.seq_no,
        }

    # ------------------------------------------------------------------ #
    # 单工位推进: 连续最终化 + 缺口临时产出 + 回填只替换未定结果
    # ------------------------------------------------------------------ #
    def _next_seq(self, st: StationState) -> int:
        return st.frontier + 1

    def _drain(self, st: StationState, sink: Sink) -> None:
        """处理一个工位的全部已就绪小段, 覆盖三种情形:

        1. 从 frontier+1 连续无缺口 -> 直接最终化;
        2. frontier+1 缺失但后面有段 -> 缺口段临时产出(MISSING_HISTORY);
        3. 之前留下的缺口这次补齐 -> 从缺口重算, 只替换未定临时结果。
        """
        # 若此前有缺口(存在 tentative), 且这次缺口已补齐, 先做回填重算。
        if st.tentative and (st.frontier + 1) in st.pending:
            self._backfill(st, sink)
            return
        # 正常连续最终化
        self._finalize_run(st, sink)
        # 连续段耗尽后若仍是缺口, 对缺口之后的已到段临时产出
        gap = st.frontier + 1
        if st.pending and gap not in st.pending:
            self._produce_tentative(st, sink, self.model, gap)

    def _finalize_run(self, st: StationState, sink: Sink) -> None:
        """连续消费从 frontier+1 开始、中间无缺口的小段并最终化。"""
        m = self.model
        seq = self._next_seq(st)
        while True:
            p = st.pending.get(seq)
            if p is None:
                break
            st.pending.pop(seq)
            self._apply_final(st, p, sink, m)
            seq = self._next_seq(st)

    def _apply_final(
        self,
        st: StationState,
        p: dict,
        sink: Sink,
        m: ProcessModel,
    ) -> None:
        """把一个连续(无缺口)小段最终化, 运算与参考路径完全一致。"""
        kind = p["kind"]
        seq_no = p["seq_no"]

        if kind == Kind.FILL:
            st.frontier = seq_no  # 无概率, 不触碰信念
            return
        if kind == Kind.STOP:
            st.belief = np.zeros(self.K, dtype=np.float64)
            st.started = False  # 历史丢失(区别于从未开工的 None)
            st.frontier = seq_no
            return

        # 仅"历史丢失"(停机后重启/中途接入)才标缺历史; 从未开工(None)首段正常
        missing = st.started is False
        if st.started is not True:
            st.belief = m.initial_belief()
            st.started = True
        emit = p["emit"]
        if p["confirm"] is not None:
            probs = one_hot(p["confirm"], self.K)
            flags = Flag.CONFIRMED
        else:
            probs = m.filter_step(st.belief, emit)
            flags = Flag.NONE
        if missing:
            flags |= Flag.MISSING_HISTORY

        st.belief = probs
        st.frontier = seq_no
        st.n_results += 1
        # 若该 seq 之前有临时结果, 这是修订; 否则为首次最终化
        kind_word = "revised" if seq_no in st.tentative else "final"
        if seq_no in st.tentative:
            st.tentative.pop(seq_no)
        res = SegmentResult(st.station, seq_no, probs, flags, st.generation)
        sink(kind_word, res)

    def _produce_tentative(
        self,
        st: StationState,
        sink: Sink,
        m: ProcessModel,
        gap: int,
    ) -> None:
        """缺口 ``gap`` 未到: 对其后已到的真实段用先验临时计算并标记。

        缺口段本身缺失, 因此从 ``gap`` 之后第一个已到段开始; 临时链独立
        于已最终化信念(用局部 ``temp_belief``), 不推进 ``frontier``、不
        改变正式 ``belief``。只处理从该段起连续存在的段, 遇到更深的缺口
        就停下等待。结果存于 ``st.tentative``, 缺口补齐后由
        :meth:`_backfill` 重算替换。
        """
        # 找到缺口之后第一个已到的 seq 作为临时链起点
        start = gap
        while start not in st.pending:
            start += 1
            # pending 非空且 seq 有上界, 必然能找到, 此处仅防御
            if start > st.frontier + 1 + len(st.pending) + 1:
                return

        temp_belief = m.initial_belief()
        seq = start
        while True:
            p = st.pending.get(seq)
            if p is None:
                break  # 更深的缺口: 保持等待
            if p["kind"] == Kind.FILL:
                # 填充不产出; 临时链中直接跳过(不改变 temp_belief)
                seq += 1
                continue
            if p["kind"] == Kind.STOP:
                # 临时视角里遇到停机: 临时链断开, 后续段重新以先验临时启动
                temp_belief = m.initial_belief()
                seq += 1
                continue
            if p["confirm"] is not None:
                probs = one_hot(p["confirm"], self.K)
                flags = Flag.CONFIRMED | Flag.MISSING_HISTORY
            else:
                probs = m.filter_step(temp_belief, p["emit"])
                flags = Flag.MISSING_HISTORY
            temp_belief = probs
            res = SegmentResult(st.station, seq, probs, flags, st.generation)
            st.tentative[seq] = res
            sink("tentative", res)
            seq += 1

    def _backfill(self, st: StationState, sink: Sink) -> None:
        """缺口补齐后重算: 只替换尚未最终化的临时结果。

        已经最终化(frontier 以内)的结果不动; 从新的 frontier 连续推进,
        凡 seq 命中 tentative 的就发 revised 替换, 其余正常 final。
        若连续段耗尽后仍有更深的缺口, 对其后剩余段重新临时产出。
        """
        # pending 里补齐的段会让 _finalize_run 一路消费;
        # 原先的临时结果在 _apply_final 中通过 tentative 命中发 revised。
        self._finalize_run(st, sink)
        # 最终化后若仍有缺口(更深的缺口), 对剩余段重新产出临时结果
        gap = st.frontier + 1
        if st.pending and gap not in st.pending:
            self._produce_tentative(st, sink, self.model, gap)

    # ------------------------------------------------------------------ #
    # 跨工位向量化推进
    # ------------------------------------------------------------------ #
    def _drain_vectorized(
        self,
        states: list[StationState],
        sink: Sink,
    ) -> None:
        m = self.model

        # 0) 回填: 此前有缺口的工位, 若本次缺口已补齐, 先重算替换未定结果。
        #    重算本质是单工位连续推进, 直接复用标量 finalize 即可, 数值原语相同。
        for st in states:
            if st.tentative and (st.frontier + 1) in st.pending:
                self._backfill(st, sink)

        # 反复扫描: 每轮处理所有工位"当前可连续推进的下一个真实段"。
        # 填充/停机在扫描内即时处理; 缺口工位自然退出, 不会死循环。
        while True:
            batch_states: list[StationState] = []
            batch_payload: list[dict] = []
            idle = True

            for st in states:
                seq = st.frontier + 1
                p = st.pending.get(seq)
                if p is None:
                    continue  # 缺口或已耗尽: 该工位本轮退出
                idle = False
                if p["kind"] == Kind.FILL:
                    st.pending.pop(seq)
                    st.frontier = seq
                    continue
                if p["kind"] == Kind.STOP:
                    st.pending.pop(seq)
                    st.belief = np.zeros(self.K, dtype=np.float64)
                    st.started = False
                    st.frontier = seq
                    continue
                batch_states.append(st)
                batch_payload.append(p)

            if idle:
                break  # 所有工位都没有连续就绪段 -> 进入缺口临时产出阶段
            if not batch_states:
                continue  # 本轮只推进了填充/停机, 重新扫描

            B = len(batch_states)
            beliefs = np.stack([st.belief for st in batch_states])
            emits = np.stack([p["emit"] for p in batch_payload])
            # 需要用先验初始化的: 从未开工(None)或历史丢失(False)
            need_init = np.array([st.started is not True for st in batch_states])
            # 只有历史丢失(False)才显式标缺历史; 从未开工的首段不标
            missing_mask = np.array(
                [st.started is False for st in batch_states]
            )
            if need_init.any():
                priors = np.tile(m.initial_belief(), (int(need_init.sum()), 1))
                beliefs[need_init] = priors

            confirms = [p["confirm"] for p in batch_payload]
            has_confirm = np.array([c is not None for c in confirms])
            new_beliefs = m.filter_batch(beliefs, emits)
            for idx, c in enumerate(confirms):
                if c is not None:
                    new_beliefs[idx] = one_hot(c, self.K)

            for idx, (st, p) in enumerate(
                zip(batch_states, batch_payload, strict=True)
            ):
                seq_no = p["seq_no"]
                st.belief = new_beliefs[idx]
                st.started = True
                st.frontier = seq_no
                st.pending.pop(seq_no)
                st.n_results += 1
                flags = Flag.NONE
                if missing_mask[idx]:
                    flags |= Flag.MISSING_HISTORY
                if has_confirm[idx]:
                    flags |= Flag.CONFIRMED
                word = "revised" if seq_no in st.tentative else "final"
                if seq_no in st.tentative:
                    st.tentative.pop(seq_no)
                sink(word, SegmentResult(st.station, seq_no, new_beliefs[idx], flags, st.generation))

        # 连续最终化结束: 对仍有缺口的工位产出临时结果
        for st in states:
            gap = st.frontier + 1
            if st.pending and gap not in st.pending:
                self._produce_tentative(st, sink, m, gap)
