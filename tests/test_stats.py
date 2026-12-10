"""Moment statistics: correctness, cancellation, invariance, merging."""

import math
import os
import random
import sys
import unittest
from fractions import Fraction

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from hstats import Stats, mean, stddev, variance  # noqa: E402
from hstats import _exact as X  # noqa: E402
import reference  # noqa: E402


def build(values, capacity=0):
    stats = Stats(quantile_capacity=capacity)
    for value in values:
        stats.add(value)
    return stats


class DyadicExactTests(unittest.TestCase):
    def test_decompose_roundtrip(self):
        for value in [0.0, 1.0, 0.5, -0.5, 5e-324, 1.7976931348623157e308, 2**-1074, 12345, -10**30]:
            m, e = X.decompose(value)
            self.assertEqual(X.to_fraction((m, e)), Fraction(value))

    def test_add_is_exact(self):
        rng = random.Random(1)
        values = [rng.uniform(-1e6, 1e6) for _ in range(200)]
        total = X.ExactSum()
        for value in values:
            total.add_value(value)
        self.assertEqual(X.to_fraction(total.pair()), sum(Fraction(v) for v in values))

    def test_ratio_float_matches_fraction(self):
        rng = random.Random(2)
        for _ in range(100):
            a = rng.randint(-10**30, 10**30)
            b = rng.randint(1, 10**30)
            self.assertEqual(X.ratio_float(a, b), float(Fraction(a, b)))
        # Values spanning hundreds of decimal orders of magnitude.
        self.assertEqual(X.ratio_float(10**400 + 7, 3 * 10**390 + 11),
                         3333333333.3333335)

    def test_sqrt_matches_fraction_sqrt(self):
        rng = random.Random(3)
        for _ in range(50):
            m = rng.randint(0, 10**40)
            e = rng.randint(-600, 600)
            d = rng.randint(1, 10**20)
            exact = Fraction(m, d)
            if e >= 0:
                exact *= 2**e
            else:
                exact /= 2**(-e)
            expected = math.sqrt(float(exact)) if exact else 0.0
            actual = X.sqrt_dyadic_ratio(m, e, d)
            if expected:
                self.assertAlmostEqual(actual / expected, 1.0, places=15)


class MeanVarianceTests(unittest.TestCase):
    def test_against_fraction_oracle(self):
        rng = random.Random(10)
        values = [rng.uniform(-1000, 1000) for _ in range(1000)]
        stats = build(values)
        self.assertLess(reference.relative_float_error(stats.mean(), reference.exact_mean(values)), 1e-15)
        self.assertLess(reference.relative_float_error(
            stats.variance(), reference.exact_population_variance(values)), 1e-15)
        self.assertLess(reference.relative_float_error(
            Fraction(stats.sample_variance()), reference.exact_sample_variance(values)), 1e-15)
        self.assertLess(reference.relative_float_error(
            Fraction(stats.sum_squared_deviations()),
            reference.exact_population_variance(values) * len(values)), 1e-15)

    def test_huge_offset_no_cancellation(self):
        rng = random.Random(11)
        base = 1e15
        values = [base + rng.random() * 10.0 for _ in range(5000)]
        stats = build(values)
        truth = reference.exact_population_variance(values)
        self.assertGreaterEqual(stats.variance(), 0.0)
        self.assertLess(reference.relative_float_error(stats.variance(), truth), 1e-14)
        # The textbook sum-of-squares formula is swamped by the offset: it
        # returns wildly wrong positive noise (or exactly zero / negative).
        naive = sum(v * v for v in values) / len(values) - (sum(values) / len(values)) ** 2
        self.assertGreater(abs(naive - float(truth)) / float(truth), 1e6)

    def test_variance_never_negative(self):
        rng = random.Random(12)
        for _ in range(50):
            base = rng.choice([1e12, 1e15, 1e18, -1e15])
            values = [base + rng.random() for _ in range(200)]
            stats = build(values)
            self.assertGreaterEqual(stats.variance(), 0.0)
            self.assertLess(reference.relative_float_error(
                stats.variance(), reference.exact_population_variance(values)), 1e-13)

    def test_constant_stream_has_zero_variance(self):
        base = 1e18
        stats = build([base] * 1000)
        self.assertEqual(stats.variance(), 0.0)
        self.assertEqual(stats.stddev(), 0.0)
        self.assertEqual(stats.mean(), base)

    def test_single_value(self):
        stats = build([4.25])
        self.assertEqual(stats.mean(), 4.25)
        self.assertEqual(stats.variance(), 0.0)
        self.assertRaises(ValueError, stats.sample_variance)

    def test_empty(self):
        stats = Stats()
        for method in (stats.mean, stats.variance, stats.stddev):
            self.assertRaises(ValueError, method)

    def test_integer_inputs(self):
        stats = build(list(range(10)))
        self.assertLess(reference.relative_float_error(
            stats.variance(), reference.exact_population_variance(range(10))), 1e-15)


