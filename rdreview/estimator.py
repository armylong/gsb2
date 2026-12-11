"""Batch-level contrast estimator with a Student-t interval.

Inference unit
--------------
The production batch is the independent replication unit.  For every batch
that has boxes of both packagings we form one contrast

    D_j = mean severity(A in batch j) - mean severity(B in batch j)

and the target is the unweighted mean of ``D_j`` over all batches that carry
both arms.  Treating batches as the replicate (rather than pooling boxes)
absorbs the batch-to-batch common variation: a batch whose boxes all fare
badly moves its own ``D_j`` only a little, but the *spread* of ``D_j`` widens
the interval, so batch-level variation cannot be averaged away.

The interval is

    D_bar +/- t_{k-1, 0.975} * sqrt( s^2 / k )

with ``s^2`` the unbiased sample variance of the ``D_j`` and ``k`` the number
of paired batches.  Because the t quantile uses ``k - 1`` degrees of freedom,
a handful of batches yields a wide interval rather than false certainty.  All
intermediate arithmetic uses :class:`fractions.Fraction`, so results do not
depend on input order, on record/file splitting, or on box/batch labels.

Outlier batches are *reported*, never silently dropped: ``influence`` ranks
every paired batch by how far the estimate moves when that batch is removed,
and ``sensitivity_excluding_flagged`` re-estimates without the batches that the
screen marks.  The headline estimate always uses every paired batch.
"""

from __future__ import annotations

import heapq
import math
from dataclasses import dataclass, field
from fractions import Fraction
from typing import Iterable

from .records import BatchStats, BatchTable
from .tdist import t_critical

SUPPORTED = "supported"
DESCRIPTIVE = "descriptive"
INSUFFICIENT = "insufficient"
SINGLE_ARM = "single_arm"
NOT_ESTIMABLE = "not_estimable"

MAX_ENTROPY_VAR = Fraction(1, 4)  # variance of a proportion at p = 1/2
MAX_INFLUENCE_ROWS = 200  # rows reported; the screen still visits every batch


@dataclass(frozen=True, slots=True)
class BatchContrast:
    batch: str
    boxes_a: int
    boxes_b: int
    mean_a: float
    mean_b: float
    contrast: Fraction  # exact, used by the batch-level interval
    var_contrast: float | None
    status: str
    arm_states: tuple[str, str]

    def as_dict(self, endpoint: str) -> dict:
        return {
            "batch": self.batch,
            "endpoint": endpoint,
            "boxes_a": self.boxes_a,
            "boxes_b": self.boxes_b,
            "mean_a": self.mean_a,
            "mean_b": self.mean_b,
            "contrast_a_minus_b": float(self.contrast),
            "contrast_status": self.status,
            "arm_states": list(self.arm_states),
        }


@dataclass(slots=True)
class Influence:
    batch: str
    contrast: float
    leave_one_out_estimate: float
    shift_if_removed: float
    studentized_residual: float
    flagged: bool

    def as_dict(self) -> dict:
        return {
            "batch": self.batch,
            "contrast_a_minus_b": self.contrast,
            "estimate_without_batch": self.leave_one_out_estimate,
            "shift_if_removed": self.shift_if_removed,
            "studentized_residual": self.studentized_residual,
            "flagged_outlier": self.flagged,
        }


