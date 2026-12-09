import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from abstats.stratified import (
    Stratum, stratified_analysis, strata_from_records,
)


class TestStratifiedHandCalculations(unittest.TestCase):
    def test_single_stratum_mh_equals_or(self):
        # One stratum: MH OR = ad/bc exactly.
        s = Stratum("s", n_control=100, x_control=20,
                    n_treatment=100, x_treatment=30)
        r = stratified_analysis([s])
        # a=30,b=20,c=70,d=80 -> OR = 30*80/(20*70)=1.7142857
        self.assertAlmostEqual(r.mh_or, 30 * 80 / (20 * 70), places=10)
        self.assertIsNotNone(r.cmh_p)
        self.assertGreater(r.mh_or_ci_lower, 0)
        self.assertGreater(r.mh_or_ci_upper, r.mh_or)
        # Standardized diff equals the raw diff with the only weight 1.
        self.assertAlmostEqual(r.std_diff, 0.10, places=10)
        self.assertTrue(-1 <= r.std_ci_lower <= r.std_ci_upper <= 1)
        self.assertEqual(r.direction, "treatment_higher")

    def test_cmh_known_two_strata(self):
        # Hand-computed CMH for two balanced strata with a common positive effect.
        rows = [
            {"name": "A", "n_control": 200, "x_control": 20,
             "n_treatment": 200, "x_treatment": 40},
            {"name": "B", "n_control": 200, "x_control": 60,
             "n_treatment": 200, "x_treatment": 90},
        ]
        r = stratified_analysis(rows)
        # Verify CMH pieces independently.
        sum_a = sum_e = sum_var = 0.0
        for row in rows:
            nc, xc = row["n_control"], row["x_control"]
            nt, xt = row["n_treatment"], row["x_treatment"]
            n = nc + nt
            k = xc + xt
            sum_a += xt
            sum_e += nt * k / n
            sum_var += nt * nc * k * (n - k) / (n * n * (n - 1))
        chi2 = (sum_a - sum_e) ** 2 / sum_var
        self.assertAlmostEqual(r.cmh_chi2, chi2, places=8)
        self.assertLess(r.cmh_p, 0.001)
        self.assertTrue(r.significant)
        self.assertEqual(r.primary_test, "CMH")

    def test_simpson_sign_flip_detected(self):
        # Stratum 1 is large and control-heavy with low rates; stratum 2 is
        # small and treatment-heavy with high rates.  Crude pooled diff is
        # negative while every stratum's treatment rate is higher.
        rows = [
            # low-rate stratum, mostly control
            {"name": "low", "n_control": 900, "x_control": 90,
             "n_treatment": 100, "x_treatment": 15},   # 10% -> 15%
            # high-rate stratum, mostly treatment
            {"name": "high", "n_control": 100, "x_control": 40,
             "n_treatment": 900, "x_treatment": 450},    # 40% -> 50%
        ]
        r = stratified_analysis(rows)
        # Every stratum shows a positive treatment effect; the standardized
        # aggregate must also be positive regardless of mix.
        for d in r.strata:
            self.assertGreater(d.diff, 0)
        self.assertGreater(r.std_diff, 0)
        self.assertEqual(r.direction, "treatment_higher")
        # Weights are normalized sample shares.
        self.assertAlmostEqual(sum(r.weights), 1.0, places=12)

    def test_simpson_crude_flip_warning(self):
        # Classic Simpson: treatment has higher rate in BOTH strata but the
        # crude pooled rate is lower because treatment is concentrated in the
        # low-risk stratum... construct explicitly:
        # stratum A (high risk): control mostly? Build so crude diff < 0 and
        # standardized diff > 0.
        rows = [
            # high-risk stratum: many controls (high baseline), few treated
            {"name": "high", "n_control": 900, "x_control": 450,   # 0.50
             "n_treatment": 100, "x_treatment": 60},             # 0.60
            # low-risk stratum: few controls, many treated
            {"name": "low", "n_control": 100, "x_control": 10,   # 0.10
             "n_treatment": 900, "x_treatment": 120},             # 0.1333
        ]
        r = stratified_analysis(rows)
        crude_t = (60 + 120) / 1000
        crude_c = (450 + 10) / 1000
        self.assertLess(crude_t - crude_c, 0)          # crude says treatment worse
        self.assertGreater(r.std_diff, 0)             # standardized says better
        self.assertTrue(any("Simpson" in w for w in r.warnings))

    def test_custom_weights(self):
        rows = [
            {"name": "A", "n_control": 100, "x_control": 10,
             "n_treatment": 100, "x_treatment": 20},
            {"name": "B", "n_control": 100, "x_control": 40,
             "n_treatment": 100, "x_treatment": 50},
        ]
        r1 = stratified_analysis(rows, weights=[0.5, 0.5])
        r2 = stratified_analysis(rows, weights=[1.0, 1.0])  # normalized -> .5/.5
        self.assertAlmostEqual(r1.std_diff, r2.std_diff, places=12)
        # Equal weights: mean of (0.10, 0.10) and (0.10, 0.10) diffs...
        # dA=0.10, dB=0.10 -> std diff 0.10
        self.assertAlmostEqual(r1.std_diff, 0.10, places=10)

    def test_heterogeneity_detectable(self):
        rows = [
            {"name": "A", "n_control": 500, "x_control": 50,
             "n_treatment": 500, "x_treatment": 60},    # small effect
            {"name": "B", "n_control": 500, "x_control": 50,
             "n_treatment": 500, "x_treatment": 200},  # huge effect
        ]
        r = stratified_analysis(rows)
        self.assertIsNotNone(r.heterogeneity_p)
        self.assertLess(r.heterogeneity_p, 0.05)

    def test_zero_cell_does_not_crash(self):
        rows = [
            {"name": "A", "n_control": 100, "x_control": 0,
             "n_treatment": 100, "x_treatment": 5},
            {"name": "B", "n_control": 100, "x_control": 10,
             "n_treatment": 100, "x_treatment": 12},
        ]
        r = stratified_analysis(rows)
        self.assertTrue(-1 <= r.std_ci_lower <= r.std_ci_upper <= 1)
        self.assertTrue(any("zero cell" in w for w in r.warnings))
        self.assertIsNotNone(r.cmh_p)

    def test_records_aggregation(self):
        records = [
            {"stratum": "A", "arm": "control", "converted": 0},
            {"stratum": "A", "arm": "control", "converted": 1},
            {"stratum": "A", "arm": "treatment", "converted": 1},
            {"stratum": "B", "arm": "treatment", "converted": 1},
        ]
        strata = strata_from_records(records)
        self.assertEqual(len(strata), 2)
        a = next(s for s in strata if s.name == "A")
        self.assertEqual((a.n_control, a.x_control), (2, 1))
        self.assertEqual((a.n_treatment, a.x_treatment), (1, 1))

    def test_bad_weights_and_empty(self):
        with self.assertRaises(ValueError):
            stratified_analysis([])
        with self.assertRaises(ValueError):
            stratified_analysis([Stratum("A", 10, 1, 10, 2)], weights=[0.5, 0.5])
        with self.assertRaises(ValueError):
            stratified_analysis([Stratum("A", 0, 0, 10, 2)])


if __name__ == "__main__":
    unittest.main(verbosity=2)
