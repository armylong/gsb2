"""Numerical primitives for the abstats engine.

Only the Python standard library (``math``) is used.  The module provides the
distribution functions needed by the A/B analysis engine:

* standard normal CDF / survival / quantile (Acklam approximation + Newton
  polish, accurate to ~1e-12);
* regularized incomplete gamma (chi-square survival);
* regularized incomplete beta (binomial / beta / Student-t tails and
  Clopper-Pearson / Jeffreys quantiles);
* a robust ``beta_ppf`` bisection inverse and ``logsumexp``.

All routines are deterministic and pure functions of their arguments so that
results are reproducible across machines and Python patch versions.
"""

from __future__ import annotations

import math
from typing import Sequence

__all__ = [
    "log_comb",
    "norm_pdf",
    "norm_cdf",
    "norm_sf",
    "norm_ppf",
    "chi2_sf",
    "t_sf_two_sided",
    "betainc",
    "beta_ppf",
    "gammainc_lower",
    "gammainc_upper",
    "logsumexp",
    "clamp",
]

_SQRT2 = math.sqrt(2.0)
_SQRT2PI = math.sqrt(2.0 * math.pi)
_LOG_SQRT2PI = math.log(_SQRT2PI)
_EPS = 1e-15
_FPMIN = 1e-300


def clamp(value: float, lo: float, hi: float) -> float:
    """Clamp *value* into ``[lo, hi]`` (handles NaN by returning *lo*)."""
    if value != value:  # NaN
        return lo
    if value < lo:
        return lo
    if value > hi:
        return hi
    return value


def log_comb(n: int, k: int) -> float:
    """Log of the binomial coefficient ``C(n, k)`` via ``lgamma``."""
    if k < 0 or k > n or n < 0:
        raise ValueError(f"invalid binomial coefficient arguments: n={n!r}, k={k!r}")
    k = min(k, n - k)
    if k == 0:
        return 0.0
    # math.comb is exact and fast for moderate n; lgamma keeps huge n safe.
    if n <= 10000:
        return math.log(math.comb(n, k))
    return (
        math.lgamma(n + 1.0)
        - math.lgamma(k + 1.0)
        - math.lgamma(n - k + 1.0)
    )


# ---------------------------------------------------------------------------
# Normal distribution
# ---------------------------------------------------------------------------

def norm_pdf(z: float) -> float:
    """Standard normal density at *z*."""
    return math.exp(-0.5 * z * z) / _SQRT2PI


def norm_cdf(z: float) -> float:
    """Standard normal CDF ``Phi(z)`` using ``erf/erfc`` (accurate everywhere)."""
    if z >= 0.0:
        # Complement the small upper tail to avoid cancellation near Phi=1.
        return 1.0 - 0.5 * math.erfc(z / _SQRT2)
    # For negative z the lower tail is the small quantity.
    return 0.5 * math.erfc(-z / _SQRT2)


def norm_sf(z: float) -> float:
    """Standard normal survival ``P(Z >= z)``."""
    return 0.5 * math.erfc(z / _SQRT2)


# Peter Acklam's rational approximation to the inverse normal CDF.
_ACKLAM_A = (
    -3.969683028665376e01,
    2.209460984245205e02,
    -2.759285104469687e02,
    1.383577518672690e02,
    -3.066479806614716e01,
    2.506628277459239e00,
)
_ACKLAM_B = (
    -5.447609879822406e01,
    1.615858368580409e02,
    -1.556989798598866e02,
    6.680131188771972e01,
    -1.328068155288572e01,
)
_ACKLAM_C = (
    -7.784894002430293e-03,
    -3.223964580411365e-01,
    -2.400758277161838e00,
    -2.549732539343734e00,
    4.374664141464968e00,
    2.938163982698783e00,
)
_ACKLAM_D = (
    7.784695709041462e-03,
    3.224671290700398e-01,
    2.445134137142996e00,
    3.754408661907416e00,
)
def _horner(coeffs: Sequence[float], x: float) -> float:
    """Evaluate ``c[0]*x**(n-1) + ... + c[n-1]`` via Horner's rule."""
    result = 0.0
    for c in coeffs:
        result = result * x + c
    return result


_P_LOW = 0.02425
_P_HIGH = 1.0 - _P_LOW


