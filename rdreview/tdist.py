"""Student-t distribution helpers (stdlib only).

The inversion uses the regularized incomplete beta function with a
continued-fraction expansion, followed by bisection.  Results are cached by
degrees of freedom because the estimator only needs the 97.5% quantile for a
handful of integer degrees of freedom.
"""

from __future__ import annotations

import math

_FPMIN = 1e-300
_EPS = 3e-15


def _betacf(a: float, b: float, x: float) -> float:
    """Convergent continued fraction for the incomplete beta function."""
    maxit = 400
    qab = a + b
    qap = a + 1.0
    qam = a - 1.0
    c = 1.0
    d = 1.0 - qab * x / qap
    if abs(d) < _FPMIN:
        d = _FPMIN
    d = 1.0 / d
    h = d
    for m in range(1, maxit + 1):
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
        if abs(delta - 1.0) < _EPS:
            break
    return h


def _betainc(a: float, b: float, x: float) -> float:
    """Regularized incomplete beta function I_x(a, b)."""
    if x <= 0.0:
        return 0.0
    if x >= 1.0:
        return 1.0
    log_bt = (
        math.lgamma(a + b)
        - math.lgamma(a)
        - math.lgamma(b)
        + a * math.log(x)
        + b * math.log1p(-x)
    )
    bt = math.exp(log_bt)
    if x < (a + 1.0) / (a + b + 2.0):
        return bt * _betacf(a, b, x) / a
    return 1.0 - bt * _betacf(b, a, 1.0 - x) / b


def t_cdf(t: float, df: float) -> float:
    """CDF of Student's t distribution."""
    if df <= 0:
        raise ValueError("degrees of freedom must be positive")
    x = df / (df + t * t)
    tail = 0.5 * _betainc(df / 2.0, 0.5, x)
    return 1.0 - tail if t > 0 else tail


def t_pdf(t: float, df: float) -> float:
    """Density of Student's t distribution."""
    return math.exp(
        math.lgamma((df + 1.0) / 2.0)
        - math.lgamma(df / 2.0)
        - 0.5 * math.log(df * math.pi)
        - (df + 1.0) / 2.0 * math.log1p(t * t / df)
    )


def _normal_ppf(p: float) -> float:
    """Inverse standard normal (Acklam's rational approximation)."""
    if p <= 0.0 or p >= 1.0:
        raise ValueError("p must be in (0, 1)")
    a = (
        -3.969683028665376e01,
        2.209460984245205e02,
        -2.759285104469687e02,
        1.383577518672690e02,
        -3.066479806614716e01,
        2.506628277459239e00,
    )
    b = (
        -5.447609879822406e01,
        1.615858368580409e02,
        -1.556989798598866e02,
        6.680131188771972e01,
        -1.328068155288572e01,
    )
    c = (
        -7.784894002430293e-03,
        -3.223964580411365e-01,
        -2.400758277161838e00,
        -2.549732539343734e00,
        4.374664141464968e00,
        2.938163982698783e00,
    )
    d = (
        7.784695709041462e-03,
        3.224671290700398e-01,
        2.445134137142996e00,
        3.754408661907416e00,
    )
    plow = 0.02425
    if p < plow:
        q = math.sqrt(-2.0 * math.log(p))
        return (
            (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5])
            / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0)
        )
    if p > 1.0 - plow:
        q = math.sqrt(-2.0 * math.log(1.0 - p))
        return -(
            (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5])
            / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1.0)
        )
    q = p - 0.5
    r = q * q
    return (
        (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q
        / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1.0)
    )


_QUANTILE_CACHE: dict[tuple[float, float], float] = {}


def t_ppf(p: float, df: float) -> float:
    """Quantile of Student's t distribution.

    Newton iteration from the normal approximation converges in a handful of
    steps and is far cheaper than bisection, which matters when per-batch
    Welch degrees of freedom are all distinct.
    """
    if not 0.0 < p < 1.0:
        raise ValueError("p must be in (0, 1)")
    if df <= 0:
        raise ValueError("degrees of freedom must be positive")
    key = (p, round(float(df), 9))
    cached = _QUANTILE_CACHE.get(key)
    if cached is not None:
        return cached
    if p == 0.5:
        return 0.0
    target = p if p > 0.5 else 1.0 - p
    sign = 1.0 if p > 0.5 else -1.0
    x = _normal_ppf(target)
    # heavy tails need a better start when df is tiny
    if df < 3:
        x = max(x, 0.5 * math.sqrt(df) * (target - 0.5) + x)
    for _ in range(120):
        cdf = t_cdf(x, df)
        pdf = t_pdf(x, df)
        if pdf <= 0.0:
            break
        step = (cdf - target) / pdf
        new_x = x - step
        if new_x <= 0.0:
            new_x = x / 2.0
        x = new_x
        if abs(step) < 1e-12 * max(1.0, abs(x)):
            break
    value = sign * x
    _QUANTILE_CACHE[key] = value
    return value


def t_critical(alpha: float, df: float) -> float:
    """Two-sided critical value: P(|T_df| <= c) = 1 - alpha."""
    return t_ppf(1.0 - alpha / 2.0, df)
