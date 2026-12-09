"""Confidence intervals for proportions and two-arm contrasts.

The classic Wald interval ``p_hat +/- z sqrt(p_hat(1-p_hat)/n)`` can spill
outside ``[0, 1]`` for rare events or tiny samples and has poor coverage.
This module instead provides:

* :func:`wilson_ci` -- Wilson score interval, closed form, always inside
  ``[0, 1]``, excellent coverage even for ``x = 0``;
* :func:`jeffreys_ci` -- Beta(1/2, 1/2) posterior quantile interval,
  bounded and with near-nominal frequentist coverage (recommended for rare
  events);
* :func:`clopper_pearson_ci` -- exact binomial interval, guaranteed
  coverage ``>= 1 - alpha``, the conservative gold standard for zero events;
* :func:`newcombe_diff_ci` -- Newcombe's hybrid Wilson interval for the
  difference of two proportions (Method 10), always inside ``[-1, 1]``;
* :func:`risk_ratio_ci` -- log risk-ratio interval with a Haldane-Anscombe
  correction when a cell is zero.

Every function is defensive about zero counts / zero denominators and never
raises on the boundary cases called out in the task (all-zero conversions,
extreme imbalance, ...).
"""

from __future__ import annotations

import math
from dataclasses import dataclass, asdict
from typing import Optional, Tuple

from .mathx import beta_ppf, clamp, norm_ppf

__all__ = [
    "ProportionCI",
    "DifferenceCI",
    "RiskRatioCI",
    "wilson_ci",
    "jeffreys_ci",
    "clopper_pearson_ci",
    "proportion_ci",
    "newcombe_diff_ci",
    "risk_ratio_ci",
    "wald_proportion_ci",
]


@dataclass(frozen=True)
class ProportionCI:
    """A confidence interval for a single binomial proportion."""

    estimate: float
    lower: float
    upper: float
    alpha: float
    method: str
    n: int
    x: int
    note: Optional[str] = None

    @property
    def width(self) -> float:
        return self.upper - self.lower

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass(frozen=True)
class DifferenceCI:
    """Confidence interval for ``p_treatment - p_control``."""

    estimate: float
    lower: float
    upper: float
    alpha: float
    method: str

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass(frozen=True)
class RiskRatioCI:
    """Confidence interval for ``RR = p_treatment / p_control``."""

    estimate: Optional[float]
    lower: Optional[float]
    upper: Optional[float]
    alpha: float
    method: str
    note: Optional[str] = None

    def to_dict(self) -> dict:
        return asdict(self)


def _check_counts(x: int, n: int) -> None:
    if not isinstance(n, int) or isinstance(n, bool) or n < 0:
        raise ValueError(f"n must be a non-negative integer, got {n!r}")
    if not isinstance(x, int) or isinstance(x, bool) or x < 0:
        raise ValueError(f"x must be a non-negative integer, got {x!r}")
    if x > n:
        raise ValueError(f"conversions x={x} cannot exceed sample size n={n}")


def wald_proportion_ci(x: int, n: int, alpha: float = 0.05) -> ProportionCI:
    """Legacy Wald interval.

    Provided only for comparison / diagnostics -- it is *not* used by the
    engine's default reporting because it can leave ``[0, 1]``.
    """
    _check_counts(x, n)
    z = norm_ppf(1.0 - alpha / 2.0)
    if n == 0:
        return ProportionCI(0.0, 0.0, 1.0, alpha, "wald", n, x,
                            note="no observations; interval is uninformative")
    p = x / n
    se = math.sqrt(p * (1.0 - p) / n)
    lo = p - z * se
    hi = p + z * se
    note = None
    if lo < 0.0 or hi > 1.0:
        note = "wald interval spilled outside [0,1]; use wilson/jeffreys/cp"
    return ProportionCI(p, clamp(lo, 0.0, 1.0), clamp(hi, 0.0, 1.0),
                        alpha, "wald", n, x, note=note)