@dataclass(slots=True)
class ContrastResult:
    endpoint: str
    estimate: float | None
    se: float | None
    df: int | None
    ci_low: float | None
    ci_high: float | None
    k_paired_batches: int
    status: str
    status_reason: str
    batches: list[BatchContrast] = field(default_factory=list)
    influence: list[Influence] = field(default_factory=list)
    sensitivity_estimate: float | None = None
    sensitivity_ci_low: float | None = None
    sensitivity_ci_high: float | None = None
    excluded_batches: list[str] = field(default_factory=list)
    flagged_batches: list[str] = field(default_factory=list)
    single_arm_batches: list[str] = field(default_factory=list)
    arm_rates: dict[str, float] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)
    degenerate_guard_used: bool = False

    def as_dict(self, include_batches: bool = True) -> dict:
        return {
            "endpoint": self.endpoint,
            "target": "paired production batches (batch as replicate)",
            "estimate_a_minus_b": self.estimate,
            "se": self.se,
            "df": self.df,
            "ci95_low": self.ci_low,
            "ci95_high": self.ci_high,
            "k_paired_batches": self.k_paired_batches,
            "status": self.status,
            "status_reason": self.status_reason,
            "degenerate_guard_used": self.degenerate_guard_used,
            "batches": (
                [b.as_dict(self.endpoint) for b in self.batches]
                if include_batches
                else []
            ),
            "influence": [i.as_dict() for i in self.influence],
            "sensitivity_excluding_flagged": {
                "estimate_a_minus_b": self.sensitivity_estimate,
                "ci95_low": self.sensitivity_ci_low,
                "ci95_high": self.sensitivity_ci_high,
                "excluded_batches": self.flagged_batches,
            },
            "flagged_batches": self.flagged_batches,
            "single_arm_batches": self.single_arm_batches,
            "excluded_batches": self.excluded_batches,
            "arm_rates_descriptive": self.arm_rates,
            "warnings": self.warnings,
        }


def _arm_variance_per_box(stats: BatchStats, arm: str, endpoint: str) -> Fraction | None:
    acc = stats.arms.get(arm)
    if acc is None or acc.boxes < 2:
        return None
    return acc.variance(endpoint)


def _contrast(batch: str, stats: BatchStats, endpoint: str, arms: tuple[str, str]) -> BatchContrast:
    a = stats.arms.get(arms[0])
    b = stats.arms.get(arms[1])
    boxes_a = 0 if a is None else a.boxes
    boxes_b = 0 if b is None else b.boxes
    mean_a = Fraction(0) if a is None or a.boxes == 0 else a.mean(endpoint)
    mean_b = Fraction(0) if b is None or b.boxes == 0 else b.mean(endpoint)
    states = []
    for acc in (a, b):
        if acc is None or acc.boxes == 0:
            states.append(SINGLE_ARM)
        elif acc.boxes < 2:
            states.append(DESCRIPTIVE)
        else:
            states.append(SUPPORTED)
    contrast = Fraction(0)
    var: float | None = None
    if boxes_a and boxes_b:
        contrast = mean_a - mean_b
        var_a = _arm_variance_per_box(stats, arms[0], endpoint)
        var_b = _arm_variance_per_box(stats, arms[1], endpoint)
        if var_a is not None and var_b is not None:
            var = float(var_a / boxes_a + var_b / boxes_b)
            status = SUPPORTED
        else:
            status = DESCRIPTIVE
    else:
        status = SINGLE_ARM if (boxes_a or boxes_b) else NOT_ESTIMABLE
    return BatchContrast(
        batch=batch,
        boxes_a=boxes_a,
        boxes_b=boxes_b,
        mean_a=float(mean_a),
        mean_b=float(mean_b),
        contrast=contrast,
        var_contrast=var,
        status=status,
        arm_states=(states[0], states[1]),
    )


def _welch_df(
    boxes_a: int, var_a_per_box: Fraction, boxes_b: int, var_b_per_box: Fraction
) -> float:
    va = float(var_a_per_box) / boxes_a
    vb = float(var_b_per_box) / boxes_b
    if boxes_a < 2 or boxes_b < 2:
        return float(max(boxes_a + boxes_b - 2, 1))
    denom = 0.0
    if boxes_a > 1:
        denom += va * va / (boxes_a - 1)
    if boxes_b > 1:
        denom += vb * vb / (boxes_b - 1)
    if denom <= 0.0:
        return float(max(boxes_a + boxes_b - 2, 1))
    return (va + vb) ** 2 / denom


