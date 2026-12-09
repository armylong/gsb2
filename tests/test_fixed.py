import math
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from abstats.fixed import (
    compare_proportions, two_proportion_z_test, fisher_exact,
)
from abstats.mathx import norm_sf


class TestZTest(unittest.TestCase):
    def test_matches_independent_normal_calculation(self):
        rng_c = (120, 10000)
        rng_t = (145, 10000)
        z, p = two_proportion_z_test(*rng_c, *rng_t)
        pc = rng_c[0] / rng_c[1]
        pt = rng_t[0] / rng_t[1]
        pp = (rng_c[0] + rng_t[0]) / (rng_c[1] + rng_t[1])
        se = math.sqrt(pp * (1 - pp) * (1 / rng_c[1] + 1 / rng_t[1]))
        z_exp = (pt - pc) / se
        self.assertAlmostEqual(z, z_exp, places=12)
        self.assertAlmostEqual(p, 2 * norm_sf(abs(z_exp)), places=12)

    def test_all_zero(self):
        z, p = two_proportion_z_test(0, 1000, 0, 1000)
        self.assertEqual((z, p), (0.0, 1.0))

    def test_all_converted(self):
        z, p = two_proportion_z_test(100, 100, 200, 200)
        self.assertEqual((z, p), (0.0, 1.0))

    def test_one_sided_sign(self):
        _, p_g = two_proportion_z_test(100, 10000, 160, 10000, "greater")
        _, p_l = two_proportion_z_test(100, 10000, 160, 10000, "less")
        self.assertLess(p_g, 0.001)
        self.assertGreater(p_l, 0.999)


class TestFisherExact(unittest.TestCase):
    def test_against_independent_hypergeometric_sum(self):
        import math as m
        x1, n1, x2, n2 = 3, 12, 1, 12
        n = n1 + n2
        k = x1 + x2
        lo = max(0, n1 - (n - k))
        hi = min(n1, k)

        def pmf(k1):
            return (m.comb(k, k1) * m.comb(n - k, n1 - k1) / m.comb(n, n1))

        obs = pmf(x1)
        expected_two = sum(pmf(k1) for k1 in range(lo, hi + 1)
                           if pmf(k1) <= obs * (1 + 1e-12) + 1e-300)
        got = fisher_exact(x1, n1, x2, n2, "two-sided")
        self.assertAlmostEqual(got, expected_two, places=12)

    def test_known_table_significance(self):
        # Strong separation: 0/10 vs 6/10.
        p = fisher_exact(0, 10, 6, 10, "two-sided")
        self.assertLess(p, 0.05)
        # Identical tables -> p ~= 1 (float summation leaves tiny error).
        self.assertAlmostEqual(fisher_exact(5, 10, 5, 10), 1.0, places=12)

    def test_one_sided(self):
        p_g = fisher_exact(0, 10, 6, 10, "greater")  # group1=treatment low
        p_l = fisher_exact(0, 10, 6, 10, "less")
        self.assertLess(p_l, 0.02)
        self.assertGreater(p_g, 0.9)


class TestCompareProportions(unittest.TestCase):
    def test_significant_positive_effect(self):
        r = compare_proportions(control=(10000, 100), treatment=(10000, 180))
        self.assertTrue(r.significant)
        self.assertEqual(r.direction, "treatment_higher")
        self.assertLess(r.p_value, 1e-4)
        self.assertIsNotNone(r.diff_ci)
        self.assertGreater(r.diff_ci.lower, 0.0)
        self.assertAlmostEqual(r.diff, 0.008, places=12)

    def test_null_not_significant(self):
        r = compare_proportions(control=(100000, 10000), treatment=(100000, 10020))
        self.assertFalse(r.significant)
        self.assertGreater(r.p_value, 0.3)

    def test_sparse_auto_uses_fisher(self):
        r = compare_proportions(control=(1000, 0), treatment=(1000, 3))
        self.assertEqual(r.method, "fisher_exact")
        self.assertIsNotNone(r.fisher_p)
        self.assertTrue(0.0 <= r.p_value <= 1.0)
        # Direction still correct.
        self.assertEqual(r.direction, "treatment_higher")

    def test_extreme_imbalance(self):
        r = compare_proportions(control=(1_000_000, 1000), treatment=(10_000, 20))
        self.assertIsNotNone(r.p_value)
        self.assertTrue(all(-1 <= b <= 1 for b in
                            (r.diff_ci.lower, r.diff_ci.upper)))
        self.assertTrue(0 <= r.control_ci.lower <= r.control_ci.upper <= 1)
        self.assertTrue(0 <= r.treatment_ci.lower <= r.treatment_ci.upper <= 1)

    def test_all_zero(self):
        r = compare_proportions(control=(500, 0), treatment=(500, 0))
        self.assertEqual(r.p_value, 1.0)
        self.assertFalse(r.significant)
        self.assertEqual(r.direction, "no_difference")

    def test_missing_arm(self):
        r = compare_proportions(control=(0, 0), treatment=(100, 5))
        self.assertIsNone(r.p_value)
        self.assertFalse(r.significant)
        self.assertEqual(r.direction, "insufficient_data")

    def test_dict_and_keyword_inputs(self):
        r1 = compare_proportions({"n": 100, "conversions": 10},
                                 {"n": 100, "conversions": 20})
        r2 = compare_proportions(control_counts=(100, 10), treatment_counts=(100, 20))
        self.assertAlmostEqual(r1.p_value, r2.p_value)

    def test_json_serializable(self):
        import json
        r = compare_proportions((1000, 10), (1000, 25))
        s = json.dumps(r.to_dict(), allow_nan=False)
        self.assertIn("p_value", s)

    def test_bad_alpha(self):
        with self.assertRaises(ValueError):
            compare_proportions((10, 1), (10, 2), alpha=0.0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
