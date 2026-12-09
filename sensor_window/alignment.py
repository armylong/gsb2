"""两套实现结果的严格差分比对工具(验证器与测试共用)。"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import List, Optional, Tuple

from .spec import RunResult

__all__ = ["FieldError", "AlignmentReport", "compare_results", "assert_aligned"]


@dataclass
class FieldError:
    group: Tuple[str, ...]
    field: str
    ref: Optional[float]
    fast: Optional[float]
    abs_diff: float
    rel_diff: float


@dataclass
class AlignmentReport:
    ok: bool = True
    ref_groups: int = 0
    fast_groups: int = 0
    ref_alerts: int = 0
    fast_alerts: int = 0
    alert_mismatches: List[str] = field(default_factory=list)
    group_errors: List[FieldError] = field(default_factory=list)
    max_abs_err: float = 0.0
    max_rel_err: float = 0.0

    def summary(self) -> str:
        lines = [
            f"groups ref={self.ref_groups} fast={self.fast_groups}; "
            f"alerts ref={self.ref_alerts} fast={self.fast_alerts}",
            f"max abs stat error = {self.max_abs_err:.3e}; "
            f"max rel stat error = {self.max_rel_err:.3e}",
        ]
        if self.alert_mismatches:
            lines.append(f"ALERT MISMATCHES ({len(self.alert_mismatches)}):")
            lines.extend("  " + m for m in self.alert_mismatches[:10])
        if self.group_errors:
            lines.append(f"STAT ERRORS ({len(self.group_errors)}):")
            for e in self.group_errors[:10]:
                lines.append(
                    f"  group={e.group} field={e.field} ref={e.ref!r} fast={e.fast!r} "
                    f"abs={e.abs_diff:.3e} rel={e.rel_diff:.3e}"
                )
        return "\n".join(lines)


def _close(a: Optional[float], b: Optional[float], rel_tol: float, abs_tol: float):
    if a is None or b is None:
        return a is None and b is None, 0.0, 0.0
    if a == b:  # 逐位相同(预期常态)
        return True, 0.0, 0.0
    d = abs(a - b)
    scale = max(1.0, abs(a), abs(b))
    rel = d / scale
    ok = d <= abs_tol + rel_tol * max(abs(a), abs(b))
    return ok, d, rel


def compare_results(ref: RunResult, fast: RunResult,
                    rel_tol: float = 1e-12, abs_tol: float = 1e-12) -> AlignmentReport:
    """逐条比对告警(必须完全一致)与分组统计(严格容差)。"""
    rep = AlignmentReport()
    rep.ref_groups = len(ref.groups)
    rep.fast_groups = len(fast.groups)
    rep.ref_alerts = len(ref.alerts)
    rep.fast_alerts = len(fast.alerts)

    # 1) 告警明细逐条完全一致(含下标/分组/时间戳/值/方向/阈值/计数)。
    ra = ref.alert_keys()
    fa = fast.alert_keys()
    if len(ra) != len(fa):
        rep.ok = False
        rep.alert_mismatches.append(
            f"alert count differs: ref={len(ra)} fast={len(fa)}")
    for i, (x, y) in enumerate(zip(ra, fa)):
        if x != y:
            rep.ok = False
            rep.alert_mismatches.append(f"alert[{i}] ref={x!r} fast={y!r}")
            if len(rep.alert_mismatches) >= 20:
                break

    # 2) 分组集合、顺序、计数一致。
    if [g.group for g in ref.groups] != [g.group for g in fast.groups]:
        rep.ok = False
        rep.group_errors.append(FieldError(
            group=(), field="group_order", ref=None, fast=None,
            abs_diff=0.0, rel_diff=0.0))
        return rep

    ref_by = {g.group: g for g in ref.groups}
    for fg in fast.groups:
        rg = ref_by[fg.group]
        if rg.count != fg.count or rg.total_seen != fg.total_seen:
            rep.ok = False
            rep.group_errors.append(FieldError(
                fg.group, "count", float(rg.count), float(fg.count),
                abs(rg.count - fg.count), 0.0))
        for name in ("mean", "variance", "std"):
            a = getattr(rg, name)
            b = getattr(fg, name)
            ok, d, rel = _close(a, b, rel_tol, abs_tol)
            rep.max_abs_err = max(rep.max_abs_err, d)
            rep.max_rel_err = max(rep.max_rel_err, rel)
            if not ok:
                rep.ok = False
                rep.group_errors.append(FieldError(fg.group, name, a, b, d, rel))
        if len(rg.quantiles) != len(fg.quantiles):
            rep.ok = False
            rep.group_errors.append(FieldError(
                fg.group, "quantile_len", float(len(rg.quantiles)),
                float(len(fg.quantiles)), 0.0, 0.0))
            continue
        for qi, (a, b) in enumerate(zip(rg.quantiles, fg.quantiles)):
            ok, d, rel = _close(a, b, rel_tol, abs_tol)
            rep.max_abs_err = max(rep.max_abs_err, d)
            rep.max_rel_err = max(rep.max_rel_err, rel)
            if not ok:
                rep.ok = False
                rep.group_errors.append(
                    FieldError(fg.group, f"q[{qi}]", a, b, d, rel))
    return rep


def assert_aligned(ref: RunResult, fast: RunResult,
                   rel_tol: float = 1e-12, abs_tol: float = 1e-12) -> AlignmentReport:
    rep = compare_results(ref, fast, rel_tol=rel_tol, abs_tol=abs_tol)
    if not rep.ok:
        raise AssertionError("结果未对齐:\n" + rep.summary())
    return rep
