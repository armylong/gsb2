"""Quantile sketch: accuracy, mergeability, determinism, bounded memory."""

import bisect
import math
import os
import random
import sys
import unittest
from fractions import Fraction

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from hstats import QuantileSketch  # noqa: E402
from hstats import _exact as X  # noqa: E402
import reference  # noqa: E402

PROBABILITIES = [0.001, 0.01, 0.05, 0.25, 0.5, 0.75, 0.95, 0.99, 0.999]


def rank_interval(sorted_values, value):
    """Exact rank interval of ``value`` among ``sorted_values``.

    Returns ``(below, through)``: the fraction of values strictly below the
    value and the fraction at or below it.  A value that occurs many times
    occupies a whole interval, so a single rank number is not the right
    measure of where an estimate sits.
    """
    n = len(sorted_values)
    return bisect.bisect_left(sorted_values, value) / n, bisect.bisect_right(sorted_values, value) / n


class ExactCaseTests(unittest.TestCase):
    def test_small_stream_is_exact(self):
        sketch = QuantileSketch(capacity=64)
        values = [float(v) for v in range(10)]
        for value in values:
            sketch.add(value)
        self.assertTrue(sketch.is_exact)
        self.assertEqual(sketch.quantile(0.0), 0.0)
        self.assertEqual(sketch.quantile(1.0), 9.0)
        self.assertEqual(sketch.median(), 4.0)
        self.assertEqual(sketch.quantile(0.3), 2.0)  # nearest-rank: cum reaches 3 at value 2
        self.assertEqual(sketch.quantiles([0.0, 0.5, 1.0]), [0.0, 4.0, 9.0])

    def test_equal_values_coalesce_exactly(self):
        sketch = QuantileSketch(capacity=16)
        for _ in range(10_000):
            sketch.add(7.5)
        self.assertEqual(len(sketch), 1)
        self.assertTrue(sketch.is_exact)
        for p in PROBABILITIES:
            self.assertEqual(sketch.quantile(p), 7.5)

    def test_cdf(self):
        sketch = QuantileSketch(capacity=256)
        for value in range(100):
            sketch.add(float(value))
        self.assertEqual(sketch.cdf(-1.0), 0.0)
        self.assertEqual(sketch.cdf(99.5), 1.0)
        self.assertAlmostEqual(sketch.cdf(49.0), 0.5, places=15)


class RankAccuracyTests(unittest.TestCase):
    def check_distribution(self, values, capacity, tolerance):
        sorted_values = sorted(values)
        sketch = QuantileSketch(capacity=capacity)
        for value in values:
            sketch.add(value)
        self.assertLessEqual(len(sketch), capacity)
        errors = []
        for p in PROBABILITIES:
            estimate = sketch.quantile(p)
            # Error is measured on the rank axis: how far is the requested
            # quantile from the interval occupied by the returned value?
            below, through = rank_interval(sorted_values, estimate)
            if p < below:
                errors.append(below - p)
            elif p > through:
                errors.append(p - through)
            else:
                errors.append(0.0)
        worst = max(errors)
        self.assertLess(worst, max(tolerance, sketch.rank_error() * 1.5 + 1e-12))
        # The sketch must report an honest error bound.
        self.assertLessEqual(sketch.rank_error(), 6.0 / capacity + 1e-12)
        self.assertLessEqual(worst, sketch.rank_error() * 1.5 + 1.0 / len(values))
        return worst

    def test_uniform(self):
        values = [random.Random(60).random() for _ in range(100_000)]
        self.check_distribution(values, 1024, 0.01)

    def test_lognormal(self):
        rng = random.Random(61)
        values = [math.exp(rng.gauss(0, 2)) for _ in range(100_000)]
        self.check_distribution(values, 1024, 0.01)

    def test_exponential(self):
        rng = random.Random(62)
        values = [rng.expovariate(1.0) for _ in range(100_000)]
        self.check_distribution(values, 1024, 0.01)

    def test_sorted_input(self):
        values = [float(i) for i in range(100_000)]
        self.check_distribution(values, 1024, 0.01)

    def test_adversarial_alternating(self):
        values = []
        for i in range(100_000):
            values.append(1_000_000.0 if i % 2 else 0.0)
        values[0] = 500_000.0
        # The huge point masses occupy almost the whole rank axis, so any
        # estimate of a quantile far from 0.5 must land inside one of them.
        self.check_distribution(values, 1024, 5.0 / len(values))

    def test_capacity_controls_accuracy(self):
        rng = random.Random(64)
        values = [rng.random() for _ in range(50_000)]
        previous = None
        for capacity in [64, 256, 1024, 4096]:
            worst = self.check_distribution(values, capacity, 4.0 / capacity)
            if previous is not None:
                self.assertLessEqual(worst, previous + 0.01)
            previous = worst


