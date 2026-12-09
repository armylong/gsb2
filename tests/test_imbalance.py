import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from abstats.imbalance import check_allocation, check_split_ratio


class TestAllocation(unittest.TestCase):
    def test_balanced_equal_split(self):
        r = check_split_ratio(5000, 5000, 0.5, alpha=0.001)
        self.assertFalse(r.srm_detected)
        self.assertGreater(r.p_value, 0.001)
        self.assertAlmostEqual(r.chi2, 0.0, places=9)
        self.assertEqual(r.df, 1)
        self.assertEqual(len(r.arms), 2)

    def test_detects_severe_mismatch(self):
        r = check_split_ratio(9000, 1000, 0.5, alpha=0.001)
        self.assertTrue(r.srm_detected)
        self.assertLess(r.p_value, 0.001)
        self.assertIsNotNone(r.binomial_p)
        self.assertLess(r.binomial_p, 1e-50)
        # Largest residual arm is control.
        worst = max(r.arms, key=lambda a: abs(a.standardized_residual))
        self.assertEqual(worst.name, "control")

    def test_matches_design_ratio(self):
        # 9:1 design and 9000:1000 observed -> no SRM.
        r = check_split_ratio(9000, 1000, expected_control_share=0.9, alpha=0.001)
        self.assertFalse(r.srm_detected)
        self.assertAlmostEqual(r.chi2, 0.0, places=6)

    def test_three_arm_chi_square(self):
        r = check_allocation({"a": 333, "b": 333, "c": 334})
        self.assertEqual(r.df, 2)
        self.assertFalse(r.srm_detected)
        self.assertAlmostEqual(r.total, 1000)
        props = check_allocation([100, 200, 300], expected_proportions=[1, 2, 3])
        self.assertFalse(props.srm_detected)
        self.assertAlmostEqual(props.chi2, 0.0, places=6)

    def test_sequence_input_and_normalization(self):
        r = check_allocation([50, 50], expected_proportions=[1, 1])
        self.assertEqual([a.name for a in r.arms], ["arm_0", "arm_1"])
        r2 = check_allocation([10, 20], expected_proportions=[1, 2])
        self.assertFalse(r2.srm_detected)

    def test_empty_total(self):
        r = check_allocation({"a": 0, "b": 0})
        self.assertFalse(r.srm_detected)
        self.assertEqual(r.p_value, 1.0)

    def test_bad_arguments(self):
        with self.assertRaises(ValueError):
            check_allocation([1])
        with self.assertRaises(ValueError):
            check_allocation([10, 20], expected_proportions=[0.5, 0.5, 0.5])
        with self.assertRaises(ValueError):
            check_allocation([10, 20], expected_proportions=[0.0, 1.0])
        with self.assertRaises(ValueError):
            check_split_ratio(10, 20, expected_control_share=1.5)
        with self.assertRaises(ValueError):
            check_allocation([10, 20], alpha=1.5)

    def test_report_json_serializable(self):
        import json
        r = check_allocation({"control": 900, "treatment": 100})
        json.dumps(r.to_dict(), allow_nan=False)


if __name__ == "__main__":
    unittest.main(verbosity=2)
