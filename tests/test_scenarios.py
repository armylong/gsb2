"""Integration scenarios mirroring the reported production incidents."""

import math
import os
import random
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from hstats import QuantileSketch, Stats, WeightedStats  # noqa: E402


class ProductionIncidentTests(unittest.TestCase):
    def test_negative_variance_under_large_offset(self):
        # Reported: variance goes negative / diverges once values carry a huge
        # constant offset.
        values = [1e18 + random.Random(0).random() * 100 for _ in range(200)]
        stats = Stats(0)
        for value in values:
            stats.add(value)
        self.assertGreaterEqual(stats.variance(), 0.0)
        self.assertTrue(math.isfinite(stats.variance()))
        self.assertTrue(math.isfinite(stats.stddev()))

    def test_relative_metrics_survive_extreme_scaling(self):
        # Reported: relative indicators stop conserving after a global rescale.
        rng = random.Random(1)
        values = [rng.gauss(10.0, 1.0) for _ in range(1000)]
        base = Stats(0)
        for value in values:
            base.add(value)
        coefficient_of_variation = base.stddev() / base.mean()
        for factor in [1e-200, 1e-100, 1e100, 1e200]:
            scaled = Stats(0)
            for value in values:
                scaled.add(value * factor)
            if math.isfinite(scaled.variance()):
                self.assertAlmostEqual(
                    (scaled.stddev() / scaled.mean()) / coefficient_of_variation,
                    1.0, places=12)

    def test_shard_merge_no_drift(self):
        # Reported: parallel shard aggregation drifts with merge order.
        rng = random.Random(2)
        values = [rng.gauss(0, 3) + 1e13 for _ in range(4000)]
        single = Stats(0)
        for value in values:
            single.add(value)
        shards = [Stats(0) for _ in range(16)]
        for index, value in enumerate(values):
            shards[index % 16].add(value)
        for order_seed in range(10):
            order = list(range(16))
            random.Random(order_seed).shuffle(order)
            merged = Stats(0)
            for index in order:
                merged.merge(shards[index])
            self.assertEqual(merged.variance(), single.variance())
            self.assertEqual(merged.mean(), single.mean())

    def test_long_tail_weights_do_not_collapse(self):
        # Reported: with long-tailed weighted samples the aggregate collapses
        # to zero.
        rng = random.Random(3)
        values = [rng.random() for _ in range(1000)]
        weights = [10.0 ** rng.randint(-300, 300) for _ in range(1000)]
        stats = WeightedStats(quantile_capacity=512)
        for value, weight in zip(values, weights):
            stats.add(value, weight)
        self.assertGreater(stats.total_weight, 0.0)
        self.assertGreater(stats.mean(), 0.0)
        self.assertGreater(stats.variance(), 0.0)
        self.assertGreater(stats.median(), 0.0)

    def test_all_subnormal_weights(self):
        sketch = QuantileSketch(512)
        stats = WeightedStats(quantile_capacity=512)
        for index in range(1000):
            value = index / 1000
            sketch.add(value, 5e-324)
            stats.add(value, 5e-324)
        self.assertGreater(sketch.total_weight, 0.0)
        self.assertGreater(stats.total_weight, 0.0)
        self.assertGreater(stats.mean(), 0.0)

    def test_everything_merged_at_once(self):
        rng = random.Random(4)
        stats = Stats(quantile_capacity=1024)
        for _ in range(500):
            stats.add(rng.gauss(0, 1) + 1e14)
        shard = Stats(quantile_capacity=1024)
        for _ in range(500):
            shard.add(rng.gauss(0, 1) + 1e14)
        merged = stats.merged(shard)
        self.assertEqual(merged.count, 1000)
        self.assertGreaterEqual(merged.variance(), 0.0)
        self.assertGreater(merged.median(), 1e14)


if __name__ == "__main__":
    unittest.main()
