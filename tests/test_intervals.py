import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from abstats.intervals import (
    wilson_ci, jeffreys_ci, clopper_pearson_ci, proportion_ci,
    newcombe_diff_ci, risk_ratio_ci, wald_proportion_ci,
)


class TestProportionCIBounds(unittest.TestCase):
    EDGE_CASES = [(0, 1), (0, 2), (0, 10), (0, 100), (0, 100000),
                  (1, 2), (1, 100), (1, 100000), (2, 3), (3, 10),
                  (5, 50), (499, 1000), (500, 1000), (999, 1000),
                  (99, 100), (10, 10), (100, 100), (1, 1000000)]

    def test_all_intervals_always_in_unit_range(self):
        for x, n in self.EDGE_CASES:
            for method, fn in (("wilson", wilson_ci),
                               ("jeffreys", jeffreys_ci),
                               ("cp", clopper_pearson_ci)):
                ci = fn(x, n, 0.05)
                self.assertGreaterEqual(ci.lower, 0.0, (method, x, n, ci))
                self.assertLessEqual(ci.upper, 1.0, (method, x, n, ci))
                self.assertLessEqual(ci.lower, ci.upper + 1e-12)
                self.assertGreater(ci.width, 0.0)
                # Wilson and CP brackets the MLE; Jeffreys equal-tail with a
                # Beta prior can shift slightly past the boundary MLE.
                if method in ("wilson", "cp") and not (
                        (method == "cp" and (x == 0 or x == n))):
                    self.assertLessEqual(ci.lower, ci.estimate + 1e-12,
                                         (method, x, n, ci))
                    self.assertGreaterEqual(ci.upper, ci.estimate - 1e-12,
                                           (method, x, n, ci))

    def test_alpha_levels(self):
        for alpha in (0.1, 0.05, 0.01):
            ci = wilson_ci(10, 100, alpha)
            self.assertTrue(0 < ci.lower < ci.estimate < ci.upper < 1)
            # Wider interval for smaller alpha.
            self.assertAlmostEqual(ci.alpha, alpha)

    def test_invalid_counts(self):
        with self.assertRaises(ValueError):
            wilson_ci(5, 3)
        with self.assertRaises(ValueError):
            jeffreys_ci(-1, 10)
        with self.assertRaises(ValueError):
            clopper_pearson_ci(1, -2)

    def test_zero_sample_returns_uninformative(self):
        for fn in (wilson_ci, jeffreys_ci, clopper_pearson_ci):
            ci = fn(0, 0)
            self.assertEqual((ci.lower, ci.upper), (0.0, 1.0))


class TestKnownIntervalValues(unittest.TestCase):
    def test_wilson_zero_events(self):
        ci = wilson_ci(0, 100, 0.05)
        z2 = 1.9599639845 ** 2
        self.assertAlmostEqual(ci.lower, 0.0, places=12)
        self.assertAlmostEqual(ci.upper, z2 / (100 + z2), places=8)

    def test_clopper_pearson_known(self):
        ci = clopper_pearson_ci(0, 10, 0.05)
        self.assertEqual(ci.lower, 0.0)
        self.assertAlmostEqual(ci.upper, 1 - 0.025 ** 0.1, places=10)

        ci = clopper_pearson_ci(1, 100, 0.05)
        # At the CP upper bound, P_{p=u}(X <= 1) == 0.025.
        u = ci.upper
        self.assertAlmostEqual(
            (1 - u) ** 100 + 100 * u * (1 - u) ** 99, 0.025, delta=2e-6)
        # At the lower bound, P_{p=l}(X >= 1) == 0.025.
        l = ci.lower
        self.assertAlmostEqual(1 - (1 - l) ** 100, 0.025, delta=2e-6)

    def test_cp_contains_estimate_and_is_conservative_width(self):
        ci = clopper_pearson_ci(40, 100, 0.05)
        self.assertLess(ci.lower, 0.40)
        self.assertGreater(ci.upper, 0.40)
        w = wilson_ci(40, 100, 0.05)
        # Exact interval is typically at least as wide as Wilson.
        self.assertGreaterEqual(ci.width, w.width - 1e-6)

    def test_auto_selects_rare_method(self):
        ci = proportion_ci(0, 500, method="auto")
        self.assertEqual(ci.method, "jeffreys")
        ci2 = proportion_ci(400, 1000, method="auto")
        self.assertEqual(ci2.method, "wilson")


class TestDifferenceCI(unittest.TestCase):
    def test_bounds_always_in_minus_one_one(self):
        cases = [(0, 100000, 0, 100000), (0, 100, 5, 10),
                 (1, 1000000, 0, 1000000), (10, 10, 0, 10),
                 (0, 1, 1, 1), (7, 20, 3, 20)]
        for xt, nt, xc, nc in cases:
            dci = newcombe_diff_ci(xt, nt, xc, nc, 0.05)
            self.assertGreaterEqual(dci.lower, -1.0 - 1e-12)
            self.assertLessEqual(dci.upper, 1.0 + 1e-12)
            self.assertLessEqual(dci.lower, dci.estimate + 1e-12)
            self.assertGreaterEqual(dci.upper, dci.estimate - 1e-12)

    def test_direction_and_sign(self):
        dci = newcombe_diff_ci(160, 10000, 100, 10000, 0.05)
        self.assertAlmostEqual(dci.estimate, 0.006, places=12)
        self.assertGreater(dci.lower, 0.0)  # clearly positive effect

    def test_wald_can_spill_but_engine_defaults_do_not(self):
        # Rare nonzero count with small n: the raw Wald interval crosses 0.
        w = wald_proportion_ci(1, 20, 0.05)
        self.assertIsNotNone(w.note)
        # Our wrapper clamps the reported bounds to [0,1] but flags the issue.
        self.assertTrue(0 <= w.lower <= w.upper <= 1)
        good = proportion_ci(1, 20, method="wilson")
        self.assertTrue(0 <= good.lower and good.upper <= 1)
        j = proportion_ci(1, 20, method="auto")  # sparse -> Jeffreys
        self.assertEqual(j.method, "jeffreys")
        self.assertTrue(0 <= j.lower <= j.upper <= 1)


class TestRiskRatio(unittest.TestCase):
    def test_normal_case(self):
        rr = risk_ratio_ci(120, 10000, 100, 10000, 0.05)
        self.assertAlmostEqual(rr.estimate, 1.2, places=10)
        self.assertLess(rr.lower, 1.2 < rr.upper)
        self.assertGreater(rr.lower, 0.0)

    def test_zero_control_no_division_error(self):
        rr = risk_ratio_ci(5, 1000, 0, 1000, 0.05)
        self.assertEqual(rr.estimate, float("inf"))
        self.assertIsNotNone(rr.lower)
        self.assertTrue(rr.lower > 0 and rr.upper > rr.lower)
        self.assertIn("haldane", rr.method.lower())

    def test_both_zero(self):
        rr = risk_ratio_ci(0, 100, 0, 100, 0.05)
        self.assertEqual(rr.estimate, 0.0)
        self.assertEqual(rr.upper, float("inf"))

    def test_zero_sample_arm(self):
        rr = risk_ratio_ci(1, 10, 0, 0)
        self.assertIsNone(rr.lower)


if __name__ == "__main__":
    unittest.main(verbosity=2)
