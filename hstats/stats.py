"""Exact streaming statistics: mean, variance, standard deviation.

All accumulations are kept as exact dyadic rationals (see :mod:`hstats._exact`).
The central moments are computed from the pairwise-mergeable sums

    count, sum(x), sum(x * x)

with the exact identity

    M2 = n * Q - S**2   (uses n*Q - S*S == n**2 * variance)

so no rounded intermediate ever enters the computation.  As a consequence:

* ``M2`` is mathematically non-negative; catastrophic cancellation is absent
  because the subtraction happens once, exactly, on integers.
* Adding values or merging accumulators is associative and commutative: the
  final exact value does not depend on split, order or scale.
* Translating the inputs by a shift the values can absorb without rounding
  (for instance integers shifted by an integer, or any value shifted by an
  exactly representable power of two) leaves ``M2`` untouched, because the
  exact sum of the shifted values is the old sum plus ``n * c``.  Multiplying
  every input by ``2**k`` multiplies ``M2`` by ``4**k`` and the standard
  deviation by ``2**k`` bit-for-bit.
"""

from __future__ import annotations

import math

from . import _exact as X
from .quantile import QuantileSketch

__all__ = ["Stats", "mean", "variance", "stddev"]


def _check_finite(value, what="value"):
    if isinstance(value, bool):
        value = int(value)
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("%s must be finite" % what)
        return value
    raise TypeError("%s must be an int or a float" % what)