class WeightedQuantileTests(unittest.TestCase):
    def test_weighted_matches_nearest_rank(self):
        rng = random.Random(70)
        values = [rng.random() for _ in range(300)]
        weights = [rng.uniform(0.1, 3.0) for _ in range(300)]
        sketch = QuantileSketch(capacity=1024)
        for value, weight in zip(values, weights):
            sketch.add(value, weight)
        for p in PROBABILITIES:
            expected = reference.weighted_nearest_rank(values, weights, p)
            self.assertEqual(sketch.quantile(p), expected)

    def test_subnormal_and_huge_weights(self):
        sketch = QuantileSketch(capacity=1024)
        sketch.add(1.0, 5e-324)
        sketch.add(2.0, 1e308)
        sketch.add(3.0, 5e-324)
        self.assertEqual(sketch.quantile(0.5), 2.0)
        self.assertEqual(sketch.quantile(0.999), 2.0)
        self.assertEqual(sketch.quantile(1.0), 3.0)
        self.assertEqual(sketch.total_weight, 1e308)

    def test_long_tail_weights_not_collapsed(self):
        rng = random.Random(71)
        values = [rng.random() for _ in range(2000)]
        weights = [10.0 ** rng.randint(-300, 300) for _ in range(2000)]
        sketch = QuantileSketch(capacity=1024)
        for value, weight in zip(values, weights):
            sketch.add(value, weight)
        self.assertGreater(sketch.total_weight, 0.0)
        # The total must remain finite here (max weight is 1e300).
        self.assertTrue(math.isfinite(sketch.total_weight))
        median = sketch.median()
        self.assertTrue(math.isfinite(median))
        self.assertGreater(sketch.rank_error(), 0.0)

    def test_all_subnormal_weights(self):
        sketch = QuantileSketch(capacity=256)
        for value in range(100):
            sketch.add(float(value), 5e-324)
        self.assertEqual(sketch.total_weight, float(Fraction(5e-324) * 100))
        self.assertEqual(sketch.median(), 49.0)


class MergeConsistencyTests(unittest.TestCase):
    def setUp(self):
        rng = random.Random(80)
        self.values = [rng.random() for _ in range(50_000)]
        self.single = QuantileSketch(capacity=1024)
        for value in self.values:
            self.single.add(value)

    def test_sharded_merge_close_to_single(self):
        for shards in [2, 3, 10, 100]:
            parts = [QuantileSketch(capacity=1024) for _ in range(shards)]
            for index, value in enumerate(self.values):
                parts[index % shards].add(value)
            merged = QuantileSketch(capacity=1024)
            for part in parts:
                merged.merge(part)
            for p in PROBABILITIES:
                self.assertLessEqual(len(merged), 1024)
                self.assertLess(
                    abs(merged.quantile(p) - self.single.quantile(p)), 0.01,
                    "shards=%d p=%s" % (shards, p))
            self.assertEqual(merged.count, self.single.count)
            self.assertEqual(merged.total_weight, self.single.total_weight)

    def test_merge_order_gives_same_summary(self):
        parts = [QuantileSketch(capacity=1024) for _ in range(8)]
        for index, value in enumerate(self.values):
            parts[index % 8].add(value)
        rng = random.Random(81)
        baseline = QuantileSketch(capacity=1024)
        for part in parts:
            baseline.merge(part)
        for _ in range(10):
            order = parts[:]
            rng.shuffle(order)
            merged = QuantileSketch(capacity=1024)
            for part in order:
                merged.merge(part)
            # The retained summary is deterministic for a fixed merge order.
            # Different orders compact different intermediate states, so the
            # individual blobs differ, but the estimates must agree closely.
            self.assertEqual(merged.count, baseline.count)
            self.assertEqual(merged.total_weight, baseline.total_weight)
            for p in PROBABILITIES:
                self.assertLessEqual(
                    abs(merged.quantile(p) - baseline.quantile(p)), 0.02,
                    "p=%s order=%s" % (p, order))
            self.assertEqual(merged.quantile(0.0), baseline.quantile(0.0))
            self.assertEqual(merged.quantile(1.0), baseline.quantile(1.0))

    def test_pairwise_commutative(self):
        parts = [QuantileSketch(capacity=256) for _ in range(5)]
        for index, value in enumerate(self.values):
            parts[index % 5].add(value)
        for i in range(5):
            for j in range(5):
                if i == j:
                    continue
                left = parts[i].merged(parts[j])
                right = parts[j].merged(parts[i])
                self.assertEqual(left._summary(), right._summary())
                for p in PROBABILITIES:
                    self.assertEqual(left.quantile(p), right.quantile(p))

    def test_associative_tree_merge(self):
        parts = [QuantileSketch(capacity=256) for _ in range(16)]
        for index, value in enumerate(self.values):
            parts[index % 16].add(value)

        def tree(items):
            if len(items) == 1:
                return items[0].copy()
            middle = len(items) // 2
            return tree(items[:middle]).merge(tree(items[middle:]))

        result = tree(parts)
        flat = QuantileSketch(capacity=256)
        for part in parts:
            flat.merge(part)
        self.assertEqual(result.count, flat.count)
        for p in PROBABILITIES:
            self.assertLessEqual(abs(result.quantile(p) - flat.quantile(p)), 0.05)

    def test_empty_merge(self):
        sketch = QuantileSketch(capacity=64)
        sketch.merge(QuantileSketch(capacity=64))
        self.assertEqual(len(sketch), 0)
        empty = QuantileSketch(capacity=64)
        other = QuantileSketch(capacity=64)
        other.add(1.0)
        empty.merge(other)
        self.assertEqual(empty.quantile(0.5), 1.0)
        self.assertRaises(ValueError, QuantileSketch(64).quantile, 0.5)

    def test_merge_type_check(self):
        self.assertRaises(TypeError, QuantileSketch(64).merge, [1.0])
        sketch = QuantileSketch(64)
        self.assertRaises(ValueError, sketch.merge, sketch)

    def test_tiny_capacity_reports_its_own_error(self):
        # Even at the smallest legal capacity the sketch must stay bounded and
        # be honest about how coarse an answer it is giving.
        rng = random.Random(82)
        values = [rng.random() for _ in range(3000)]
        for capacity in [4, 6, 8, 16]:
            sketch = QuantileSketch(capacity)
            for value in values:
                sketch.add(value)
            self.assertLessEqual(len(sketch), capacity)
            self.assertLessEqual(sketch.rank_error(), 1.0)
            estimate = sketch.median()
            self.assertGreaterEqual(estimate, min(values))
            self.assertLessEqual(estimate, max(values))


