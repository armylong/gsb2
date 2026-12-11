"""区间代数与生产时间口径。

所有统计口径都建立在「半开区间 [s, e) 的长度」上:

* 相邻区间 [a,b) 与 [b,c) 视为可合并 (接缝点不重不漏), 因此把一段运行/工况
  拆成两行或合并成一行, 得到的原子切分完全相同;
* 运行时段决定「生产时间」分母与报警时长的裁剪范围;
* 工况时段把运行时间切成带工况标签的原子, 工况层没覆盖到的运行时间标为
  ``UNSPECIFIED_COND`` (未标注工况), 绝不悄悄消失;
* 班次窗把原子再按班次切开, 报警片段按同样的边界分配时长。

这些函数都是纯函数, 便于直接做拆分/合并不变量测试。
"""

from __future__ import annotations

import math
from bisect import bisect_right
from dataclasses import dataclass
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

UNSPECIFIED_COND = "未标注工况"
ALL_SHIFT = "ALL"

Interval = Tuple[float, float]


def merge_intervals(ivs: Iterable[Interval]) -> List[Interval]:
    """合并相交或首尾相接的区间, 返回按起点排序的不相交区间。"""
    ordered = sorted((float(s), float(e)) for s, e in ivs if e > s)
    merged: List[Interval] = []
    for s, e in ordered:
        if not merged or s > merged[-1][1]:
            merged.append([s, e])  # type: ignore[list-item]
        elif e > merged[-1][1]:
            merged[-1][1] = e
    return [(s, e) for s, e in merged]


def intersect_len(a: Interval, b: Interval) -> float:
    lo = max(a[0], b[0])
    hi = min(a[1], b[1])
    return max(0.0, hi - lo)


def clip_to(iv: Interval, window: Interval) -> Optional[Interval]:
    lo = max(iv[0], window[0])
    hi = min(iv[1], window[1])
    return (lo, hi) if hi > lo else None


def split_at_boundaries(iv: Interval, boundaries: Sequence[float]) -> List[Interval]:
    """用一组边界把区间切成若干段 (边界落在区间外自动忽略)。"""
    cuts = sorted({iv[0], iv[1]} | {b for b in boundaries if iv[0] < b < iv[1]})
    return [(cuts[i], cuts[i + 1]) for i in range(len(cuts) - 1) if cuts[i + 1] > cuts[i]]


@dataclass(frozen=True)
class LabeledInterval:
    s: float
    e: float
    label: str


class ConditionIndex:
    """某工位的工况区间索引: 合并同标签相邻段, 检查异标签重叠。"""

    def __init__(self, rows: Iterable[Tuple[float, float, str]], station: str = ""):
        self.station = station
        by_label: Dict[str, List[Interval]] = {}
        for s, e, label in rows:
            if e <= s:
                continue
            by_label.setdefault(label, []).append((s, e))
        self._labeled: List[LabeledInterval] = []
        for label, ivs in by_label.items():
            for s, e in merge_intervals(ivs):
                self._labeled.append(LabeledInterval(s, e, label))
        self._labeled.sort(key=lambda x: (x.s, x.e))
        # 异标签重叠属于数据矛盾, 直接报错而不是任选一个
        for i in range(1, len(self._labeled)):
            prev, cur = self._labeled[i - 1], self._labeled[i]
            if cur.s < prev.e and cur.label != prev.label:
                raise ValueError(
                    f"工位 {station or '?'} 的工况区间重叠且标签不同: "
                    f"[{prev.s},{prev.e})={prev.label} 与 [{cur.s},{cur.e})={cur.label}")
        self._starts = [x.s for x in self._labeled]

    def label_at(self, t: float) -> str:
        """时刻 t 所在工况; 未覆盖返回 UNSPECIFIED_COND。"""
        i = bisect_right(self._starts, t) - 1
        if i >= 0 and self._labeled[i].s <= t < self._labeled[i].e:
            return self._labeled[i].label
        return UNSPECIFIED_COND

    def pieces(self, iv: Interval) -> List[Tuple[Interval, str]]:
        """把区间 iv 按工况边界切开, 返回 ((s,e), label) 列表。"""
        if not self._labeled:
            return [(iv, UNSPECIFIED_COND)]
        lo_idx = bisect_right(self._starts, iv[0]) - 1
        out: List[Tuple[Interval, str]] = []
        boundaries = [x.s for x in self._labeled] + [x.e for x in self._labeled]
        cuts = sorted({iv[0], iv[1]} | {b for b in boundaries if iv[0] < b < iv[1]})
        for k in range(len(cuts) - 1):
            seg = (cuts[k], cuts[k + 1])
            mid = (seg[0] + seg[1]) / 2.0
            out.append((seg, self.label_at(mid)))
        return out