def wilson_ci(x: int, n: int, alpha: float = 0.05) -> ProportionCI:
    """Wilson score interval (1927), closed form and inherently bounded."""
    _check_counts(x, n)
    if n == 0:
        return ProportionCI(0.0, 0.0, 1.0, alpha, "wilson", n, x,
                            note="no observations; interval is uninformative")
    z = norm_ppf(1.0 - alpha / 2.0)
    z2 = z * z
    p = x / n
    denom = 1.0 + z2 / n
    center = (p + z2 / (2.0 * n)) / denom
    half = (z / denom) * math.sqrt(p * (1.0 - p) / n + z2 / (4.0 * n * n))
    lo = clamp(center - half, 0.0, 1.0)
    hi = clamp(center + half, 0.0, 1.0)
    return ProportionCI(p, lo, hi, alpha, "wilson", n, x)


def jeffreys_ci(x: int, n: int, alpha: float = 0.05) -> ProportionCI:
    """Jeffreys interval: equal-tail Beta(x+1/2, n-x+1/2) quantiles.

    Has coverage close to the nominal level across the whole parameter range
    (including ``x = 0``) and always stays strictly inside ``[0, 1]`` for
    ``n > 0``.
    """
    _check_counts(x, n)
    if n == 0:
        return ProportionCI(0.0, 0.0, 1.0, alpha, "jeffreys", n, x,
                            note="no observations; interval is uninformative")
    a = x + 0.5
    b = n - x + 0.5
    lo = beta_ppf(alpha / 2.0, a, b)
    hi = beta_ppf(1.0 - alpha / 2.0, a, b)
    return ProportionCI(x / n, clamp(lo, 0.0, 1.0), clamp(hi, 0.0, 1.0),
                        alpha, "jeffreys", n, x)


def clopper_pearson_ci(x: int, n: int, alpha: float = 0.05) -> ProportionCI:
    """Clopper-Pearson exact binomial interval.

    Guarantees coverage at least ``1 - alpha`` for every true rate; it is
    conservative but never out of bounds and is the right reference for
    zero-event regulatory-style reporting.
    """
    _check_counts(x, n)
    if n == 0:
        return ProportionCI(0.0, 0.0, 1.0, alpha, "clopper_pearson", n, x,
                            note="no observations; interval is uninformative")
    if x == 0:
        lo = 0.0
    else:
        lo = beta_ppf(alpha / 2.0, float(x), float(n - x + 1))
    if x == n:
        hi = 1.0
    else:
        hi = beta_ppf(1.0 - alpha / 2.0, float(x + 1), float(n - x))
    return ProportionCI(x / n, clamp(lo, 0.0, 1.0), clamp(hi, 0.0, 1.0),
                        alpha, "clopper_pearson", n, x)


_METHODS = {
    "wilson": wilson_ci,
    "jeffreys": jeffreys_ci,
    "cp": clopper_pearson_ci,
    "clopper_pearson": clopper_pearson_ci,
    "exact": clopper_pearson_ci,
    "wald": wald_proportion_ci,
}


def proportion_ci(x: int, n: int, alpha: float = 0.05,
                  method: str = "auto") -> ProportionCI:
    """Confidence interval for a binomial rate.

    ``method='auto'`` (the default) selects the Jeffreys interval for sparse
    counts (``x == 0`` or ``x <= 20``) and the Wilson interval otherwise;
    both are bounded with good coverage.  Explicit choices: ``wilson``,
    ``jeffreys``, ``clopper_pearson`` (alias ``cp``/``exact``), ``wald``.
    """
    _check_counts(x, n)
    if method == "auto":
        if n == 0:
            return wilson_ci(x, n, alpha)
        if x == 0 or x <= 20 or n - x <= 20:
            return jeffreys_ci(x, n, alpha)
        return wilson_ci(x, n, alpha)
    key = method.lower().replace("-", "_")
    if key not in _METHODS:
        raise ValueError(
            f"unknown CI method {method!r}; choose from {sorted(set(_METHODS))}")
    return _METHODS[key](x, n, alpha)


