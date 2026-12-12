"""两厂商比对：共同可比范围、差与区间、超出测量能力的无法判断范围。

报告口径：
- 按试验等级分组，组内按该等级共同尺度归一化后计算（数值稳健），
  报告时换回 canonical 单位 (kV)。
- 共同可比范围 [L, U]：L = 两厂商最小观测值的较大者，U = 两厂商最大观测值的较小者。
  范围之外（任一厂商没有观测支撑的区间）列入 indeterminate，不做判断。
- 差 D = mu_A - mu_B（条件受限均值之差），区间为正态近似 95% CI。
- 证据标记：任一厂商在 [L, U] 内击穿数 < MIN_EVENTS，或方差非有限，
  标记 evidence="insufficient"——大部分试片提前停止时不会给出确定结论。
- 方向核对：若提供各等级独立参考值 reference[level]，报告同时给出按
  参考值归一化后的差的方向，与 canonical 尺度方向必须一致（direction_check）。
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

from .collector import GroupData, GroupKey
from .stats import MIN_EVENTS, Z_95, mean_ci, restricted_mean, weighted_km


@dataclass
class PairResult:
    vendor_a: str
    vendor_b: str
    mean: Dict[str, float]
    mean_ci: Dict[str, Tuple[float, float]]
    diff: float
    diff_ci: Tuple[float, float]
    events: Dict[str, int]
    n: Dict[str, int]
    censoring_rate: Dict[str, float]
    evidence: str  # "sufficient" | "insufficient"
    note: str


@dataclass
class LevelResult:
    level: str
    comparable_range: Tuple[float, float]  # [L, U]，canonical 单位
    scale: float  # 归一化尺度（canonical 单位）
    pairs: List[PairResult] = field(default_factory=list)
    indeterminate: List[str] = field(default_factory=list)  # 无法判断的范围说明


@dataclass
class Report:
    levels: List[LevelResult]
    levels_not_comparable: List[str]  # 只有单一厂商或无可比范围的等级
    direction_check: str  # "OK" | "MISMATCH" | "not checked"
    unit: str = "kV"

    def to_dict(self) -> dict:
        def rng(r):
            return [r[0], r[1]]

        return {
            "unit": self.unit,
            "direction_check": self.direction_check,
            "levels_not_comparable": list(self.levels_not_comparable),
            "levels": [
                {
                    "level": lv.level,
                    "comparable_range": rng(lv.comparable_range),
                    "indeterminate": list(lv.indeterminate),
                    "pairs": [
                        {
                            "vendors": [p.vendor_a, p.vendor_b],
                            "mean": p.mean,
                            "mean_ci": {k: rng(v) for k, v in p.mean_ci.items()},
                            "diff": p.diff,
                            "diff_ci": rng(p.diff_ci),
                            "events": p.events,
                            "n": p.n,
                            "censoring_rate": p.censoring_rate,
                            "evidence": p.evidence,
                            "note": p.note,
                        }
                        for p in lv.pairs
                    ],
                }
                for lv in self.levels
            ],
        }


def _group_stats(g: GroupData, scale: float, lo: float, hi: float):
    """对一组数据：归一化 -> 加权 KM -> 受限均值与方差（归一化尺度）。"""
    n = g.n
    vals = [v / scale for v in g.values]
    km = weighted_km(vals, g.weights, g.censored)
    mu, var = restricted_mean(km, lo / scale, hi / scale)
    return km, mu, var


def compare(
    groups: Dict[GroupKey, GroupData],
    references: Optional[Dict[str, float]] = None,
    z: float = Z_95,
) -> Report:
    """主比对入口。groups 键为 (vendor, level)。"""
    # 按等级组织
    by_level: Dict[str, Dict[str, GroupData]] = {}
    for (vendor, level), g in groups.items():
        if g.n > 0:
            by_level.setdefault(level, {})[vendor] = g

    level_results: List[LevelResult] = []
    not_comparable: List[str] = []
    directions: List[Tuple[int, int]] = []  # (canonical 方向, 参考归一化方向)

    for level in sorted(by_level):
        vendors = by_level[level]
        if len(vendors) < 2:
            not_comparable.append(level)
            continue
        names = sorted(vendors)
        # 共同可比范围
        lo = max(min(g.values) for g in vendors.values())
        hi = min(max(g.values) for g in vendors.values())
        if not hi > lo:
            not_comparable.append(level)
            continue
        # 共同尺度：该等级所有 |值| 的最大者（正数；全零则退化为 1）
        scale = 0.0
        for g in vendors.values():
            for v in g.values:
                av = abs(v)
                if av > scale:
                    scale = av
        if scale <= 0.0:
            scale = 1.0

        lv = LevelResult(level=level, comparable_range=(lo, hi), scale=scale)
        lv.indeterminate.append(
            f"(-inf, {lo:g}) 与 ({hi:g}, +inf)：超出两厂商共同观测支撑，无法判断"
        )

        # 每个厂商的曲线与受限均值（归一化计算，报告换回 canonical）
        stats: Dict[str, Tuple[float, float, object]] = {}
        for name in names:
            km, mu_n, var_n = _group_stats(vendors[name], scale, lo, hi)
            stats[name] = (mu_n, var_n, km)

        for i in range(len(names)):
            for j in range(i + 1, len(names)):
                a, b = names[i], names[j]
                mu_a, var_a, km_a = stats[a]
                mu_b, var_b, km_b = stats[b]
                d_n = mu_a - mu_b
                var_d = var_a + var_b  # 两仪器独立
                lo_d, hi_d = mean_ci(d_n, var_d, z)
                ci_a = mean_ci(mu_a, var_a, z)
                ci_b = mean_ci(mu_b, var_b, z)
                # 换回 canonical 单位
                pair = PairResult(
                    vendor_a=a,
                    vendor_b=b,
                    mean={a: mu_a * scale, b: mu_b * scale},
                    mean_ci={
                        a: (ci_a[0] * scale, ci_a[1] * scale),
                        b: (ci_b[0] * scale, ci_b[1] * scale),
                    },
                    diff=d_n * scale,
                    diff_ci=(lo_d * scale, hi_d * scale),
                    events={a: km_a.n_events, b: km_b.n_events},
                    n={a: km_a.n_total, b: km_b.n_total},
                    censoring_rate={
                        a: 1.0 - (km_a.n_events / km_a.n_total if km_a.n_total else 0.0),
                        b: 1.0 - (km_b.n_events / km_b.n_total if km_b.n_total else 0.0),
                    },
                    evidence="sufficient",
                    note="",
                )
                problems = []
                for name, km in ((a, km_a), (b, km_b)):
                    if km.n_events < MIN_EVENTS:
                        problems.append(f"{name} 击穿数 {km.n_events} < {MIN_EVENTS}")
                if not math.isfinite(var_d):
                    problems.append("方差非有限（权重过度集中或命中过少）")
                if problems:
                    pair.evidence = "insufficient"
                    pair.note = "；".join(problems) + "：证据不足，不能给出确定结论"
                lv.pairs.append(pair)

                # 独立参考核对：按参考值归一化后的方向须与 canonical 方向一致
                if references and level in references:
                    ref = references[level]
                    if ref > 0:
                        d_ref = (mu_a - mu_b) * scale / ref
                        directions.append((_sign(pair.diff), _sign(d_ref)))

        level_results.append(lv)

    # 只出现在单一厂商的等级
    all_levels = {level for (_, level) in groups.keys()}
    for level in sorted(all_levels - set(by_level.keys())):
        if level not in not_comparable:
            not_comparable.append(level)

    if not directions:
        check = "not checked"
    elif all(s1 == s2 for s1, s2 in directions):
        check = "OK"
    else:
        check = "MISMATCH"

    return Report(
        levels=level_results,
        levels_not_comparable=sorted(set(not_comparable)),
        direction_check=check,
    )


def _sign(x: float) -> int:
    if x > 0:
        return 1
    if x < 0:
        return -1
    return 0


def format_report(rep: Report) -> str:
    """人类可读的文本报告。"""
    lines: List[str] = []
    lines.append(f"单位: {rep.unit}    方向核对(独立参考): {rep.direction_check}")
    if rep.levels_not_comparable:
        lines.append(f"无可比范围的等级（仅单一厂商或支撑不相交）: {', '.join(rep.levels_not_comparable)}")
    for lv in rep.levels:
        lo, hi = lv.comparable_range
        lines.append("")
        lines.append(f"等级 {lv.level}  共同可比范围 [{lo:.6g}, {hi:.6g}] {rep.unit}")
        for msg in lv.indeterminate:
            lines.append(f"  无法判断范围: {msg}")
        for p in lv.pairs:
            lines.append(f"  {p.vendor_a} vs {p.vendor_b}:")
            for name in (p.vendor_a, p.vendor_b):
                m = p.mean[name]
                c = p.mean_ci[name]
                lines.append(
                    f"    {name}: 受限均值 {m:.6g}  95%CI [{c[0]:.6g}, {c[1]:.6g}]"
                    f"  (n={p.n[name]}, 击穿={p.events[name]}, 删失率={p.censoring_rate[name]:.1%})"
                )
            d = p.diff
            lines.append(
                f"    差({p.vendor_a}-{p.vendor_b}) = {d:.6g}  95%CI [{p.diff_ci[0]:.6g}, {p.diff_ci[1]:.6g}]"
            )
            lines.append(f"    证据: {p.evidence}" + (f"  {p.note}" if p.note else ""))
    return "\n".join(lines)
