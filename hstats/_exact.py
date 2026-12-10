"""Exact binary (dyadic) rational arithmetic used by the accumulators.

Every finite ``float`` is exactly ``m * 2**e`` with an integer ``m``.  Sums of
such values are therefore also exactly representable as ``m * 2**e`` and can be
kept with plain integers.  No intermediate value is ever rounded, so operations
on the accumulators are exact and independent of the order in which partial
results are combined.

The only rounding in the whole library happens when an exact result is finally
converted to a ``float`` (correctly rounded, round-half-to-even), and that is
done by CPython's integer true division.
"""

from __future__ import annotations

import math
from fractions import Fraction

__all__ = [
    "decompose",
    "normalize",
    "add",
    "neg",
    "sub",
    "mul",
    "scale_int",
    "cmp",
    "to_float",
    "ratio_float",
    "dyadic_ratio_float",
    "to_fraction",
    "sqrt_dyadic_ratio",
    "ExactSum",
]


def decompose(value):
    """Return ``(m, e)`` with ``value == m * 2**e`` exactly.

    ``value`` must be a finite ``int`` or ``float`` (zero allowed).
    """
    if isinstance(value, int):
        if value == 0:
            return 0, 0
        # Strip trailing zero bits so mantissas stay as small as possible.
        low = value & -value
        shift = low.bit_length() - 1
        if shift:
            return value >> shift, shift
        return value, 0
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("value must be finite")
        if value == 0.0:
            return 0, 0
        numerator, denominator = value.as_integer_ratio()
        # as_integer_ratio() always returns a power-of-two denominator.
        return numerator, -(denominator.bit_length() - 1)
    raise TypeError("value must be an int or a float")


def add(m1, e1, m2, e2):
    """Exact ``(m1*2**e1) + (m2*2**e2)`` as ``(m, e)``."""
    if m1 == 0:
        return m2, e2
    if m2 == 0:
        return m1, e1
    if e1 < e2:
        return m1 + (m2 << (e2 - e1)), e1
    if e1 > e2:
        return (m1 << (e1 - e2)) + m2, e2
    return m1 + m2, e1


def neg(pair):
    return -pair[0], pair[1]


def normalize(pair):
    """Strip common trailing zero bits from a dyadic ``(m, e)``."""
    m, e = pair
    if m == 0:
        return 0, 0
    low = m & -m
    shift = low.bit_length() - 1
    if shift == 0:
        return m, e
    return m >> shift, e + shift


def sub(p1, p2):
    return add(p1[0], p1[1], -p2[0], p2[1])


def mul(p1, p2):
    if p1[0] == 0 or p2[0] == 0:
        return 0, 0
    return p1[0] * p2[0], p1[1] + p2[1]


def scale_int(pair, factor):
    if factor == 0 or pair[0] == 0:
        return 0, 0
    return pair[0] * factor, pair[1]


def cmp(p1, p2):
    """Three-way comparison of two dyadics, exact and shift-bounded."""
    m1, e1 = p1
    m2, e2 = p2
    if m1 == 0:
        return 0 if m2 == 0 else (-1 if m2 > 0 else 1)
    if m2 == 0:
        return 1 if m1 > 0 else -1
    if e1 < e2:
        diff = p1[0] - (m2 << (e2 - e1))
    elif e2 < e1:
        diff = (m1 << (e1 - e2)) - m2
    else:
        diff = m1 - m2
    return 0 if diff == 0 else (1 if diff > 0 else -1)


def to_fraction(pair):
    """Return the exact value of ``(m, e)`` as a ``fractions.Fraction``."""
    m, e = pair
    if e >= 0:
        return Fraction(m << e, 1)
    return Fraction(m, 1 << (-e))


def _sign_inf(m):
    return math.inf if m > 0 else -math.inf


def _sign_zero(m):
    return 0.0 if m > 0 else -0.0


def to_float(pair):
    """Correctly rounded ``float(m * 2**e)``; overflows to an infinity."""
    m, e = pair
    if m == 0:
        return 0.0
    mag = abs(m).bit_length() + e
    if mag > 1100:
        return _sign_inf(m)
    if mag < -1200:
        return _sign_zero(m)
    if e >= 0:
        return ratio_float(m << e, 1)
    return ratio_float(m, 1 << (-e))


def ratio_float(numerator, denominator):
    """Correctly rounded ``numerator / denominator`` for arbitrary ints."""
    if denominator == 0:
        raise ZeroDivisionError("division by zero")
    if numerator == 0:
        return 0.0
    if denominator < 0:
        numerator = -numerator
        denominator = -denominator
    # Guard against needless huge shifts for values outside the float range.
    mag = abs(numerator).bit_length() - denominator.bit_length()
    if mag > 1100:
        return _sign_inf(numerator)
    if mag < -1200:
        return _sign_zero(numerator)
    try:
        return numerator / denominator
    except OverflowError:  # pragma: no cover - guarded above
        return _sign_inf(numerator)


def sqrt_dyadic_ratio(m, e, denominator):
    """Correctly rounded ``sqrt(m * 2**e / denominator)`` for a non-negative dyadic.

    The square root of a value whose *variance* may underflow to zero can
    still be perfectly representable, so the square root is evaluated directly
    on the exact rational rather than via a rounded variance.
    """
    if denominator == 0:
        raise ZeroDivisionError("division by zero")
    if denominator < 0:
        raise ValueError("negative denominator")
    if m < 0:
        raise ValueError("square root of a negative value")
    if m == 0:
        return 0.0
    # log2 magnitude of the exact value, then halve it to keep the intermediate
    # in the normal float range.
    log2_value = m.bit_length() - denominator.bit_length() + e
    t = log2_value // 2
    try:
        inner = dyadic_ratio_float(m, e - 2 * t, denominator, 0)
        if math.isinf(inner):
            return math.inf
        if inner == 0.0:
            return 0.0
        return math.ldexp(math.sqrt(inner), t)
    except OverflowError:  # pragma: no cover - guarded by the magnitude check
        return math.inf


def dyadic_ratio_float(m1, e1, m2, e2):
    """Correctly rounded ``(m1*2**e1) / (m2*2**e2)``."""
    if m2 == 0:
        raise ZeroDivisionError("division by zero")
    if m1 == 0:
        return 0.0
    shift = e1 - e2
    if shift >= 0:
        return ratio_float(m1 << shift, m2)
    return ratio_float(m1, m2 << (-shift))


class ExactSum:
    """A mutable exact dyadic accumulator.

    The class is convenient inside long-lived sketches; the scalar statistics
    use plain integer pairs directly for speed.
    """

    __slots__ = ("m", "e")

    def __init__(self, m=0, e=0):
        self.m = m
        self.e = e

    def add(self, m, e):
        self.m, self.e = add(self.m, self.e, m, e)
        # Keep mantissas bounded during long streams.
        if self.m:
            self.m, self.e = normalize((self.m, self.e))

    def add_pair(self, pair):
        self.add(pair[0], pair[1])

    def add_value(self, value):
        self.add(*decompose(value))

    def copy(self):
        return ExactSum(self.m, self.e)

    def pair(self):
        return self.m, self.e

    def is_zero(self):
        return self.m == 0

    def to_float(self):
        return to_float((self.m, self.e))

    def __repr__(self):  # pragma: no cover - debugging helper
        return "ExactSum(%r, %r)" % (self.m, self.e)