def norm_ppf(p: float) -> float:
    """Inverse standard normal CDF (quantile) for ``0 < p < 1``.

    Uses Acklam's rational start followed by Newton iterations against
    ``norm_cdf``; accuracy is ~1e-12 or better at the probability levels
    used by the engine (and machine precision near the common alpha values).
    """
    if p <= 0.0:
        return -math.inf
    if p >= 1.0:
        return math.inf
    if p < _P_LOW:
        q = math.sqrt(-2.0 * math.log(p))
        x = _horner(_ACKLAM_C, q) / _horner(_ACKLAM_D + (1.0,), q)
    elif p <= _P_HIGH:
        q = p - 0.5
        r = q * q
        x = q * _horner(_ACKLAM_A, r) / _horner(_ACKLAM_B + (1.0,), r)
    else:
        q = math.sqrt(-2.0 * math.log(1.0 - p))
        x = -_horner(_ACKLAM_C, q) / _horner(_ACKLAM_D + (1.0,), q)

    # Newton refinement: x <- x - (Phi(x) - p) / phi(x)
    for _ in range(8):
        cdf = norm_cdf(x)
        pdf = norm_pdf(x)
        if pdf <= 0.0 or not math.isfinite(pdf):
            break
        step = (cdf - p) / pdf
        x -= step
        if abs(step) <= 1e-14 * max(1.0, abs(x)):
            break
    return x


# ---------------------------------------------------------------------------
# Incomplete gamma / chi-square
# ---------------------------------------------------------------------------

def _gamma_series_lower(a: float, x: float) -> float:
    """Regularized lower incomplete gamma P(a, x), series representation."""
    if x == 0.0:
        return 0.0
    ap = a
    term = 1.0 / a
    total = term
    for _ in range(2000):
        ap += 1.0
        term *= x / ap
        total += term
        if abs(term) <= abs(total) * 1e-15:
            break
    log_prefix = -x + a * math.log(x) - math.lgamma(a)
    return total * math.exp(log_prefix)


def _gamma_cf_upper(a: float, x: float) -> float:
    """Regularized upper incomplete gamma Q(a, x), continued fraction."""
    b = x + 1.0 - a
    c = 1.0 / _FPMIN
    d = 1.0 / b
    h = d
    for i in range(1, 2001):
        an = -i * (i - a)
        b += 2.0
        d = an * d + b
        if abs(d) < _FPMIN:
            d = _FPMIN
        c = b + an / c
        if abs(c) < _FPMIN:
            c = _FPMIN
        d = 1.0 / d
        delta = d * c
        h *= delta
        if abs(delta - 1.0) < 1e-14:
            break
    log_prefix = -x + a * math.log(x) - math.lgamma(a)
    return math.exp(log_prefix) * h


def gammainc_lower(a: float, x: float) -> float:
    """Regularized lower incomplete gamma ``P(a, x)``."""
    if x < 0.0 or a <= 0.0:
        raise ValueError(f"gammainc requires a>0 and x>=0, got a={a}, x={x}")
    if x == 0.0:
        return 0.0
    if x < a + 1.0:
        return clamp(_gamma_series_lower(a, x), 0.0, 1.0)
    return clamp(1.0 - _gamma_cf_upper(a, x), 0.0, 1.0)


def gammainc_upper(a: float, x: float) -> float:
    """Regularized upper incomplete gamma ``Q(a, x)``."""
    if x < 0.0 or a <= 0.0:
        raise ValueError(f"gammainc requires a>0 and x>=0, got a={a}, x={x}")
    if x == 0.0:
        return 1.0
    if x >= a + 1.0:
        return clamp(_gamma_cf_upper(a, x), 0.0, 1.0)
    return clamp(1.0 - _gamma_series_lower(a, x), 0.0, 1.0)


def chi2_sf(stat: float, df: float) -> float:
    """Survival function of a chi-square variable with ``df`` degrees.

    ``stat`` must be non-negative.  ``df == 1`` uses ``erfc`` directly which
    is both faster and more accurate in the tails.
    """
    if stat < 0.0:
        raise ValueError(f"chi-square statistic must be non-negative, got {stat}")
    if df <= 0:
        raise ValueError(f"degrees of freedom must be positive, got {df}")
    if stat == 0.0:
        return 1.0
    if df == 1.0:
        return 0.5 * math.erfc(math.sqrt(stat / 2.0)) * 2.0
    return gammainc_upper(df / 2.0, stat / 2.0)


