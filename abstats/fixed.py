"""Fixed-sample significance tests for two independent binomial proportions.

* :func:`compare_proportions` is the main entry point.  It uses the pooled
  two-proportion score (z) test when the table is well populated and falls
  back to the exact Fisher test for sparse tables (few total conversions),
  where the normal approximation is unreliable.
* :func:`fisher_exact` implements the hypergeometric exact test with the
  standard probability-ordering two-sided definition.

The returned :class:`TwoProportionResult` is JSON-serializable and carries the
Newcombe Wilson confidence interval and an explicit effect direction, so
callers never have to infer sign from a raw z-score.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, asdict, field
from typing import Optional

from .intervals import DifferenceCI, ProportionCI, newcombe_diff_ci, proportion_ci
from .mathx import betainc, chi2_sf, log_comb, norm_sf

__all__ = [
    "TwoProportionResult",
    "compare_proportions",
    "two_proportion_z_test",
    "fisher_exact",
]

SIDES = ("two-sided", "greater", "less")


@dataclass(frozen=True)
class TwoProportionResult:
    control_n: int
    control_x: int
    treatment_n: int
    treatment_x: int
    control_rate: float
    treatment_rate: float
    diff: float  # treatment - control
    relative_lift: Optional[float]
    statistic: Optional[float]   # z or chi2-equivalent / None for exact-only
    p_value: Optional[float]
    alternative: str
    alpha: float
    significant: bool
    direction: str                # treatment_higher / treatment_lower / no_difference / insufficient_data
    method: str
    diff_ci: Optional[DifferenceCI] = None
    control_ci: Optional[ProportionCI] = None
    treatment_ci: Optional[ProportionCI] = None
    fisher_p: Optional[float] = None
    warnings: list = field(default_factory=list)

    def to_dict(self) -> dict:
        d = asdict(self)
        return d


def _validate_side(alternative: str) -> str:
    alt = alternative.lower().replace("-", "_")
    mapping = {
        "two_sided": "two-sided", "two-sided": "two-sided", "twosided": "two-sided",
        "greater": "greater", "larger": "greater", "treatment_greater": "greater",
        "less": "less", "smaller": "less", "treatment_less": "less",
    }
    if alt not in mapping:
        raise ValueError(f"alternative must be one of {SIDES}, got {alternative!r}")
    return mapping[alt]


def two_proportion_z_test(x_c: int, n_c: int, x_t: int, n_t: int,
                          alternative: str = "two-sided") -> tuple[float, float]:
    """Pooled score test for ``p_t == p_c``.  Returns ``(z, p_value)``."""
    alt = _validate_side(alternative)
    if n_c <= 0 or n_t <= 0:
        raise ValueError("both arms must have at least one observation")
    if not (0 <= x_c <= n_c and 0 <= x_t <= n_t):
        raise ValueError("conversion counts must satisfy 0 <= x <= n")
    n_total = n_c + n_t
    k_total = x_c + x_t
    p_pool = k_total / n_total
    if p_pool == 0.0 or p_pool == 1.0:
        # No variation at all: observed difference is exactly zero.
        return 0.0, 1.0
    se0 = math.sqrt(p_pool * (1.0 - p_pool) * (1.0 / n_c + 1.0 / n_t))
    if se0 == 0.0:  # p_pool at boundary of float range, effectively impossible
        return 0.0, 1.0
    z = ((x_t / n_t) - (x_c / n_c)) / se0
    if alt == "two-sided":
        p = 2.0 * norm_sf(abs(z))
    elif alt == "greater":
        p = norm_sf(z)  # P(Z >= z); positive z supports treatment higher
    else:
        p = norm_sf(-z)
    return z, min(1.0, max(0.0, p))


def fisher_exact(x1: int, n1: int, x2: int, n2: int,
                  alternative: str = "two-sided") -> float:
    """Fisher's exact test for a 2x2 table.

    Group 1 has ``x1`` successes out of ``n1``; group 2 has ``x2`` out of
    ``n2``.  Under the null, conditional on the margins, ``X1`` follows a
    hypergeometric distribution.  The two-sided p-value sums probabilities
    no larger than the observed table's probability (probability ordering).
    """
    alt = _validate_side(alternative)
    if n1 <= 0 or n2 <= 0:
        raise ValueError("both groups must have at least one observation")
    if not (0 <= x1 <= n1 and 0 <= x2 <= n2):
        raise ValueError("success counts must satisfy 0 <= x <= n")

    n = n1 + n2
    k = x1 + x2  # total successes
    # Feasible support for X1.
    lo = max(0, n1 - (n - k))
    hi = min(n1, k)
    if lo == hi:
        return 1.0

    def log_pmf(k1: int) -> float:
        # log C(k, k1) + log C(n-k, n1-k1) - log C(n, n1)
        return (log_comb(k, k1) + log_comb(n - k, n1 - k1)
                - log_comb(n, n1))

    log_obs = log_pmf(x1)
    if alt == "greater":
        # P(X1 >= observed) -- group 1 is the treatment-oriented group.
        return min(1.0, sum(math.exp(log_pmf(k1)) for k1 in range(x1, hi + 1)))
    if alt == "less":
        return min(1.0, sum(math.exp(log_pmf(k1)) for k1 in range(lo, x1 + 1)))

    # Two-sided: probability ordering with a small relative tolerance so
    # floating-point noise does not split ties.
    p_obs = math.exp(log_obs)
    total = 0.0
    for k1 in range(lo, hi + 1):
        p_k = math.exp(log_pmf(k1))
        if p_k <= p_obs * (1.0 + 1e-12) + 1e-300:
            total += p_k
    return min(1.0, total)


def compare_proportions(control: tuple[int, int] | dict | None = None,
                        treatment: tuple[int, int] | dict | None = None,
                        alpha: float = 0.05,
                        alternative: str = "two-sided",
                        method: str = "auto",
                        control_counts: Optional[tuple[int, int]] = None,
                        treatment_counts: Optional[tuple[int, int]] = None,
                        ) -> TwoProportionResult:
    """Compare two independent binomial rates (control vs treatment).

    Parameters
    ----------
    control, treatment:
        ``(n, x)`` tuples (sample size, conversions) or dicts with keys
        ``n``/``x`` (also accepts ``conversions``).  The explicit keyword
        ``control_counts``/``treatment_counts`` are equivalent.
    alpha:
        Significance level (default 0.05).
    alternative:
        ``'two-sided'`` (default), ``'greater'`` (treatment > control) or
        ``'less'``.
    method:
        ``'auto'`` (default): score z for tables with more than ~40 total
        conversions and all expected cell counts adequate, otherwise Fisher
        exact; ``'z'`` forces the score test; ``'fisher'`` forces exact.
    """
    if not 0.0 < alpha < 1.0:
        raise ValueError(f"alpha must be in (0,1), got {alpha}")
    alt = _validate_side(alternative)

    cc = control_counts if control_counts is not None else control
    tt = treatment_counts if treatment_counts is not None else treatment
    c_n, c_x = _coerce_counts(cc, "control")
    t_n, t_x = _coerce_counts(tt, "treatment")

    warnings: list[str] = []
    if c_n == 0 or t_n == 0:
        return TwoProportionResult(
            control_n=c_n, control_x=c_x, treatment_n=t_n, treatment_x=t_x,
            control_rate=0.0 if c_n == 0 else c_x / c_n,
            treatment_rate=0.0 if t_n == 0 else t_x / t_n,
            diff=0.0, relative_lift=None, statistic=None, p_value=None,
            alternative=alt, alpha=alpha, significant=False,
            direction="insufficient_data", method="none",
            diff_ci=newcombe_diff_ci(t_x, t_n, c_x, c_n, alpha) if c_n and t_n else None,
            warnings=["one arm has zero observations; no test performed"],
        )

    p_c = c_x / c_n
    p_t = t_x / t_n
    diff = p_t - p_c
    rel_lift = (diff / p_c) if p_c > 0 else (math.inf if p_t > 0 else 0.0)

    use_fisher = method == "fisher"
    if method == "auto":
        # Use the exact test when the hypergeometric support is small: the
        # support width is bounded by min(total successes, total failures).
        # This covers sparse events, zero cells and all-zero tables while
        # keeping the exact enumeration cheap and leaving dense tables to the
        # accurate pooled score normal approximation.
        total_x = c_x + t_x
        total_fail = (c_n - c_x) + (t_n - t_x)
        if min(total_x, total_fail) <= 40:
            use_fisher = True
    elif method not in ("z", "score", "fisher"):
        raise ValueError(f"method must be 'auto', 'z' or 'fisher', got {method!r}")

    fisher_p = None
    if use_fisher:
        p_value = fisher_exact(c_x, c_n, t_x, t_n, alt)
        fisher_p = p_value
        statistic = None
        used_method = "fisher_exact"
        if c_x + t_x > 0 and c_x + t_x < c_n + t_n:
            z, _ = two_proportion_z_test(c_x, c_n, t_x, t_n, alt)
            statistic = z  # reported as descriptive score z alongside exact p
    else:
        z, p_value = two_proportion_z_test(c_x, c_n, t_x, t_n, alt)
        statistic = z
        used_method = "pooled_score_z"

    significant = p_value <= alpha
    if significant:
        if diff > 0:
            direction = "treatment_higher"
        elif diff < 0:
            direction = "treatment_lower"
        else:
            direction = "no_difference"
    else:
        # Direction is still reported from the observed effect so callers can
        # see which way the point estimate points.
        if diff > 0:
            direction = "treatment_higher"
        elif diff < 0:
            direction = "treatment_lower"
        else:
            direction = "no_difference"

    diff_ci = newcombe_diff_ci(t_x, t_n, c_x, c_n, alpha)
    c_ci = proportion_ci(c_x, c_n, alpha, method="auto")
    t_ci = proportion_ci(t_x, t_n, alpha, method="auto")

    if use_fisher and (c_x + t_x) > 0:
        warnings.append(
            "sparse table: Fisher exact p-value used; the z statistic is "
            "descriptive only")
    if p_c == 0.0 and p_t == 0.0:
        warnings.append("zero conversions in both arms: effect is exactly zero")

    return TwoProportionResult(
        control_n=c_n, control_x=c_x, treatment_n=t_n, treatment_x=t_x,
        control_rate=p_c, treatment_rate=p_t, diff=diff,
        relative_lift=rel_lift if math.isfinite(rel_lift) else None,
        statistic=statistic, p_value=p_value, alternative=alt, alpha=alpha,
        significant=significant, direction=direction, method=used_method,
        diff_ci=diff_ci, control_ci=c_ci, treatment_ci=t_ci,
        fisher_p=fisher_p, warnings=warnings,
    )


def _coerce_counts(value, label: str) -> tuple[int, int]:
    if value is None:
        raise ValueError(f"{label} counts are required as (n, x) or {{'n':..,'x':..}}")
    if isinstance(value, dict):
        n = value.get("n", value.get("sample_size", value.get("users")))
        x = value.get("x", value.get("conversions", value.get("successes", value.get("events"))))
        if n is None or x is None:
            raise ValueError(f"{label} dict must contain n and x/conversions")
        n, x = int(n), int(x)
    else:
        try:
            n, x = value
        except (TypeError, ValueError) as exc:
            raise ValueError(
                f"{label} must be a (n, x) tuple or dict, got {value!r}") from exc
        n, x = int(n), int(x)
    if n < 0 or x < 0 or x > n:
        raise ValueError(f"{label} invalid counts: n={n}, x={x}")
    return n, x


def chi_square_2x2(c_x: int, n_c: int, t_x: int, n_t: int) -> tuple[float, float]:
    """Pearson chi-square statistic and p for the 2x2 table (df=1)."""
    z, p = two_proportion_z_test(c_x, n_c, t_x, n_t, "two-sided")
    return z * z, chi2_sf(z * z, 1.0)
