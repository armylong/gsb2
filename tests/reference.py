"""Cross-check helpers that are deliberately independent of the library.

The library under test keeps its own dyadic accumulators; these helpers
recompute everything with :class:`fractions.Fraction` arithmetic written
straight from the textbook definitions, so a mistake in the library cannot
silently validate itself.
"""

from fractions import Fraction


def exact_mean(values):
    values = [Fraction(value) for value in values]
    if not values:
        raise ValueError("empty")
    return sum(values) / len(values)


def exact_population_variance(values):
    values = [Fraction(value) for value in values]
    if not values:
        raise ValueError("empty")
    n = len(values)
    mean = sum(values) / n
    return sum((value - mean) ** 2 for value in values) / n


def exact_sample_variance(values):
    values = [Fraction(value) for value in values]
    n = len(values)
    if n < 2:
        raise ValueError("need at least two values")
    mean = sum(values) / n
    return sum((value - mean) ** 2 for value in values) / (n - 1)


def exact_weighted_mean(values, weights):
    pairs = [(Fraction(v), Fraction(w)) for v, w in zip(values, weights)]
    total = sum(w for _v, w in pairs)
    return sum(v * w for v, w in pairs) / total


def exact_weighted_variance(values, weights):
    pairs = [(Fraction(v), Fraction(w)) for v, w in zip(values, weights)]
    total = sum(w for _v, w in pairs)
    mean = sum(v * w for v, w in pairs) / total
    return sum(w * (v - mean) ** 2 for v, w in pairs) / total


def relative_float_error(actual, expected_fraction):
    """Relative difference between a float and an exact Fraction result."""
    if expected_fraction == 0:
        return abs(actual)
    return abs(Fraction(actual) - expected_fraction) / abs(expected_fraction)


def weighted_nearest_rank(values, weights, probability):
    """Independent nearest-rank weighted quantile (exact then rounded)."""
    pairs = sorted((Fraction(v), Fraction(w)) for v, w in zip(values, weights))
    total = sum(w for _v, w in pairs)
    target = Fraction(probability) * total
    cumulative = Fraction(0)
    for value, weight in pairs:
        cumulative += weight
        if cumulative >= target:
            return float(value)
    return float(pairs[-1][0])
