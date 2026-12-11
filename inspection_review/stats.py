"""Numerically stable streaming statistics used by the review tool.

Everything here is stdlib-only.  The core primitive is a Welford/Chan
(moment) accumulator: it summarises a group of readings with ``n``,
``mean`` and ``M2`` (sum of squared deviations from the mean), and two
moment accumulators can be merged in O(1).  Merging is what makes the
result independent of how a stream was split into batches; averaging
batch *means* is deliberately not used for the primary estimate.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from functools import lru_cache
from statistics import NormalDist
from typing import Optional, Tuple


def clamp_zero(x: float) -> float:
    """Clamp tiny negative round-off in a sum of squares."""
    if x < 0.0:
        if x > -1e-12:
            return 0.0
        return x
    return x


@dataclass
class Moment:
    """Welford accumulator for one numeric stream."""

    n: int = 0
    mean: float = 0.0
    m2: float = 0.0

    def copy(self) -> "Moment":
        return Moment(self.n, self.mean, self.m2)

    def add(self, x: float) -> "Moment":
        self.n += 1
        delta = x - self.mean
        self.mean += delta / self.n
        self.m2 += delta * (x - self.mean)
        return self

    def add_bulk(self, n: int, mean: float, m2: float) -> "Moment":
        """Merge a pre-summarised contribution."""
        if n <= 0:
            return self
        if self.n == 0:
            self.n, self.mean, self.m2 = n, mean, m2
            return self
        total = self.n + n
        delta = mean - self.mean
        self.m2 += m2 + delta * delta * self.n * n / total
        self.mean += delta * n / total
        self.n = total
        return self

    def merge(self, other: "Moment") -> "Moment":
        if other.n:
            self.add_bulk(other.n, other.mean, other.m2)
        return self

    @property
    def variance(self) -> Optional[float]:
        """Unbiased sample variance, or ``None`` when there are < 2 values."""
        if self.n < 2:
            return None
        return max(0.0, self.m2 / (self.n - 1))

    @property
    def sd(self) -> Optional[float]:
        var = self.variance
        return None if var is None else math.sqrt(var)


class Series:
    """A stream of values with per-contribution variance availability.

    ``moment`` always holds the exact mean over *all* contributions.
    ``known`` holds a second accumulator over only those contributions
    whose variance is known (raw readings and fully-specified batch
    summaries).  If ``n_unknown`` is non-zero the overall variance is
    genuinely not determinable, and the report says so instead of
    inventing one.
    """

    __slots__ = ("moment", "known", "n_unknown", "min", "max")

    def __init__(self) -> None:
        self.moment = Moment()
        self.known = Moment()
        self.n_unknown = 0
        self.min: Optional[float] = None
        self.max: Optional[float] = None

    # -- ingestion ---------------------------------------------------
    def add(self, value: float, variance_known: bool = True) -> None:
        self.moment.add(value)
        if variance_known:
            self.known.add(value)
        else:
            self.n_unknown += 1
        self._range(value)

    def add_summary(
        self,
        n: int,
        mean: float,
        m2: Optional[float],
        minimum: Optional[float] = None,
        maximum: Optional[float] = None,
    ) -> None:
        if n <= 0:
            return
        if m2 is None:
            self.moment.add_bulk(n, mean, 0.0)
            self.n_unknown += n
        else:
            self.moment.add_bulk(n, mean, m2)
            self.known.add_bulk(n, mean, m2)
        if minimum is not None:
            self._range(minimum)
        if maximum is not None:
            self._range(maximum)
        if m2 is not None and m2 == 0.0 and (minimum is None or maximum is None):
            # zero spread at n >= 2 means every value equals the mean, so
            # the observed range is a single point (this is how a constant
            # group imported as summaries still gets flagged as constant)
            self._range(mean)

    def _range(self, value: float) -> None:
        if self.min is None or value < self.min:
            self.min = value
        if self.max is None or value > self.max:
            self.max = value

    def merge(self, other: "Series") -> "Series":
        self.moment.merge(other.moment)
        self.known.merge(other.known)
        self.n_unknown += other.n_unknown
        if other.min is not None:
            self._range(other.min)
        if other.max is not None:
            self._range(other.max)
        return self

    # -- derived values ---------------------------------------------v
    @property
    def n(self) -> int:
        return self.moment.n

    @property
    def mean(self) -> float:
        return self.moment.mean

    @property
    def variance_complete(self) -> bool:
        return self.n_unknown == 0

    @property
    def variance(self) -> Optional[float]:
        if not self.variance_complete:
            return None
        return self.known.variance

    @property
    def variance_available(self) -> bool:
        return self.known.n >= 2

    @property
    def partial_variance(self) -> Optional[float]:
        return self.known.variance

    @property
    def observed_range(self) -> Optional[Tuple[float, float]]:
        if self.min is None or self.max is None:
            return None
        return (self.min, self.max)

    @property
    def constant(self) -> bool:
        return self.min is not None and self.min == self.max


# ---------------------------------------------------------------------
# Student-t quantiles (stdlib-only implementation)
# ---------------------------------------------------------------------
def _betacf(a: float, b: float, x: float) -> float:
    """Continued fraction for the incomplete beta function (Lentz)."""
    max_iter = 300
    eps = 3.0e-14
    fpmin = 1.0e-300
    qab = a + b
    qap = a + 1.0
    qam = a - 1.0
    c = 1.0
    d = 1.0 - qab * x / qap
    if abs(d) < fpmin:
        d = fpmin
    d = 1.0 / d
    h = d
    for m in range(1, max_iter + 1):
        m2 = 2 * m
        aa = m * (b - m) * x / ((qam + m2) * (a + m2))
        d = 1.0 + aa * d
        if abs(d) < fpmin:
            d = fpmin
        c = 1.0 + aa / c
        if abs(c) < fpmin:
            c = fpmin
        d = 1.0 / d
        h *= d * c
        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
        d = 1.0 + aa * d
        if abs(d) < fpmin:
            d = fpmin
        c = 1.0 + aa / c
        if abs(c) < fpmin:
            c = fpmin
        d = 1.0 / d
        delta = d * c
        h *= delta
        if abs(delta - 1.0) < eps:
            break
    return h


def _betainc(a: float, b: float, x: float) -> float:
    """Regularised incomplete beta I_x(a, b)."""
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
    if df <= 0:
        raise ValueError("degrees of freedom must be positive")
    if math.isinf(t):
        return 1.0 if t > 0 else 0.0
    x = df / (df + t * t)
    tail = 0.5 * _betainc(df / 2.0, 0.5, x)
    return 1.0 - tail if t >= 0 else tail


@lru_cache(maxsize=512)
def t_quantile(p: float, df: float) -> float:
    """Inverse Student-t CDF by bisection (accuracy far beyond reporting)."""
    if not 0.0 < p < 1.0:
        raise ValueError("p must be in (0, 1)")
    if p == 0.5:
        return 0.0
    if p < 0.5:
        return -t_quantile(1.0 - p, df)
    lo, hi = 0.0, 1.0
    while t_cdf(hi, df) < p:
        hi *= 2.0
        if hi > 1e12:  # pragma: no cover - only for absurd confidence levels
            return hi
    for _ in range(200):
        mid = (lo + hi) / 2.0
        if t_cdf(mid, df) < p:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2.0


def normal_quantile(p: float) -> float:
    return NormalDist().inv_cdf(p)


def t_interval(
    mean: float,
    m2: float,
    n: int,
    confidence: float,
) -> Tuple[float, float]:
    """Two-sided confidence interval for a mean from (mean, M2, n)."""
    if n < 2:
        raise ValueError("a t interval needs n >= 2")
    variance = max(0.0, m2 / (n - 1))
    if variance == 0.0:
        return (mean, mean)
    se = math.sqrt(variance / n)
    crit = t_quantile(1.0 - (1.0 - confidence) / 2.0, float(n - 1))
    half = crit * se
    return (mean - half, mean + half)


def wilson_interval(
    successes: int, n: int, confidence: float = 0.95
) -> Optional[Tuple[float, float]]:
    """Wilson score interval for a binomial proportion."""
    if n <= 0:
        return None
    z = normal_quantile(1.0 - (1.0 - confidence) / 2.0)
    p = successes / n
    denom = 1.0 + z * z / n
    centre = (p + z * z / (2.0 * n)) / denom
    half = z * math.sqrt((p * (1.0 - p) + z * z / (4.0 * n)) / n) / denom
    return (max(0.0, centre - half), min(1.0, centre + half))


def round_significant(value: Optional[float], sig: int = 10) -> Optional[float]:
    """Round a float to ``sig`` significant digits for stable reporting.

    Reports are compared across split/merge schemes; fixing the output
    precision makes conclusions byte-for-byte reproducible even though
    floating-point summation order can differ in the last bits.
    """
    if value is None:
        return None
    if not math.isfinite(value):
        return value
    if value == 0.0:
        return 0.0
    digits = sig - int(math.floor(math.log10(abs(value)))) - 1
    return float(round(value, digits))
