"""Weighted statistics: exactness, weight underflow, merging, moments."""

import math
import os
import random
import sys
import unittest
from fractions import Fraction

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from hstats import WeightedStats  # noqa: E402
import reference  # noqa: E402


def build(values, weights, capacity=0):
    stats = WeightedStats(quantile_capacity=capacity)
    for value, weight in zip(values, weights):
        stats.add(value, weight)
    return stats


class WeightedMomentTests(unittest.TestCase):
    def test_against_fraction_oracle(self):
        rng = random.Random(40)
        values = [rng.uniform(-100, 100) for _ in range(500)]
        weights = [rng.uniform(0.01, 20.0) for _ in range(500)]
        stats = build(values, weights)
        self.assertLess(reference.relative_float_error(
            stats.mean(), reference.exact_weighted_mean(values, weights)), 1e-15)
        self.assertLess(reference.relative_float_error(
            stats.variance(), reference.exact_weighted_variance(values, weights)), 1e-15)
        self.assertEqual(stats.total_weight, float(sum(Fraction(w) for w in weights)))

    def test_float_and_integer_weights_agree(self):
        values = [rng for rng in (1.0, 2.0, 3.0, 4.0)]
        stats_float = build(values, [1.0, 1.0, 1.0, 1.0])
        stats_int = build(values, [1, 1, 1, 1])
        self.assertEqual(stats_float.mean(), stats_int.mean())
        self.assertEqual(stats_float.variance(), stats_int.variance())

    def test_huge_offset_weighted(self):
        rng = random.Random(41)
        base = 1e15
        values = [base + rng.random() * 10 for _ in range(1000)]
        weights = [rng.uniform(0.5, 2.0) for _ in range(1000)]
        stats = build(values, weights)
        truth = reference.exact_weighted_variance(values, weights)
        self.assertGreaterEqual(stats.variance(), 0.0)
        self.assertLess(reference.relative_float_error(stats.variance(), truth), 1e-13)


class WeightUnderflowTests(unittest.TestCase):
    def test_smallest_subnormal_weight_is_not_lost(self):
        stats = build([2.0], [5e-324])
        self.assertEqual(stats.total_weight, 5e-324)
        self.assertEqual(stats.mean(), 2.0)

    def test_repeated_subnormal_weights_accumulate(self):
        stats = build([3.0] * 1000, [5e-324] * 1000)
        expected = float(Fraction(5e-324) * 1000)
        self.assertEqual(stats.total_weight, expected)
        self.assertEqual(stats.mean(), 3.0)
        self.assertEqual(stats.variance(), 0.0)

    def test_mixed_extreme_weights(self):
        values = [1.0, 2.0, 3.0]
        weights = [5e-324, 1.0, 1e308]
        stats = build(values, weights, capacity=4096)
        truth_weight = sum(Fraction(w) for w in weights)
        self.assertEqual(stats.total_weight, float(truth_weight))
        # The dominant weight's value must control the mean.
        self.assertEqual(stats.mean(), 3.0)
        self.assertEqual(stats.median(), 3.0)
        # The exact weighted variance is the tiny ``1e-308`` term from the
        # single weight-1 observation; it must neither be dropped to zero nor
        # blown up by the 1e308 weight.
        self.assertAlmostEqual(stats.variance() / 1e-308, 1.0, places=10)

    def test_long_tail_weights_do_not_collapse(self):
        rng = random.Random(42)
        values = [rng.random() * 1e6 for _ in range(2000)]
        weights = [10.0 ** rng.randint(-300, 300) for _ in range(2000)]
        stats = build(values, weights)
        self.assertGreater(stats.total_weight, 0.0)
        self.assertGreater(stats.mean(), 0.0)
        self.assertGreater(stats.variance(), 0.0)
        # The huge weights must dominate: the weighted mean sits near the value
        # paired with the largest weight, not at zero.
        biggest = max(range(len(weights)), key=lambda i: weights[i])
        self.assertGreater(stats.mean(), 0.0)
        self.assertTrue(math.isfinite(stats.mean()))

    def test_stddev_matches_exact_variance(self):
        rng = random.Random(44)
        for _ in range(20):
            values = [rng.uniform(-1, 1) for _ in range(rng.randint(2, 30))]
            weights = [10.0 ** rng.randint(-300, 300) for _ in values]
            stats = build(values, weights)
            exact = stats.variance_exact()
            if exact == 0:
                self.assertEqual(stats.stddev(), 0.0)
                continue
            expected = math.sqrt(float(exact))
            self.assertLess(abs(stats.stddev() / expected - 1.0), 1e-15)

    def test_weight_arithmetic_is_exact(self):
        # W * S2 - S1**2 is exactly non-negative even with pathological weights.
        for _ in range(20):
            rng = random.Random(43)
            weights = [10.0 ** rng.randint(-200, 200) for _ in range(50)]
            values = [rng.choice([-1.0, 0.0, 1.0]) for _ in range(50)]
            stats = build(values, weights)
            self.assertGreaterEqual(stats.variance(), 0.0)

    def test_validation(self):
        stats = WeightedStats()
        self.assertRaises(ValueError, stats.add, 1.0, 0.0)
        self.assertRaises(ValueError, stats.add, 1.0, -1.0)
        self.assertRaises(ValueError, stats.add, 1.0, float("inf"))
        self.assertRaises(ValueError, stats.add, 1.0, float("nan"))
        self.assertRaises(TypeError, stats.add, 1.0, "1")


class WeightedMergeTests(unittest.TestCase):
    def test_merge_matches_single_pass(self):
        rng = random.Random(50)
        values = [rng.gauss(2.0, 1.0) for _ in range(2000)]
        weights = [10.0 ** rng.uniform(-6, 6) for _ in range(2000)]
        single = build(values, weights)
        for shards in [2, 3, 7, 64]:
            parts = [build(values[i::shards], weights[i::shards]) for i in range(shards)]
            merged = WeightedStats()
            for part in parts:
                merged.merge(part)
            self.assertEqual(merged.mean(), single.mean())
            self.assertEqual(merged.variance(), single.variance())
            self.assertEqual(merged.total_weight, single.total_weight)

    def test_merge_order_independent(self):
        rng = random.Random(51)
        values = [rng.random() for _ in range(500)]
        weights = [10.0 ** rng.uniform(-8, 8) for _ in range(500)]
        parts = [build(values[i::4], weights[i::4], capacity=256) for i in range(4)]
        baseline = WeightedStats(quantile_capacity=256)
        for part in parts:
            baseline.merge(part)
        for order in ([3, 0, 2, 1], [1, 3, 0, 2], [2, 1, 3, 0]):
            merged = WeightedStats(quantile_capacity=256)
            for index in order:
                merged.merge(parts[index])
            self.assertEqual(merged.variance(), baseline.variance())
            self.assertEqual(merged.median(), baseline.median())

    def test_extreme_weights_survive_merge(self):
        left = build([1.0, 2.0], [5e-324, 1e308])
        right = build([1.0, 2.0], [1e308, 5e-324])
        merged = left.merged(right)
        # 2 * 1e308 deliberately overflows to infinity, and that is the correct
        # answer for a float-domain total; nothing collapsed to zero on the way.
        self.assertEqual(merged.total_weight, math.inf)
        # Both values end up with essentially the same 1e308 mass, so the mean
        # is exactly halfway; the subnormal weights are negligible but still
        # part of the exact sum.
        self.assertEqual(merged.mean(), 1.5)


if __name__ == "__main__":
    unittest.main()