def per_batch_interval(
    row: BatchContrast, stats: BatchStats, endpoint: str, arms: tuple[str, str], alpha: float = 0.05
) -> tuple[float, float, float] | None:
    """Welch interval for a single batch (descriptive when n is small)."""
    if row.var_contrast is None or row.boxes_a < 2 or row.boxes_b < 2:
        return None
    var_a = _arm_variance_per_box(stats, arms[0], endpoint)
    var_b = _arm_variance_per_box(stats, arms[1], endpoint)
    assert var_a is not None and var_b is not None
    df = _welch_df(row.boxes_a, var_a, row.boxes_b, var_b)
    se = math.sqrt(row.var_contrast)
    crit = t_critical(alpha, df)
    est = float(row.contrast)
    return est - crit * se, est + crit * se, df


def _mean(values: Iterable[Fraction]) -> Fraction:
    items = list(values)
    if not items:
        raise ValueError("empty series")
    return sum(items, Fraction(0)) / len(items)


def _unweighted_t(
    contrasts: list[Fraction], floor_variances: list[Fraction], alpha: float
) -> tuple[float, float, float, int, bool]:
    """t interval for the unweighted mean of batch contrasts.

    ``floor_variances`` holds the within-batch variance of each contrast; it is
    used only when the between-batch variance is exactly zero (every batch
    contrast identical).  Without that guard a run of identical contrasts would
    produce a zero-width interval and claim certainty that the data cannot
    support.
    """
    k = len(contrasts)
    estimate = _mean(contrasts)
    s2 = sum(((d - estimate) ** 2 for d in contrasts), Fraction(0)) / (k - 1)
    used_guard = False
    if s2 == 0:
        fallback = sum(floor_variances, Fraction(0)) / len(floor_variances)
        if fallback > 0:
            s2 = fallback
            used_guard = True
    se = math.sqrt(float(s2) / k)
    df = k - 1
    crit = t_critical(alpha, df)
    est = float(estimate)
    return est - crit * se, est + crit * se, se, df, used_guard


