"""流式充分统计量引擎。

设计要点（对应百万片 × 二十台、160MB 内存预算）：

* 不保存任何全量判片矩阵。每片读完立即折算成计数：
  - 每个颜色一个 ``颜色 × 检台`` 的判退计数；
  - 每个 ``颜色 × 检台对`` 一个 2×2 列联表（4 个 uint64 计数）。
  二十台时检台对只有 190 个；即使 1000 个颜色，全部列联表也只有
  1000×190×4×8 ≈ 6 MB。
* 只有人工复核过的样片保留紧凑的配对位掩码（20 台只需一个整数），
  复核集本身按业务设计只有“全部争议 + 极少数普通”。
* 支持多批分片顺序录入、JSON 状态落盘后跨进程续录、两个累加器合并。
* 同一片各检台的配对关系在列联表中逐片共同更新，绝不按检台拆散后再
  各自统计；复核片另外保留按片对齐的位掩码，可导出配对明细。
"""

from __future__ import annotations

import json
from array import array
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable, Sequence

from .io import (
    expand_paths,
    file_is_long,
    iter_long_rows,
    iter_wide_pieces,
    read_manual,
    ManualRecord,
)
from .labels import LabelVocab, CLASS_DISPUTED, CLASS_ORDINARY

STATE_VERSION = "ceramic_review-state/1"

# 复核片类别码
AUDIT_DISPUTED = 1
AUDIT_ORDINARY = 0


@dataclass(frozen=True)
class AuditPiece:
    """一片人工复核样片的紧凑配对记录。

    ``bits`` 第 s 位为 1 表示第 s 台判退回；``known_mask`` 标出哪些台有读数
    （缺测位为 0）；``rclass`` 为抽查层（争议/普通）。
    """

    pid: str
    color_idx: int
    truth: int
    bits: int
    known_mask: int
    rclass: int
    stratum: str | None = None

    def decision_code(self, station_idx: int) -> int | None:
        if not ((self.known_mask >> station_idx) & 1):
            return None
        return (self.bits >> station_idx) & 1