def newcombe_diff_ci(x_t: int, n_t: int, x_c: int, n_c: int,
                    alpha: float = 0.05) -> DifferenceCI:
    """Newcombe hybrid score interval (Method 10) for ``p_t - p_c``.

    Combines the Wilson limits of the two arms.  It has coverage close to
    nominal even for rare events / severe imbalance and is mathematically
    constrained to ``[-1, 1]``.
    """
    _check_counts(x_t, n_t)
    _check_counts(x_c, n_c)
    if n_t == 0 or n_c == 0:
        return DifferenceCI(
            estimate=(x_t / n_t if n_t else 0.0) - (x_c / n_c if n_c else 0.0),
            lower=-1.0, upper=1.0, alpha=alpha, method="newcombe_wilson",
        )
    wt = wilson_ci(x_t, n_t, alpha)
    wc = wilson_ci(x_c, n_c, alpha)
    d = wt.estimate - wc.estimate
    # Lower side: treatment may be as low as wt.lower while control as high
    # as wc.upper; quadrature combination of the Wilson deficits.
    lower = d - math.sqrt((wt.estimate - wt.lower) ** 2
                          + (wc.upper - wc.estimate) ** 2)
    upper = d + math.sqrt((wt.upper - wt.estimate) ** 2
                          + (wc.estimate - wc.lower) ** 2)
    return DifferenceCI(clamp(d, -1.0, 1.0), clamp(lower, -1.0, 1.0),
                        clamp(upper, -1.0, 1.0), alpha, "newcombe_wilson")


def risk_ratio_ci(x_t: int, n_t: int, x_c: int, n_c: int,
                  alpha: float = 0.05) -> RiskRatioCI:
    """Confidence interval for the risk ratio ``p_t / p_c``.

    Uses the standard log-RR delta-method interval when all four cells are
    positive; otherwise applies the Haldane-Anscombe +0.5 correction to the
    2x2 table so the computation never divides by zero.  A zero control
    count with positive treatment count yields ``RR = +inf`` with a finite
    corrected interval (flagged in ``note``).
    """
    _check_counts(x_t, n_t)
    _check_counts(x_c, n_c)
    z = norm_ppf(1.0 - alpha / 2.0)
    if n_t == 0 or n_c == 0:
        return RiskRatioCI(None, None, None, alpha, "log_rr",
                           note="an arm has no observations")
    p_t = x_t / n_t
    p_c = x_c / n_c
    if x_c == 0 and x_t == 0:
        return RiskRatioCI(0.0, 0.0, math.inf, alpha, "log_rr_haldane",
                           note="no conversions in either arm; RR is uninformative")
    corrected = x_t == 0 or x_c == 0 or (n_t - x_t) == 0 or (n_c - x_c) == 0
    if corrected:
        a = x_t + 0.5
        b = n_t - x_t + 0.5
        c = x_c + 0.5
        d = n_c - x_c + 0.5
        rr = (a / (a + b)) / (c / (c + d))
        se = math.sqrt(1.0 / a - 1.0 / (a + b)
                       + 1.0 / c - 1.0 / (c + d))
        note = "zero/extreme cell: Haldane-Anscombe +0.5 correction applied"
        method = "log_rr_haldane"
        raw_rr = math.inf if x_c == 0 and x_t > 0 else (
            0.0 if x_t == 0 and x_c > 0 else rr)
    else:
        rr = p_t / p_c
        # Delta-method variance of log(RR): 1/x_t - 1/n_t + 1/x_c - 1/n_c
        se = math.sqrt(1.0 / x_t - 1.0 / n_t + 1.0 / x_c - 1.0 / n_c)
        note = None
        method = "log_rr"
        raw_rr = rr
    log_lo = math.log(rr) - z * se
    log_hi = math.log(rr) + z * se
    lo = math.exp(log_lo)
    hi = math.exp(log_hi)
    return RiskRatioCI(raw_rr, lo, hi, alpha, method, note=note)