def estimate_endpoint(
    table: BatchTable,
    endpoint: str,
    arms: tuple[str, str] = ("A", "B"),
    alpha: float = 0.05,
    outlier_z: float | None = None,
) -> ContrastResult:
    if endpoint not in ("severity", "any"):
        raise ValueError(f"未知终点 {endpoint!r}")

    rows = [
        _contrast(batch, table.batches[batch], endpoint, arms)
        for batch in sorted(table.batches)
    ]
    paired = [r for r in rows if r.status in (SUPPORTED, DESCRIPTIVE)]
    warnings: list[str] = []

    # descriptive arm rates over every box, including single-arm batches
    arm_rates: dict[str, float] = {}
    for arm in arms:
        total_boxes = 0
        total = Fraction(0)
        for batch in sorted(table.batches):
            acc = table.batches[batch].arms.get(arm)
            if acc is None or acc.boxes == 0:
                continue
            total_boxes += acc.boxes
            total += acc.mean(endpoint) * acc.boxes
        if total_boxes:
            arm_rates[arm] = float(total / total_boxes)

    single_arm_batches = [r.batch for r in rows if r.status == SINGLE_ARM]
    if single_arm_batches:
        warnings.append(
            f"{len(single_arm_batches)} 个生产批只做过一款包装，只进入单臂描述，"
            "不参与差值估计（明细见 single_arm_batches）。"
        )

    if len(paired) == 0:
        return ContrastResult(
            endpoint=endpoint,
            estimate=None,
            se=None,
            df=None,
            ci_low=None,
            ci_high=None,
            k_paired_batches=0,
            status=INSUFFICIENT,
            status_reason="没有任何生产批同时做过两种包装，无法估计差值总体。",
            batches=rows,
            arm_rates=arm_rates,
            warnings=warnings,
            excluded_batches=single_arm_batches,
            single_arm_batches=single_arm_batches,
        )

    if len(paired) == 1:
        row = paired[0]
        stats = table.batches[row.batch]
        interval = per_batch_interval(row, stats, endpoint, arms, alpha)
        if interval is None:
            return ContrastResult(
                endpoint=endpoint,
                estimate=float(row.contrast),
                se=None,
                df=None,
                ci_low=None,
                ci_high=None,
                k_paired_batches=1,
                status=INSUFFICIENT,
                status_reason=(
                    "仅有一个生产批同时做过两种包装，且至少一侧不足 2 箱，"
                    "无法给出区间；该点估计只是描述性的。"
                ),
                batches=rows,
                arm_rates=arm_rates,
                warnings=warnings,
                excluded_batches=single_arm_batches,
                single_arm_batches=single_arm_batches,
            )
        lo, hi, df = interval
        exclusions = [b for b in single_arm_batches]
        return ContrastResult(
            endpoint=endpoint,
            estimate=float(row.contrast),
            se=(hi - lo) / (2 * t_critical(alpha, df)),
            df=df,
            ci_low=lo,
            ci_high=hi,
            k_paired_batches=1,
            status=DESCRIPTIVE,
            status_reason=(
                "仅有一个生产批同时做过两种包装。区间只反映该批内的箱间波动，"
                "不能外推到生产批总体；需要至少 2 个配对批次才能支持批间推断。"
            ),
            batches=rows,
            arm_rates=arm_rates,
            warnings=warnings,
            excluded_batches=exclusions,
            single_arm_batches=single_arm_batches,
        )

    contrasts = [r.contrast for r in paired]
    floor_vars: list[Fraction] = []
    for r in paired:
        stats = table.batches[r.batch]
        acc_a = stats.arms.get(arms[0])
        acc_b = stats.arms.get(arms[1])
        assert acc_a is not None and acc_b is not None
        var_a = _arm_variance_per_box(stats, arms[0], endpoint)
        var_b = _arm_variance_per_box(stats, arms[1], endpoint)
        va = var_a if var_a is not None else MAX_ENTROPY_VAR
        vb = var_b if var_b is not None else MAX_ENTROPY_VAR
        floor_vars.append(va / acc_a.boxes + vb / acc_b.boxes)

    lo, hi, se, df, guard = _unweighted_t(contrasts, floor_vars, alpha)
    est = float(_mean(contrasts))
    s2_zero = all(d == contrasts[0] for d in contrasts) and not guard
    if guard:
        warnings.append(
            "所有配对批次的差值完全相同，批间方差为 0；区间已改用箱内方差作为下限，"
            "避免给出零宽度区间。"
        )
    elif s2_zero:
        warnings.append(
            "所有配对批次的差值完全相同，且两臂的箱内方差也都为 0"
            "（所有受试箱结果一致），区间退化为 0 宽度；"
            "它只是“未观察到箱间差异”的事实描述，不能当作标称 95% 区间解读。"
        )

    # influence diagnostics -------------------------------------------------
    # Flag a batch when its leave-one-out studentized residual is large: this
    # asks "would this batch's presence move the estimate far relative to the
    # spread of the remaining batches", which is the quantity that decides
    # whether an extreme production batch is diluting the conclusion.
    #
    # Leave-one-out sums are computed once, so the whole pass is O(k) instead
    # of recomputing each batch's mean over the others.
    k = len(paired)
    values = [float(r.contrast) for r in paired]
    total = math.fsum(values)
    total_sq = math.fsum(v * v for v in values)
    est = total / k
    # Multiple-comparison aware threshold: with k batches, flagging at a fixed
    # z would cry outlier on a large share of null datasets.  A Bonferroni
    # threshold on a t scale (df = k - 2, because the residual spread comes
    # from the other batches) keeps the family-wise false-flag rate near
    # ``alpha``, so a flagged production batch is worth investigating.  It is
    # still a screen, not a formal test: the flag is reported, never used to
    # drop data from the headline estimate.
    if outlier_z is None:
        tail = alpha / (2.0 * k) if k > 0 else alpha / 2.0
        outlier_z = t_critical(2.0 * tail, max(k - 2, 1))
    influence: list[Influence] = []
    flagged: list[str] = []
    # Keep only the most influential rows in memory; the screen still visits
    # every paired batch, so flags are not lost.  This matters for inputs with
    # tens of thousands of batches, where retaining one object per batch would
    # dominate the memory budget.
    top: list[tuple[float, int, Influence]] = []
    for index, (r, value) in enumerate(zip(paired, values)):
        n_other = k - 1
        loo = (total - value) / n_other
        shift = est - loo
        loo_sq = total_sq - value * value
        if n_other > 1:
            loo_s2 = (loo_sq - n_other * loo * loo) / (n_other - 1)
        else:
            loo_s2 = 0.0
        denom = loo_s2 * (1.0 + 1.0 / n_other)
        if denom > 0:
            studentized = (value - loo) / math.sqrt(denom)
        elif k >= 3:
            studentized = 0.0 if shift == 0 else math.copysign(math.inf, shift)
        else:
            # With two batches there is no residual variance to studentize
            # against; both would look like outliers, so report the shift only.
            studentized = 0.0
        is_flag = k >= 3 and abs(studentized) > outlier_z
        if is_flag:
            flagged.append(r.batch)
        entry = Influence(
            batch=r.batch,
            contrast=value,
            leave_one_out_estimate=loo,
            shift_if_removed=shift,
            studentized_residual=studentized,
            flagged=is_flag,
        )
        if len(top) < MAX_INFLUENCE_ROWS:
            heapq.heappush(top, (abs(shift), index, entry))
        elif abs(shift) > top[0][0]:
            heapq.heapreplace(top, (abs(shift), index, entry))
    influence = [entry for _, _, entry in sorted(top, key=lambda item: -item[0])]

    sens_est = sens_lo = sens_hi = None
    exclusions = flagged
    if flagged and len(flagged) < len(paired) - 1:
        flagged_set = set(flagged)
        kept = [r.contrast for r in paired if r.batch not in flagged_set]
        sens_lo, sens_hi = _unweighted_ci_only(kept, alpha)
        sens_est = float(_mean(kept))
        warnings.append(
            "剔除被标记的离群批次后差值仍为 "
            f"{sens_est:+.4f}（原估计 {est:+.4f}）；离群批次的影响见 influence 表。"
        )
    elif flagged:
        warnings.append("离群批次过多，未给出剔除后的敏感性估计。")

    status = SUPPORTED
    reason = (
        f"{k} 个生产批同时做过两种包装，以生产批为独立单位给出批间总体差值。"
    )
    if k < 6:
        warnings.append(
            f"配对批次只有 {k} 个（<6），批间方差本身的估计不稳，"
            "区间偏保守但不应当作精确值；增加配对生产批可明显收紧区间。"
        )

    return ContrastResult(
        endpoint=endpoint,
        estimate=est,
        se=se,
        df=df,
        ci_low=lo,
        ci_high=hi,
        k_paired_batches=k,
        status=status,
        status_reason=reason,
        batches=rows,
        influence=influence,
        sensitivity_estimate=sens_est,
        sensitivity_ci_low=sens_lo,
        sensitivity_ci_high=sens_hi,
        excluded_batches=exclusions + [b for b in single_arm_batches if b not in exclusions],
        flagged_batches=exclusions,
        single_arm_batches=single_arm_batches,
        arm_rates=arm_rates,
        warnings=warnings,
        degenerate_guard_used=guard,
    )


def _unweighted_ci_only(contrasts: list[Fraction], alpha: float) -> tuple[float, float]:
    k = len(contrasts)
    if k < 2:
        raise ValueError("need at least two batches")
    mean = _mean(contrasts)
    s2 = sum(((d - mean) ** 2 for d in contrasts), Fraction(0)) / (k - 1)
    se = math.sqrt(float(s2) / k)
    crit = t_critical(alpha, k - 1)
    return float(mean) - crit * se, float(mean) + crit * se


def estimate_all(
    table: BatchTable,
    endpoints: Iterable[str] = ("severity", "any"),
    arms: tuple[str, str] = ("A", "B"),
    alpha: float = 0.05,
) -> dict[str, ContrastResult]:
    return {
        endpoint: estimate_endpoint(table, endpoint, arms=arms, alpha=alpha)
        for endpoint in endpoints
    }