class Accumulator:
    def __init__(self, stations: Sequence[str], vocab: LabelVocab | None = None):
        stations = list(stations)
        if not stations:
            raise ValueError("至少需要一个检台")
        if len(set(stations)) != len(stations):
            raise ValueError(f"检台名重复: {stations}")
        self.stations: list[str] = stations
        self.sidx: dict[str, int] = {s: i for i, s in enumerate(stations)}
        self.S = len(stations)
        self.P = self.S * (self.S - 1) // 2
        self.pairs: list[tuple[int, int]] = [
            (i, j) for i in range(self.S) for j in range(i + 1, self.S)
        ]
        self._pair_pos: dict[tuple[int, int], int] = {
            (i, j): p for p, (i, j) in enumerate(self.pairs)
        }

        self.vocab = vocab or LabelVocab.default()

        # 颜色动态注册
        self.colors: list[str] = []
        self.cidx: dict[str, int] = {}
        self.color_n = array("Q")          # 每色片数
        self.sc_n = array("Q")             # K*S：每色每台有读数的片数
        self.sc_rej = array("Q")           # K*S：每色每台判退回片数
        self.pair_counts = array("Q")      # K*P*4，cell=(di<<1)|dj
        self.c_disputed = array("Q")       # 各颜色：判断有分歧的片数
        self.c_allpass = array("Q")        # 各颜色：已知读数全部合格
        self.c_allrej = array("Q")         # 各颜色：已知读数全部退回
        self.c_no_decision = array("Q")    # 各颜色：没有任何有效读数

        self.total_pieces = 0
        self.batch_counts: Counter[str] = Counter()
        self.audit: list[AuditPiece] = []
        self.manual: dict[str, ManualRecord] | None = None
        self.manual_unmatched: list[str] = []
        self._matched_manual: set[str] = set()

    # ------------------------------------------------------------------ #
    # 颜色注册与单片折算
    # ------------------------------------------------------------------ #
    def _register_color(self, color: str) -> int:
        ci = self.cidx.get(color)
        if ci is not None:
            return ci
        ci = len(self.colors)
        self.colors.append(color)
        self.cidx[color] = ci
        self.color_n.append(0)
        self.sc_n.extend([0] * self.S)
        self.sc_rej.extend([0] * self.S)
        self.pair_counts.extend([0] * (self.P * 4))
        self.c_disputed.append(0)
        self.c_allpass.append(0)
        self.c_allrej.append(0)
        self.c_no_decision.append(0)
        return ci

    def add_piece(
        self,
        pid: str,
        color: str,
        batch: str | None,
        codes: Sequence[int | None],
    ) -> None:
        """把同一片上各检台的判断（按 ``stations`` 顺序对齐）折算进统计量。"""
        if len(codes) != self.S:
            raise ValueError(
                f"片 {pid} 的判断数 {len(codes)} 与检台数 {self.S} 不一致"
            )
        ci = self._register_color(color)
        self.color_n[ci] += 1
        self.total_pieces += 1
        if batch:
            self.batch_counts[batch] += 1

        bits = 0
        known_mask = 0
        n_rej = 0
        n_known = 0
        sc_base = ci * self.S
        for s, code in enumerate(codes):
            if code is None:
                continue
            if code not in (0, 1):
                raise ValueError(f"片 {pid} 检台 {self.stations[s]} 的判断码非法: {code!r}")
            known_mask |= 1 << s
            n_known += 1
            self.sc_n[sc_base + s] += 1
            if code == 1:
                bits |= 1 << s
                n_rej += 1
                self.sc_rej[sc_base + s] += 1

        if n_known == 0:
            self.c_no_decision[ci] += 1
        elif n_rej == 0:
            self.c_allpass[ci] += 1
        elif n_rej == n_known:
            self.c_allrej[ci] += 1
        else:
            self.c_disputed[ci] += 1

        # 检台对 2×2 列联表：只统计两台都有读数的对，配对关系来自同一片
        if self.P:
            pair_base = ci * self.P * 4
            pc = self.pair_counts
            pairs = self.pairs
            for p, (i, j) in enumerate(pairs):
                di = codes[i]
                dj = codes[j]
                if di is None or dj is None:
                    continue
                cell = (di << 1) | dj
                pc[pair_base + p * 4 + cell] += 1

        # 人工复核片：保留紧凑配对位掩码
        if self.manual is not None:
            rec = self.manual.get(pid)
            if rec is not None:
                if pid not in self._matched_manual:
                    self._matched_manual.add(pid)
                if rec.review_class in (CLASS_DISPUTED, CLASS_ORDINARY):
                    rclass = AUDIT_DISPUTED if rec.review_class == CLASS_DISPUTED else AUDIT_ORDINARY
                else:
                    rclass = AUDIT_DISPUTED if (0 < n_rej < n_known) else AUDIT_ORDINARY
                self.audit.append(
                    AuditPiece(
                        pid=pid,
                        color_idx=ci,
                        truth=rec.truth,
                        bits=bits,
                        known_mask=known_mask,
                        rclass=rclass,
                        stratum=rec.stratum,
                    )
                )

    def attach_manual(self, manual: dict[str, ManualRecord] | str | Path | None) -> None:
        """挂上人工真值表（可为已读 dict 或文件路径）。"""
        if manual is None:
            self.manual = None
            return
        if isinstance(manual, (str, Path)):
            manual = read_manual(manual, self.vocab)
        self.manual = dict(manual)
        # 不清空 _matched_manual：分批续录时 from_state 已用历史复核片号重建它，
        # 本次新分片匹配到的片号会继续累计，finish_manual 的未匹配核对才是全局口径。
        if not hasattr(self, "_matched_manual") or self._matched_manual is None:
            self._matched_manual = set()
        self.manual_unmatched = []

    def finish_manual(self) -> None:
        """录入结束后核对人工片号是否都在判片流里出现过。"""
        if self.manual is None:
            return
        missing = [pid for pid in self.manual if pid not in self._matched_manual]
        self.manual_unmatched = missing[:50]
        self._manual_unmatched_total = len(missing)

    # ------------------------------------------------------------------ #
    # 文件级流式录入（支持目录 / 多分片 / 宽表 / 长表）
    # ------------------------------------------------------------------ #
    def ingest_paths(self, paths: Iterable[str | Path]) -> "Accumulator":
        for path in expand_paths(paths):
            if file_is_long(path):
                self._ingest_long(path)
            else:
                for piece in iter_wide_pieces(path, self.vocab, self.sidx):
                    self.add_piece(piece.pid, piece.color, piece.batch, piece.codes)
        self.finish_manual()
        return self

    def _ingest_long(self, path: Path) -> None:
        """长表按片分组。

        已知检台全集时，一片的所有台行到齐立即折算并释放；若文件按片号
        连续排列（导出常见形态），在途分组始终只有当前片。文件结束时
        仍未齐的片按缺测处理（只更新两台都有读数的对）。
        """
        full_mask = (1 << self.S) - 1
        pending: dict[str, list[Any]] = {}
        for row in iter_long_rows(path, self.vocab):
            si = self.sidx.get(row.station)
            if si is None:
                raise ValueError(
                    f"{path} 长表出现未登记检台 {row.station!r}；"
                    f"发现的检台为 {self.stations}"
                )
            ent = pending.get(row.pid)
            if ent is None:
                ent = [row.color, row.batch, 0, 0]  # color, batch, bits, known
                pending[row.pid] = ent
            elif ent[0] != row.color:
                # 同一片颜色应一致；以首次为准并忽略后续异色（数据异常由上层校验）
                pass
            ent[2] |= row.code << si
            ent[3] |= 1 << si
            if ent[3] == full_mask:
                codes = tuple((ent[2] >> s) & 1 for s in range(self.S))
                self.add_piece(row.pid, ent[0], ent[1], codes)
                del pending[row.pid]
        for pid, ent in list(pending.items()):
            bits, known = ent[2], ent[3]
            codes = tuple(
                ((bits >> s) & 1) if ((known >> s) & 1) else None
                for s in range(self.S)
            )
            self.add_piece(pid, ent[0], ent[1], codes)
        pending.clear()

    # ------------------------------------------------------------------ #
    # 统计量读取
    # ------------------------------------------------------------------ #
    def pair_cell(self, color_idx: int, pair_idx: int) -> tuple[int, int, int, int]:
        b = (color_idx * self.P + pair_idx) * 4
        return (
            self.pair_counts[b],
            self.pair_counts[b + 1],
            self.pair_counts[b + 2],
            self.pair_counts[b + 3],
        )

    def pair_index_lookup(self, i: int, j: int) -> int:
        """返回检台索引 i,j 对应的规范对序号（自动按 i<j 归一）。"""
        a, b = (i, j) if i < j else (j, i)
        return self._pair_pos[(a, b)]

    def station_n(self, s: int) -> int:
        base = s
        return sum(self.sc_n[c * self.S + base] for c in range(len(self.colors)))

    def station_rej(self, s: int) -> int:
        base = s
        return sum(self.sc_rej[c * self.S + base] for c in range(len(self.colors)))

    # ------------------------------------------------------------------ #
    # 状态落盘 / 恢复 / 合并（分批录入、跨进程续录）
    # ------------------------------------------------------------------ #
    def to_state(self) -> dict[str, Any]:
        return {
            "format": STATE_VERSION,
            "stations": self.stations,
            "colors": self.colors,
            "total_pieces": self.total_pieces,
            "batch_counts": dict(self.batch_counts),
            "color_n": list(self.color_n),
            "sc_n": list(self.sc_n),
            "sc_rej": list(self.sc_rej),
            "pair_counts": list(self.pair_counts),
            "c_disputed": list(self.c_disputed),
            "c_allpass": list(self.c_allpass),
            "c_allrej": list(self.c_allrej),
            "c_no_decision": list(self.c_no_decision),
            "audit": [
                [a.pid, a.color_idx, a.truth, a.bits, a.known_mask, a.rclass, a.stratum]
                for a in self.audit
            ],
            "manual_unmatched": self.manual_unmatched,
            "manual_unmatched_total": getattr(self, "_manual_unmatched_total", len(self.manual_unmatched)),
        }

    def save_state(self, path: str | Path) -> None:
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(path.suffix + ".tmp")
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(self.to_state(), f, ensure_ascii=False)
        tmp.replace(path)  # 原子替换，分批中断不会写坏状态

    @classmethod
    def from_state(cls, state: dict[str, Any], vocab: LabelVocab | None = None) -> "Accumulator":
        if state.get("format") != STATE_VERSION:
            raise ValueError(f"无法识别的状态文件版本: {state.get('format')!r}")
        acc = cls(state["stations"], vocab=vocab)
        acc.colors = list(state["colors"])
        acc.cidx = {c: i for i, c in enumerate(acc.colors)}
        acc.total_pieces = int(state["total_pieces"])
        acc.batch_counts = Counter(state.get("batch_counts", {}))
        acc.color_n = array("Q", state["color_n"])
        acc.sc_n = array("Q", state["sc_n"])
        acc.sc_rej = array("Q", state["sc_rej"])
        acc.pair_counts = array("Q", state["pair_counts"])
        acc.c_disputed = array("Q", state.get("c_disputed", []))
        acc.c_allpass = array("Q", state.get("c_allpass", []))
        acc.c_allrej = array("Q", state.get("c_allrej", []))
        acc.c_no_decision = array("Q", state.get("c_no_decision", [0] * len(acc.colors)))
        acc.audit = [
            AuditPiece(pid=a[0], color_idx=a[1], truth=a[2], bits=a[3],
                       known_mask=a[4], rclass=a[5], stratum=a[6] if len(a) > 6 else None)
            for a in state.get("audit", [])
        ]
        acc.manual_unmatched = state.get("manual_unmatched", [])
        acc._manual_unmatched_total = state.get("manual_unmatched_total", len(acc.manual_unmatched))
        # 状态里的复核片已包含人工真值，后续报告不再依赖 manual dict
        acc.manual = None
        acc._matched_manual = {a.pid for a in acc.audit}
        return acc

    @classmethod
    def load_state(cls, path: str | Path, vocab: LabelVocab | None = None) -> "Accumulator":
        with open(path, "r", encoding="utf-8") as f:
            return cls.from_state(json.load(f), vocab=vocab)

    def merge(self, other: "Accumulator") -> "Accumulator":
        """合并另一个同检台顺序的累加器（并行分片 / 分批结果汇总）。"""
        if self.stations != other.stations:
            raise ValueError(
                "合并要求检台列表及顺序一致；请用同一套检台发现结果，"
                f"self={self.stations} other={other.stations}"
            )
        for color in other.colors:
            self._register_color(color)
        for ci, color in enumerate(other.colors):
            ti = self.cidx[color]
            self.color_n[ti] += other.color_n[ci]
            for s in range(self.S):
                self.sc_n[ti * self.S + s] += other.sc_n[ci * self.S + s]
                self.sc_rej[ti * self.S + s] += other.sc_rej[ci * self.S + s]
            for k in range(self.P * 4):
                self.pair_counts[ti * self.P * 4 + k] += other.pair_counts[ci * self.P * 4 + k]
            self.c_disputed[ti] += other.c_disputed[ci]
            self.c_allpass[ti] += other.c_allpass[ci]
            self.c_allrej[ti] += other.c_allrej[ci]
            self.c_no_decision[ti] += other.c_no_decision[ci]
        self.total_pieces += other.total_pieces
        self.batch_counts.update(other.batch_counts)
        existing = {a.pid for a in self.audit}
        for a in other.audit:
            if a.pid not in existing:
                self.audit.append(a)
                existing.add(a.pid)
        return self


def discover_and_accumulate(
    paths: Iterable[str | Path],
    vocab: LabelVocab | None = None,
    manual: dict[str, ManualRecord] | str | Path | None = None,
    stations: Sequence[str] | None = None,
) -> Accumulator:
    """一站式：发现检台 -> 建引擎 -> （可选）挂人工表 -> 流式录入。"""
    from .io import discover_stations

    vocab = vocab or LabelVocab.default()
    paths = list(paths)
    if stations is None:
        stations = discover_stations(paths)
    acc = Accumulator(stations, vocab=vocab)
    acc.attach_manual(manual)
    acc.ingest_paths(paths)
    # 人工真值表在录入完成后不再需要（复核配对已紧凑保存在 acc.audit），
    # 及时释放百万片规模下体积可观的 dict，给分析阶段留出内存余量。
    acc.manual = None
    return acc