class ShiftIndex:
    """班次窗索引 (全厂共用, 假设班次互不重叠; 重叠时后定义覆盖并告警由上层处理)。"""

    def __init__(self, shifts: Sequence[Tuple[str, float, float]]):
        self.shifts = sorted(shifts, key=lambda x: x[1])
        self._starts = [s for _, s, _ in self.shifts]
        if not self.shifts:
            self.shifts = [(ALL_SHIFT, -float("inf"), float("inf"))]
            self._starts = [-float("inf")]

    def shift_at(self, t: float) -> str:
        i = bisect_right(self._starts, t) - 1
        if i < 0:
            return self.shifts[0][0]
        sid, s, e = self.shifts[i]
        if t < e:
            return sid
        # 落在两个班次之间 (排班缝隙): 归到时间上最近的后一班? 这里返回缝隙标记
        return f"{ALL_SHIFT}__gap@{t:g}"

    def pieces(self, iv: Interval) -> List[Tuple[Interval, str]]:
        """把区间按班次窗切开; 落在班次缝隙的部分归到 ``ALL_SHIFT`` 桶。"""
        cuts_set = {iv[0], iv[1]}
        for _, s, e in self.shifts:
            if iv[0] < s < iv[1]:
                cuts_set.add(s)
            if iv[0] < e < iv[1]:
                cuts_set.add(e)
        cuts = sorted(cuts_set)
        out: List[Tuple[Interval, str]] = []
        for k in range(len(cuts) - 1):
            seg = (cuts[k], cuts[k + 1])
            mid = (seg[0] + seg[1]) / 2.0
            out.append((seg, self.shift_at(mid)))
        return out


def build_denominators(
    shifts: ShiftIndex,
    running_rows: Sequence[Tuple[str, float, float]],
    cond_index: Dict[str, ConditionIndex],
) -> Tuple[Dict[Tuple[str, str, str], float], Dict[str, float], float, Dict[str, float]]:
    """计算生产时间分母。

    返回:
      denom_cell: (shift_id, station_id, condition) -> 秒
      denom_shift: shift_id -> 秒 (跨工位合计)
      denom_line:  全线总生产秒数 (各工位运行时长之和, 不同工位并行各自计)
      denom_station: station_id -> 秒
    """
    by_station: Dict[str, List[Interval]] = {}
    for st, s, e in running_rows:
        by_station.setdefault(st, []).append((s, e))

    denom_cell: Dict[Tuple[str, str, str], float] = {}
    denom_shift: Dict[str, float] = {}
    denom_station: Dict[str, float] = {}
    denom_line = 0.0

    for st, ivs in by_station.items():
        run_union = merge_intervals(ivs)
        denom_station[st] = sum(e - s for s, e in run_union)
        denom_line += denom_station[st]
        cidx = cond_index.get(st)
        for run in run_union:
            # 先按班次切运行段
            for seg, shid in shifts.pieces(run):
                # 再按工况切
                if cidx is not None:
                    cond_pieces = cidx.pieces(seg)
                else:
                    cond_pieces = [(seg, UNSPECIFIED_COND)]
                for cseg, cond in cond_pieces:
                    length = cseg[1] - cseg[0]
                    if length <= 0:
                        continue
                    key = (shid, st, cond)
                    denom_cell[key] = denom_cell.get(key, 0.0) + length
                    denom_shift[shid] = denom_shift.get(shid, 0.0) + length
    return denom_cell, denom_shift, denom_line, denom_station


def math_isfinite(x: float) -> bool:
    return math.isfinite(x)


def allocate_alarm(
    iv: Interval,
    station: str,
    shift_index: ShiftIndex,
    run_union: Sequence[Interval],
    cond_index: Dict[str, ConditionIndex],
) -> List[Tuple[str, str, str, float, Interval]]:
    """把一条报警片段分配到 (shift, station, condition) 原子。

    依次裁剪到运行并集、按班次切、按工况切。返回
    ``[(shift_id, station, condition, length, interval), ...]``;
    若报警完全不在运行时段内, 返回空列表 (上层计入越界时长)。
    """
    pieces: List[Tuple[str, str, str, float, Interval]] = []
    cidx = cond_index.get(station)
    for run in run_union:
        clipped = clip_to(iv, run)
        if clipped is None:
            continue
        for seg, shid in shift_index.pieces(clipped):
            if cidx is not None:
                cond_pieces = cidx.pieces(seg)
            else:
                cond_pieces = [(seg, UNSPECIFIED_COND)]
            for cseg, cond in cond_pieces:
                length = cseg[1] - cseg[0]
                if length > 0:
                    pieces.append((shid, station, cond, length, cseg))
    return pieces


def wilson_interval(k: float, n: int, confidence: float = 0.95) -> Tuple[float, float]:
    """Wilson 得分区间 (n=0 返回 (0,0) 由调用方处理); 支持分数 k。"""
    if n <= 0:
        return (0.0, 0.0)
    from .timeutil import z_value
    z = z_value(confidence)
    p = k / n
    denom = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / denom
    half = (z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))) / denom
    return (max(0.0, centre - half), min(1.0, centre + half))


def cp_zero_upper(n: int, confidence: float = 0.95) -> float:
    """零成功时的单侧 Clopper–Pearson 上界: 1 - alpha^(1/n)。"""
    if n <= 0:
        return 1.0
    alpha = 1.0 - confidence
    return 1.0 - alpha ** (1.0 / n)