def t_sf_two_sided(t: float, df: float) -> float:
    """Two-sided Student-t p-value ``P(|T_df| >= |t|)`` via the beta identity."""
    if df <= 0:
        raise ValueError(f"t degrees of freedom must be positive, got {df}")
    t = abs(t)
    if t == 0.0:
        return 1.0
    # P(|T| > t) = I_{df/(df+t^2)}(df/2, 1/2)
    x = df / (df + t * t)
    return clamp(betainc(df / 2.0, 0.5, x), 0.0, 1.0)


# ---------------------------------------------------------------------------
# Incomplete beta / beta quantile
# ---------------------------------------------------------------------------

def _betacf(a: float, b: float, x: float) -> float:
    """Continued fraction for the incomplete beta function (Numerical Recipes)."""
    qab = a + b
    qap = a + 1.0
    qam = a - 1.0
    c = 1.0
    d = 1.0 - qab * x / qap
    if abs(d) < _FPMIN:
        d = _FPMIN
    d = 1.0 / d
    h = d
    for m in range(1, 500):
        m2 = 2 * m
        aa = m * (b - m) * x / ((qam + m2) * (a + m2))
        d = 1.0 + aa * d
        if abs(d) < _FPMIN:
            d = _FPMIN
        c = 1.0 + aa / c
        if abs(c) < _FPMIN:
            c = _FPMIN
        d = 1.0 / d
        h *= d * c

        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
        d = 1.0 + aa * d
        if abs(d) < _FPMIN:
            d = _FPMIN
        c = 1.0 + aa / c
        if abs(c) < _FPMIN:
            c = _FPMIN
        d = 1.0 / d
        delta = d * c
        h *= delta
        if abs(delta - 1.0) < 1e-14:
            break
    return h


def betainc(a: float, b: float, x: float) -> float:
    """Regularized incomplete beta ``I_x(a, b)`` for ``a, b > 0``."""
    if a <= 0.0 or b <= 0.0:
        raise ValueError(f"beta parameters must be positive, got a={a}, b={b}")
    if x <= 0.0:
        return 0.0
    if x >= 1.0:
        return 1.0
    log_beta = math.lgamma(a) + math.lgamma(b) - math.lgamma(a + b)
    # Use the continued fraction on the stable side and the complement
    # identity I_x(a,b) = 1 - I_{1-x}(b,a) otherwise.
    if x < (a + 1.0) / (a + b + 2.0):
        log_prefix = a * math.log(x) + b * math.log1p(-x) - log_beta
        return clamp(math.exp(log_prefix) * _betacf(a, b, x) / a, 0.0, 1.0)
    # Complement side: evaluate I_{1-x}(b, a); its log-prefix uses the same
    # a/b ordering against x as the direct branch (B(a,b) == B(b,a)).
    log_prefix = a * math.log(x) + b * math.log1p(-x) - log_beta
    return clamp(1.0 - math.exp(log_prefix) * _betacf(b, a, 1.0 - x) / b, 0.0, 1.0)


def beta_ppf(p: float, a: float, b: float, tol: float = 1e-12, max_iter: int = 100) -> float:
    """Inverse of the regularized incomplete beta (beta quantile) for ``p``.

    Bisection is used deliberately: ``betainc`` is monotone and the bisection
    is bullet-proof even for extreme parameters (e.g. ``a=0.5, b=1e6``).
    """
    if not (0.0 < p < 1.0):
        if p == 0.0:
            return 0.0
        if p == 1.0:
            return 1.0
        raise ValueError(f"beta_ppf requires 0<p<1, got {p}")
    if a <= 0 or b <= 0:
        raise ValueError(f"beta parameters must be positive, got a={a}, b={b}")
    lo, hi = 0.0, 1.0
    for _ in range(max_iter):
        mid = 0.5 * (lo + hi)
        if mid == lo or mid == hi:
            break
        if betainc(a, b, mid) < p:
            lo = mid
        else:
            hi = mid
        if hi - lo <= tol:
            break
    return 0.5 * (lo + hi)


def logsumexp(values: Sequence[float]) -> float:
    """Numerically stable ``log(sum(exp(v)))`` for a non-empty sequence."""
    if not values:
        raise ValueError("logsumexp requires at least one value")
    m = max(values)
    if math.isinf(m):
        if m == math.inf:
            return math.inf
        return -math.inf
    total = 0.0
    for v in values:
        total += math.exp(v - m)
    return m + math.log(total)
