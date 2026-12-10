"""Exact streaming weighted statistics.

Weights are kept as exact dyadic rationals, exactly like the values.  A
weight of ``5e-324`` (the smallest positive double) and a weight of ``1e308``
can therefore coexist in the same accumulator: neither is ever rounded,
normalised away or flushed to zero, and the weighted moments are computed
from

    W  = sum(w)
    S1 = sum(w * x)
    S2 = sum(w * x * x)
    M2 = W * S2 - S1**2          (= W**2 * weighted_variance)

The final ``M2`` is a single exact subtraction of two integers, so it is
mathematically non-negative and never suffers the cancellation that makes
naive weighted algorithms go negative or produce garbage for long-tailed
weights.
"""

from __future__ import annotations

import math

from . import _exact as X
from .quantile import QuantileSketch

__all__ = ["WeightedStats"]


def _check_number(value, what, positive=False):
    if isinstance(value, bool):
        value = int(value)
    if isinstance(value, int):
        if positive and value <= 0:
            raise ValueError("%s must be positive" % what)
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("%s must be finite" % what)
        if positive and value <= 0.0:
            raise ValueError("%s must be positive" % what)
        return value
    raise TypeError("%s must be an int or a float" % what)


class WeightedStats:
    """Single-pass exact weighted accumulator.

    Parameters
    ----------
    quantile_capacity:
        Size of the embedded weighted quantile sketch, or ``0`` to disable it.
    """

    __slots__ = ("_n", "_w", "_s1", "_s2", "_min", "_max", "_quantiles")

    def __init__(self, quantile_capacity=4096):
        self._n = 0
        self._w = (0, 0)
        self._s1 = (0, 0)
        self._s2 = (0, 0)
        self._min = None
        self._max = None
        self._quantiles = QuantileSketch(quantile_capacity) if quantile_capacity else None

    # -------------------------------------------------------------- ingestion
    def add(self, value, weight=1):
        """Add ``value`` with a positive ``weight``."""
        value = _check_number(value, "value")
        wm, we = X.decompose(_check_number(weight, "weight", positive=True))
        xm, xe = X.decompose(value)
        wm, we = X.normalize((wm, we))
        self._n += 1
        self._w = X.add(self._w[0], self._w[1], wm, we)
        self._s1 = X.add(self._s1[0], self._s1[1], wm * xm, we + xe)
        self._s2 = X.add(self._s2[0], self._s2[1], wm * xm * xm, we + 2 * xe)
        if self._min is None:
            self._min = self._max = value
        else:
            if value < self._min:
                self._min = value
            if value > self._max:
                self._max = value
        if self._quantiles is not None:
            self._quantiles._add_decomposed(value, wm, we)

    update = add

    def add_many(self, values, weight=1):
        for value in values:
            self.add(value, weight)

    # ---------------------------------------------------------------- merging
    def merge(self, other):
        if not isinstance(other, WeightedStats):
            raise TypeError("can only merge another WeightedStats")
        if other is self:
            raise ValueError("cannot merge an accumulator with itself")
        self._n += other._n
        self._w = X.add(self._w[0], self._w[1], other._w[0], other._w[1])
        self._s1 = X.add(self._s1[0], self._s1[1], other._s1[0], other._s1[1])
        self._s2 = X.add(self._s2[0], self._s2[1], other._s2[0], other._s2[1])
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
        clone = WeightedStats(0)
        clone._n = self._n
        clone._w = self._w
        clone._s1 = self._s1
        clone._s2 = self._s2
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
    def total_weight(self):
        return X.to_float(self._w)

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
        """Exact weighted mean, rounded once to the nearest float."""
        if self._n == 0:
            raise ValueError("mean of an empty accumulator")
        return X.dyadic_ratio_float(self._s1[0], self._s1[1], self._w[0], self._w[1])

    def mean_exact(self):
        if self._n == 0:
            raise ValueError("mean of an empty accumulator")
        return X.to_fraction(self._s1) / X.to_fraction(self._w)

    def _m2(self):
        """Exact ``W * S2 - S1 * S1`` (always >= 0)."""
        left = X.mul(self._w, self._s2)
        right = X.mul(self._s1, self._s1)
        return X.sub(left, right)

    def variance(self):
        """Exact weighted population variance ``S2/W - (S1/W)**2``."""
        if self._n == 0:
            raise ValueError("variance of an empty accumulator")
        return _weighted_variance(self._m2(), self._w)

    def variance_exact(self):
        if self._n == 0:
            raise ValueError("variance of an empty accumulator")
        w = X.to_fraction(self._w)
        return X.to_fraction(self._m2()) / (w * w)

    def stddev(self):
        """Weighted standard deviation, correctly rounded."""
        if self._n == 0:
            raise ValueError("stddev of an empty accumulator")
        m2, e2 = self._m2()
        if m2 == 0:
            return 0.0
        wm, we = self._w
        # variance is M2 / W**2, so its square root needs denominator W**2
        # with the exponent folded into the numerator side.
        return X.sqrt_dyadic_ratio(m2, e2 - 2 * we, wm * wm)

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

    def rank_error(self):
        if self._quantiles is None:
            return 0.0
        return self._quantiles.rank_error()

    def as_dict(self):
        if self._n == 0:
            return {
                "count": 0,
                "mean": None,
                "variance": None,
                "stddev": None,
                "total_weight": 0.0,
                "min": None,
                "max": None,
                "median": None,
            }
        return {
            "count": self._n,
            "mean": self.mean(),
            "variance": self.variance(),
            "stddev": self.stddev(),
            "total_weight": self.total_weight,
            "min": self._min,
            "max": self._max,
            "median": self.median() if self._quantiles is not None else None,
        }

    def __repr__(self):  # pragma: no cover - debugging helper
        return "WeightedStats(count=%d)" % self._n


def _weighted_variance(m2_pair, w_pair):
    """``M2 / W**2`` correctly rounded.

    ``M2 = W*S2 - S1*S1`` and ``W*S2 - S1*S1`` equals ``W**2`` times the
    weighted variance, so the variance is exactly ``M2 / W**2``.
    """
    m2, e2 = m2_pair
    if m2 == 0:
        return 0.0
    wm, we = w_pair
    return X.dyadic_ratio_float(m2, e2, wm * wm, 2 * we)