class DeterminismTests(unittest.TestCase):
    def test_same_input_same_output(self):
        rng = random.Random(90)
        values = [rng.random() for _ in range(10_000)]
        first = QuantileSketch(capacity=512)
        second = QuantileSketch(capacity=512)
        for value in values:
            first.add(value)
        for value in values:
            second.add(value)
        self.assertEqual(first._summary(), second._summary())
        self.assertEqual(first.quantiles(PROBABILITIES), second.quantiles(PROBABILITIES))

    def test_copy_is_independent(self):
        sketch = QuantileSketch(capacity=64)
        for value in range(100):
            sketch.add(float(value))
        clone = sketch.copy()
        for value in range(100, 200):
            clone.add(float(value))
        self.assertNotEqual(sketch.count, clone.count)
        self.assertEqual(sketch.quantile(1.0), 99.0)


class InputValidationTests(unittest.TestCase):
    def test_bad_capacity(self):
        self.assertRaises(ValueError, QuantileSketch, 2)
        self.assertRaises(TypeError, QuantileSketch, "x")
        self.assertRaises(TypeError, QuantileSketch, 64.0)
        self.assertRaises(TypeError, QuantileSketch, True)

    def test_bad_probability(self):
        sketch = QuantileSketch(64)
        sketch.add(1.0)
        self.assertRaises(ValueError, sketch.quantile, -0.1)
        self.assertRaises(ValueError, sketch.quantile, 1.1)
        self.assertRaises(ValueError, sketch.quantiles, [0.5, 2.0])

    def test_bad_values_and_weights(self):
        sketch = QuantileSketch(64)
        self.assertRaises(ValueError, sketch.add, float("nan"))
        self.assertRaises(ValueError, sketch.add, float("inf"))
        self.assertRaises(TypeError, sketch.add, "1")
        self.assertRaises(ValueError, sketch.add, 1.0, 0.0)
        self.assertRaises(ValueError, sketch.add, 1.0, float("nan"))


class ScaleInvarianceTests(unittest.TestCase):
    def test_scaling_values_scales_quantiles(self):
        rng = random.Random(100)
        values = [rng.random() * 100 for _ in range(10_000)]
        base = QuantileSketch(capacity=512)
        for value in values:
            base.add(value)
        for factor in [1e-200, 1e-10, 1e10, 1e200]:
            scaled = QuantileSketch(capacity=512)
            for value in values:
                scaled.add(value * factor)
            for p in PROBABILITIES:
                self.assertAlmostEqual(
                    scaled.quantile(p) / factor, base.quantile(p),
                    delta=1e-12 * max(1.0, abs(base.quantile(p))))

    def test_translation_shifts_quantiles(self):
        rng = random.Random(101)
        values = [rng.random() * 100 for _ in range(10_000)]
        base = QuantileSketch(capacity=512)
        for value in values:
            base.add(value)
        for shift in [1e6, 1e15, -1e15]:
            shifted = QuantileSketch(capacity=512)
            for value in values:
                shifted.add(value + shift)
            for p in PROBABILITIES:
                self.assertLess(abs(shifted.quantile(p) - base.quantile(p) - shift), 0.01 * 100)


if __name__ == "__main__":
    unittest.main()
