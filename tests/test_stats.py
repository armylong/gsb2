"""Statistics layer tests: moments, mergeability, t/Wilson intervals."""

import math
import random
import unittest

from inspection_review.stats import (
    Moment,
    Series,
    round_significant,
    t_cdf,
    t_interval,
    t_quantile,
    wilson_interval,
)


class TestMoment(unittest.TestCase):
    def test_add_matches_batch_formula(self):
        values = [1.0, 2.0, 3.0, 10.0, -4.0]
        m = Moment()
        for v in values:
            m.add(v)
        self.assertEqual(m.n, 5)
        self.assertAlmostEqual(m.mean, sum(values) / len(values), places=12)
        mean = float(m.mean)
        m2 = sum((v - mean) ** 2 for v in values)
        self.assertAlmostEqual(m.m2, m2, places=9)
        self.assertAlmostEqual(m.variance, m2 / 4, places=9)

    def test_merge_is_associative_for_moments(self):
        rng = random.Random(7)
        values = [rng.gauss(5.0, 0.01) for _ in range(2000)]
        whole = Moment()
        for v in values:
            whole.add(v)

        # merge in wildly unequal chunks
        chunks = []
        for size in (1, 3, 997, 999):
            m = Moment()
            for v in values[:size]:
                m.add(v)
            chunks.append(m)
            values = values[size:]
        merged = Moment()
        for c in chunks:
            merged.merge(c)
        self.assertEqual(merged.n, whole.n)
        self.assertAlmostEqual(merged.mean, whole.mean, places=12)
        self.assertAlmostEqual(merged.m2, whole.m2, places=12)

    def test_single_value_has_no_variance(self):
        m = Moment()
        m.add(2.5)
        self.assertIsNone(m.variance)
        self.assertIsNone(m.sd)

    def test_add_bulk_of_one_reproduces_add(self):
        m_add = Moment()
        m_add.add(4.0)
        m_bulk = Moment()
        m_bulk.add_bulk(1, 4.0, 0.0)
        self.assertEqual((m_add.n, m_add.mean, m_add.m2),
                         (m_bulk.n, m_bulk.mean, m_bulk.m2))


class TestMomentWithMissingScales(unittest.TestCase):
    """A moment without m2 must not pretend to know variance."""

    def test_m2_none_is_counted_as_unknown(self):
        s = Series()
        s.add_summary(100, 5.0, 0.0)       # variance exactly zero
        s.add_summary(50, 5.0, None)       # variance lost
        self.assertEqual(s.n, 150)
        self.assertEqual(s.n_unknown, 50)
        self.assertFalse(s.variance_complete)
        self.assertIsNone(s.variance)
        self.assertAlmostEqual(s.partial_variance, 0.0)

    def test_merge_preserves_unknown_counts(self):
        a, b = Series(), Series()
        a.add_summary(10, 1.0, 0.0)       # known
        b.add_summary(10, 2.0, None)      # unknown
        a.merge(b)
        self.assertEqual(a.n, 20)
        self.assertEqual(a.n_unknown, 10)
        self.assertEqual(a.known.n, 10)
        self.assertFalse(a.variance_complete)


class TestTDistribution(unittest.TestCase):
    def test_cdf_known_points(self):
        self.assertAlmostEqual(t_cdf(0.0, 5), 0.5)
        self.assertAlmostEqual(t_cdf(2.015, 5), 0.950, places=3)
        self.assertAlmostEqual(t_cdf(-2.015, 5), 0.050, places=3)
        self.assertAlmostEqual(t_cdf(1.833, 9), 0.950, places=3)

    def test_quantile_roundtrip(self):
        for df in (1, 2, 5, 10, 30, 200):
            q = t_quantile(0.975, df)
            self.assertAlmostEqual(t_cdf(q, df), 0.975, places=8)

    def test_quantile_matches_published_table(self):
        self.assertAlmostEqual(t_quantile(0.975, 10), 2.228, places=2)
        self.assertAlmostEqual(t_quantile(0.975, 30), 2.042, places=2)
        self.assertAlmostEqual(t_quantile(0.95, 1), 6.314, places=2)

    def test_interval_handles_constant_data(self):
        lo, hi = t_interval(5.0, 0.0, 30, 0.95)
        self.assertEqual((lo, hi), (5.0, 5.0))

    def test_interval_requires_two_samples(self):
        with self.assertRaises(ValueError):
            t_interval(1.0, 0.0, 1, 0.95)


class TestWilson(unittest.TestCase):
    def test_known_value(self):
        lo, hi = wilson_interval(85, 100, 0.95)
        self.assertAlmostEqual(lo, 0.7672, places=3)
        self.assertAlmostEqual(hi, 0.9069, places=3)

    def test_bounds_never_leave_unit_interval(self):
        for k, n in ((0, 3), (3, 3), (0, 1000), (1000, 1000)):
            lo, hi = wilson_interval(k, n)
            self.assertGreaterEqual(lo, 0.0)
            self.assertLessEqual(hi, 1.0)


class TestRounding(unittest.TestCase):
    def test_significant_digits(self):
        self.assertEqual(round_significant(0.1234567890123, 10), 0.123456789)
        self.assertEqual(round_significant(123456789.123, 10), 123456789.1)
        self.assertEqual(round_significant(0.0, 10), 0.0)
        self.assertIsNone(round_significant(None, 10))


if __name__ == "__main__":
    unittest.main()