class InvarianceTests(unittest.TestCase):
    def setUp(self):
        rng = random.Random(20)
        self.values = [rng.gauss(0.0, 3.0) for _ in range(1000)]
        self.stats = build(self.values)
        self.variance = self.stats.variance()
        self.stddev = self.stats.stddev()

    def test_translation_invariance(self):
        # ``x + c`` is itself rounded when c is large, so the exact variance of
        # the *shifted inputs as floats* is compared against the oracle.  The
        # library must reproduce that value; it must not inherit the offset.
        for shift in [0.0, 1e6, -1e6, 1e12, -1e12, 1e15, -1e15, 3.0]:
            shifted = [v + shift for v in self.values]
            stats = build(shifted)
            truth = reference.exact_population_variance(shifted)
            self.assertLess(reference.relative_float_error(stats.variance(), truth), 1e-14)
        # A shift that every input absorbs bit-exactly (here integer-valued
        # data shifted by integers) leaves the variance bit-for-bit untouched.
        rng = random.Random(22)
        ints = [rng.randint(-5000000, 5000000) for _ in range(2000)]
        base = build(ints).variance()
        for shift in [3, -3, 2 ** 20, -(2 ** 20), 1e15]:
            shifted = [v + shift for v in ints]
            self.assertTrue(all((v + shift) - shift == v for v in ints))
            self.assertEqual(build(shifted).variance(), base)
        # And the mean translates exactly.
        shifted_stats = build([v + 2 ** 20 for v in ints])
        self.assertEqual(shifted_stats.mean(), build(ints).mean() + 2 ** 20)

    def test_scale_invariance_across_magnitudes(self):
        for factor in [1e-200, 1e-150, 1e-100, 1e-5, 1.0, 1e5, 1e100, 1e150, 1e200]:
            scaled = build([v * factor for v in self.values])
            scaled_variance = scaled.variance()
            truth = reference.exact_population_variance([v * factor for v in self.values])
            if scaled_variance == math.inf:
                # Scaling by 1e200 legitimately drives the variance out of the
                # double range; the exact value is huge, not garbage.
                self.assertGreater(abs(truth), 10**308)
            elif scaled_variance == 0.0:
                # The scaled variance is genuinely below the double range; the
                # standard deviation (which is representable) must still be exact.
                self.assertLess(abs(scaled.stddev() / factor - self.stddev) / abs(self.stddev), 1e-12)
            else:
                self.assertLess(
                    abs(scaled_variance / factor / factor - self.variance) / self.variance, 1e-12)
            mean_ratio = scaled.mean() / factor
            self.assertLess(abs(mean_ratio - self.stats.mean()) / max(1e-300, abs(self.stats.mean())), 1e-12)

    def test_scale_by_power_of_two_is_bit_exact(self):
        for exponent in [-400, -100, -10, 0, 10, 100, 400]:
            factor = 2.0 ** exponent
            scaled = build([v * factor for v in self.values])
            if scaled.variance() != 0.0:
                self.assertEqual(scaled.variance() / factor / factor, self.variance)
                self.assertEqual(scaled.stddev() / factor, self.stddev)
            self.assertEqual(scaled.mean() / factor, self.stats.mean())

    def test_extreme_scale_returns_correct_infinity(self):
        scaled = build([v * 1e200 for v in self.values])
        self.assertEqual(scaled.variance(), math.inf)


class MergeTests(unittest.TestCase):
    def setUp(self):
        rng = random.Random(30)
        self.values = [rng.gauss(5.0, 2.0) for _ in range(3000)]
        self.single = build(self.values)

    def test_merge_matches_single_pass(self):
        for shards in [1, 2, 3, 7, 10, 101]:
            parts = [build(self.values[i::shards]) for i in range(shards)]
            merged = Stats()
            for part in parts:
                merged.merge(part)
            self.assertEqual(merged.mean(), self.single.mean())
            self.assertEqual(merged.variance(), self.single.variance())
            self.assertEqual(merged.stddev(), self.single.stddev())
            self.assertEqual(merged.count, self.single.count)

    def test_merge_order_independent(self):
        parts = [build(self.values[i::5]) for i in range(5)]
        rng = random.Random(31)
        baseline = Stats()
        for part in parts:
            baseline.merge(part)
        for _ in range(20):
            order = parts[:]
            rng.shuffle(order)
            merged = Stats()
            for part in order:
                merged.merge(part)
            self.assertEqual(merged.variance(), baseline.variance())
            self.assertEqual(merged.mean(), baseline.mean())

    def test_tree_merge_matches(self):
        parts = [build(self.values[i::8]) for i in range(8)]

        def tree(items):
            if len(items) == 1:
                return items[0]
            middle = len(items) // 2
            return tree(items[:middle]).merged(tree(items[middle:]))

        result = tree(parts)
        self.assertEqual(result.variance(), self.single.variance())

    def test_shuffled_stream(self):
        shuffled = self.values[:]
        random.Random(32).shuffle(shuffled)
        self.assertEqual(build(shuffled).variance(), self.single.variance())

    def test_merged_is_operator(self):
        parts = [build(self.values[i::4]) for i in range(4)]
        total = parts[0] + parts[1] + parts[2] + parts[3]
        self.assertEqual(total.variance(), self.single.variance())

    def test_empty_merge(self):
        self.assertEqual(Stats().merged(Stats()).count, 0)
        merged = Stats().merged(self.single)
        self.assertEqual(merged.variance(), self.single.variance())


class ModuleLevelTests(unittest.TestCase):
    def test_one_shot_helpers(self):
        values = [1.0, 2.0, 3.0, 4.0]
        self.assertEqual(mean(values), 2.5)
        self.assertLess(reference.relative_float_error(
            variance(values), reference.exact_population_variance(values)), 1e-15)
        self.assertAlmostEqual(stddev(values), math.sqrt(1.25), places=15)
        self.assertLess(reference.relative_float_error(
            Fraction(variance(values, sample=True)),
            reference.exact_sample_variance(values)), 1e-15)

    def test_input_validation(self):
        stats = Stats()
        self.assertRaises(ValueError, stats.add, float("nan"))
        self.assertRaises(ValueError, stats.add, float("inf"))
        self.assertRaises(TypeError, stats.add, "1")


if __name__ == "__main__":
    unittest.main()
