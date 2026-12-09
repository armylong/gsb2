"""Traffic allocation imbalance / Sample Ratio Mismatch (SRM) detection.

Before trusting any experiment result the observed assignment counts must be
checked against the designed split.  A mismatch (the classic "SRM") usually
means the tracking/assignment pipeline dropped or duplicated users, and any
downstream significance test is then invalid.

The primary test is the Pearson chi-square goodness-of-fit against the
expected allocation proportions.  For the common two-arm case an exact
two-sided binomial test is reported alongside as a cross-check.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, asdict, field
from typing import Mapping, Sequence, Union

from .mathx import betainc, chi2_sf

__all__ = [
    "ArmAllocation",
    "ImbalanceResult",
    "check_allocation",
    "check_split_ratio",
]

CountsLike = Union[Mapping[str, int], Sequence[int]]
ProportionsLike = Union[Mapping[str, float], Sequence[float], None]


@dataclass(frozen=True)
class ArmAllocation:
    name: str
    observed: int
    expected_count: float
    observed_share: float
    expected_share: float
    standardized_residual: float  # (O - E) / sqrt(E)
    observed_over_expected: float  # O / E


@dataclass(frozen=True)
class ImbalanceResult:
    """Result of an allocation balance check."""

    total: int
    k_arms: int
    chi2: float
    df: int
    p_value: float
    alpha: float
    srm_detected: bool
    arms: list
    binomial_p: float | None = None
    method: str = "pearson_chi2_gof"
    recommendation: str = ""
    warnings: list = field(default_factory=list)

    def to_dict(self) -> dict:
        d = asdict(self)
        return d


def _normalize_counts(counts: CountsLike) -> tuple[list[str], list[int]]:
    if isinstance(counts, Mapping):
        names = [str(k) for k in counts.keys()]
        vals = [int(v) for v in counts.values()]
    else:
        vals = [int(v) for v in counts]
        names = [f"arm_{i}" for i in range(len(vals))]
    if len(vals) < 2:
        raise ValueError("allocation check requires at least two arms")
    for name, v in zip(names, vals):
        if isinstance(v, bool) or v < 0:
            raise ValueError(f"count for arm {name!r} must be a non-negative integer, got {v!r}")
    return names, vals


def _normalize_props(names: Sequence[str], props: ProportionsLike) -> list[float]:
    k = len(names)
    if props is None:
        return [1.0 / k] * k
    if isinstance(props, Mapping):
        try:
            raw = [float(props[name]) for name in names]
        except KeyError as exc:
            raise ValueError(f"expected proportions missing arm {exc.args[0]!r}") from exc
    else:
        raw = [float(v) for v in props]
    if len(raw) != k:
        raise ValueError(
            f"expected proportions length {len(raw)} does not match {k} arms")
    if any(p <= 0.0 or not math.isfinite(p) for p in raw):
        raise ValueError(f"expected proportions must all be positive finite, got {raw}")
    total = sum(raw)
    if total <= 0:
        raise ValueError("expected proportions must sum to a positive value")
    return [p / total for p in raw]


def _binomial_two_sided_p(x: int, n: int, p0: float) -> float:
    """Exact central two-sided binomial p-value for X ~ Bin(n, p0)."""
    if n == 0:
        return 1.0
    if x < 0 or x > n:
        raise ValueError("x outside [0, n]")
    # P(X <= x) = I_{1-p0}(n-x, x+1) ; P(X >= x) = I_{p0}(x, n-x+1)
    p_le = betainc(n - x, x + 1, 1.0 - p0) if x < n else 1.0
    p_ge = betainc(x, n - x + 1, p0) if x > 0 else 1.0
    return min(1.0, 2.0 * min(p_le, p_ge))


def check_allocation(counts: CountsLike,
                      expected_proportions: ProportionsLike = None,
                      alpha: float = 0.001) -> ImbalanceResult:
    """Test whether observed arm counts match the designed split.

    Parameters
    ----------
    counts:
        Mapping ``{arm_name: n_users}`` or a sequence of counts.
    expected_proportions:
        Mapping/sequence of the designed shares (need not sum to exactly 1;
        they are normalized).  Defaults to equal 1/k splits.
    alpha:
        Significance level for the SRM decision.  The industry convention
        is a strict ``0.001`` (a mismatch almost always indicates a pipeline
        fault rather than chance); any value in ``(0, 1)`` is accepted.
    """
    if not 0.0 < alpha < 1.0:
        raise ValueError(f"alpha must be in (0,1), got {alpha}")
    names, vals = _normalize_counts(counts)
    props = _normalize_props(names, expected_proportions)
    total = sum(vals)
    warnings: list[str] = []
    if total == 0:
        return ImbalanceResult(
            total=0, k_arms=len(names), chi2=0.0, df=len(names) - 1,
            p_value=1.0, alpha=alpha, srm_detected=False, arms=[],
            recommendation="no observations yet; allocation check skipped")

    arms: list[ArmAllocation] = []
    chi2 = 0.0
    for name, obs, p in zip(names, vals, props):
        expected = total * p
        chi2 += (obs - expected) ** 2 / expected
        arms.append(ArmAllocation(
            name=name, observed=obs, expected_count=expected,
            observed_share=obs / total, expected_share=p,
            standardized_residual=(obs - expected) / math.sqrt(expected),
            observed_over_expected=obs / expected,
        ))

    df = len(names) - 1
    p_value = chi2_sf(chi2, float(df))
    srm = p_value < alpha

    binom_p = None
    if len(names) == 2:
        binom_p = _binomial_two_sided_p(vals[0], total, props[0])

    if srm:
        worst = max(arms, key=lambda a: abs(a.standardized_residual))
        recommendation = (
            f"SRM detected at alpha={alpha}: arm {worst.name!r} deviates most "
            f"(observed share {worst.observed_share:.4f} vs expected "
            f"{worst.expected_share:.4f}, z={worst.standardized_residual:+.2f}). "
            "Do NOT interpret treatment effects until assignment/logging is fixed."
        )
    else:
        recommendation = (
            f"Allocation consistent with designed split (chi2 p={p_value:.4g} "
            f">= alpha={alpha:g}); proceed to effect analysis."
        )
    if binom_p is not None and binom_p < alpha and not srm:
        warnings.append(
            f"exact binomial check flags imbalance (p={binom_p:.4g}) although "
            "the chi-square test does not; inspect the split manually")

    return ImbalanceResult(
        total=total, k_arms=len(names), chi2=chi2, df=df,
        p_value=p_value, alpha=alpha, srm_detected=srm, arms=arms,
        binomial_p=binom_p, warnings=warnings, recommendation=recommendation,
    )


def check_split_ratio(n_control: int, n_treatment: int,
                      expected_control_share: float = 0.5,
                      alpha: float = 0.001) -> ImbalanceResult:
    """Convenience wrapper for the common two-arm A/B split."""
    if not 0.0 < expected_control_share < 1.0:
        raise ValueError("expected_control_share must lie strictly in (0,1)")
    return check_allocation(
        {"control": n_control, "treatment": n_treatment},
        expected_proportions={"control": expected_control_share,
                              "treatment": 1.0 - expected_control_share},
        alpha=alpha,
    )