class Stats:
    """Single-pass exact accumulator for count, mean, variance, sd and quantiles.

    Parameters
    ----------
    quantile_capacity:
        Size of the embedded :class:`~hstats.quantile.QuantileSketch`.  Set to
        ``0`` to skip quantile tracking entirely (saves a little memory).
    """

    __slots__ = ("_n", "_s", "_q", "_min", "_max", "_quantiles")

    def __init__(self, quantile_capacity=4096):
        self._n = 0
        self._s = (0, 0)
        self._q = (0, 0)
        self._min = None
        self._max = None
        self._quantiles = QuantileSketch(quantile_capacity) if quantile_capacity else None

    # -------------------------------------------------------------- ingestion
    def add(self, value):
        """Add one value to the stream."""
        value = _check_finite(value)
        m, e = X.decompose(value)
        self._n += 1
        self._s = X.add(self._s[0], self._s[1], m, e)
        self._q = X.add(self._q[0], self._q[1], m * m, e + e)
        if self._min is None:
            self._min = self._max = value
        else:
            if value < self._min:
                self._min = value
            if value > self._max:
                self._max = value
        if self._quantiles is not None:
            self._quantiles._add_decomposed(value, 1, 0)

    update = add

    def add_many(self, values):
        for value in values:
            self.add(value)

    def extend(self, values):
        self.add_many(values)

    # ---------------------------------------------------------------- merging
    def merge(self, other):
        """Merge another accumulator (in place) and return ``self``."""
        if not isinstance(other, Stats):
            raise TypeError("can only merge another Stats")
        if other is self:
            raise ValueError("cannot merge an accumulator with itself")
        self._n += other._n
        self._s = X.add(self._s[0], self._s[1], other._s[0], other._s[1])
        self._q = X.add(self._q[0], self._q[1], other._q[0], other._q[1])
        if other._min is not None:
            if self._min is None or other._min < self._min:
                self._min = other._min
            if self._max is None or other._max > self._max:
                self._max = other._max
        if self._quantiles is not None and other._quantiles is not None:
            self._quantiles.merge(other._quantiles)
        elif other._quantiles is not None:
            self._quantiles = other._quantiles.copy()
        return self

    def merged(self, other):
        result = self.copy()
        result.merge(other)
        return result

    def copy(self):
        clone = Stats(0)
        clone._n = self._n
        clone._s = self._s
        clone._q = self._q
        clone._min = self._min
        clone._max = self._max
        if self._quantiles is not None:
            clone._quantiles = self._quantiles.copy()
        return clone

    def __add__(self, other):
        return self.merged(other)

    # ---------------------------------------------------------------- results
    @property
    def count(self):
        return self._n

    @property
    def minimum(self):
        return self._min

    @property
    def maximum(self):
        return self._max

    @property
    def is_empty(self):
        return self._n == 0

    def mean(self):
        """Exact mean, rounded once to the nearest float."""
        if self._n == 0:
            raise ValueError("mean of an empty accumulator")
        return X.dyadic_ratio_float(self._s[0], self._s[1], self._n, 0)

    def total(self):
        """Exact sum of the values as a float."""
        return X.to_float(self._s)

    def mean_exact(self):
        """Exact mean as a :class:`fractions.Fraction`."""
        if self._n == 0:
            raise ValueError("mean of an empty accumulator")
        return X.to_fraction(self._s) / self._n

    def variance(self):
        """Exact population variance (divide by ``n**2``), rounded once."""
        n = self._n
        if n == 0:
            raise ValueError("variance of an empty accumulator")
        m2, e2 = self._m2()
        return X.dyadic_ratio_float(m2, e2, n * n, 0) if m2 else 0.0

    def sample_variance(self):
        """Exact sample variance (divide by ``n * (n - 1)``), rounded once."""
        n = self._n
        if n < 2:
            raise ValueError("sample variance needs at least two values")
        m2, e2 = self._m2()
        return X.dyadic_ratio_float(m2, e2, n * (n - 1), 0) if m2 else 0.0

    def stddev(self):
        """Population standard deviation, correctly rounded.

        Evaluated as the exact square root of ``M2 / n**2`` so that inputs
        scaled far below the range of a double still yield an exact ``sd``.
        """
        n = self._n
        if n == 0:
            raise ValueError("stddev of an empty accumulator")
        m2, e2 = self._m2()
        if m2 == 0:
            return 0.0
        return X.sqrt_dyadic_ratio(m2, e2, n * n)

    def sample_stddev(self):
        n = self._n
        if n < 2:
            raise ValueError("sample stddev needs at least two values")
        m2, e2 = self._m2()
        if m2 == 0:
            return 0.0
        return X.sqrt_dyadic_ratio(m2, e2, n * (n - 1))

    def _m2(self):
        """Exact ``n * Q - S * S`` as a dyadic pair (always >= 0)."""
        n = self._n
        q_m, q_e = X.scale_int(self._q, n)
        s_m, s_e = X.mul(self._s, self._s)
        return X.sub((q_m, q_e), (s_m, s_e))

    def variance_exact(self):
        """Exact population variance as a :class:`fractions.Fraction`."""
        if self._n == 0:
            raise ValueError("variance of an empty accumulator")
        return X.to_fraction(self._m2()) / (self._n * self._n)

    def sum_squared_deviations(self):
        """Exact ``sum((x - mean)**2)`` as a float (equals ``n * variance``)."""
        m2, e2 = self._m2()
        return X.dyadic_ratio_float(m2, e2, self._n, 0) if m2 else 0.0

    # ------------------------------------------------------------- quantiles
    def quantile(self, probability):
        if self._quantiles is None:
            raise ValueError("quantile tracking was disabled")
        return self._quantiles.quantile(probability)

    def median(self):
        if self._quantiles is None:
            raise ValueError("quantile tracking was disabled")
        return self._quantiles.median()

    def quantiles(self, probabilities):
        if self._quantiles is None:
            raise ValueError("quantile tracking was disabled")
        return self._quantiles.quantiles(probabilities)

    def cdf(self, value):
        if self._quantiles is None:
            raise ValueError("quantile tracking was disabled")
        return self._quantiles.cdf(value)

    @property
    def quantile_sketch(self):
        return self._quantiles

    def rank_error(self):
        if self._quantiles is None:
            return 0.0
        return self._quantiles.rank_error()

    # ---------------------------------------------------------------- summary
    def as_dict(self):
        """All headline statistics as a plain dictionary."""
        if self._n == 0:
            return {
                "count": 0,
                "mean": None,
                "variance": None,
                "stddev": None,
                "min": None,
                "max": None,
                "median": None,
            }
        return {
            "count": self._n,
            "mean": self.mean(),
            "variance": self.variance(),
            "stddev": self.stddev(),
            "min": self._min,
            "max": self._max,
            "median": self.median() if self._quantiles is not None else None,
        }

    def __repr__(self):  # pragma: no cover - debugging helper
        return "Stats(count=%d)" % self._n


# ------------------------------------------------------------------ one-shot


def mean(values):
    """Mean of an iterable, computed exactly."""
    stats = Stats(quantile_capacity=0)
    for value in values:
        stats.add(value)
    return stats.mean()


def variance(values, sample=False):
    """Population (or sample) variance of an iterable, computed exactly."""
    stats = Stats(quantile_capacity=0)
    for value in values:
        stats.add(value)
    return stats.sample_variance() if sample else stats.variance()


def stddev(values, sample=False):
    """Standard deviation of an iterable, computed exactly."""
    stats = Stats(quantile_capacity=0)
    for value in values:
        stats.add(value)
    return stats.sample_stddev() if sample else stats.stddev()
