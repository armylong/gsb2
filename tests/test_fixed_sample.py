"""固定小样 samples/fixed_small.csv 的人工核对锚点 + Decimal 对照。"""

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "benchmarks"))

from calcheck.analyze import analyze_file, finalize_report  # noqa: E402
import bench_2m  # noqa: E402

SAMPLE = ROOT / "samples" / "fixed_small.csv"


class FixedSampleTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.state = analyze_file(str(SAMPLE))
        cls.rep = finalize_report(cls.state)
        cls.ref = bench_2m.decimal_reference(SAMPLE)

    def test_counts_match_hand_design(self):
        c = self.rep["counts"]
        self.assertEqual(c["data_rows"], 16)
        self.assertEqual(c["paired_complete"], 14)
        self.assertEqual(c["valid_records"], 14)
        self.assertEqual(c["baseline_present"], 15)
        self.assertEqual(c["relative_records"], 13)
        self.assertEqual(c["missing_x"], 1)
        self.assertEqual(c["missing_y"], 1)
        self.assertEqual(c["missing_base"], 1)
        self.assertEqual(c["duplicate_extra"], 1)
        self.assertEqual(c["weight_invalid"], 0)

    def test_hand_computed_relative_means(self):
        # 13 条相对记录、权重和 17；Σw u = 0.145，Σw v = 0.095
        rx = self.rep["errors"]["relative_x"]
        ry = self.rep["errors"]["relative_y"]
        self.assertAlmostEqual(rx["bias"], 0.145 / 17, places=12)
        self.assertAlmostEqual(ry["bias"], 0.095 / 17, places=12)

    def test_matches_decimal_high_precision(self):
        def close(tool_val, ref_dec, tol=1e-9):
            if ref_dec is None:
                self.assertIsNone(tool_val)
                return
            self.assertIsNotNone(tool_val)
            rv = float(ref_dec)
            denom = max(abs(rv), 1e-12)
            self.assertLessEqual(abs(tool_val - rv) / denom, tol,
                                 f"tool={tool_val} ref={rv}")

        cor = self.rep["correlation"]
        close(cor["raw_readings"]["r"], self.ref["r_raw"])
        close(cor["absolute_deviation"]["r"], self.ref["r_abs_dev"])
        close(cor["relative_deviation"]["r"], self.ref["r_relative"])
        close(self.rep["errors"]["relative_x"]["bias"], self.ref["rel_x_bias"])
        close(self.rep["errors"]["relative_x"]["rmse"], self.ref["rel_x_rmse"])
        close(self.rep["errors"]["relative_y"]["rmse"], self.ref["rel_y_rmse"])
        close(self.rep["weights"]["ess"], self.ref["ess"])
        close(self.rep["weights"]["max_share"], self.ref["max_weight_share"])

    def test_station_invariance_constant_baseline(self):
        # 工位内基准恒定 -> 绝对偏差相关 == 相对偏差相关（只差正的常数尺度）
        for st in self.rep["stations"]:
            r_dev = st["correlation"]["absolute_deviation"]["r"]
            r_rel = st["correlation"]["relative_deviation"]["r"]
            if r_dev is not None and r_rel is not None:
                self.assertAlmostEqual(r_dev, r_rel, places=12, msg=st["station"])

    def test_extreme_tiny_fixture_flag(self):
        p = ROOT / "samples" / "extreme_weights_tiny.csv"
        rep = finalize_report(analyze_file(str(p)))
        self.assertEqual(rep["dominance"]["level"], "critical")
        self.assertGreater(rep["dominance"]["max_share"], 0.999999)
        self.assertEqual(rep["dominance"]["max_record_id"], "BIG-ONE")


if __name__ == "__main__":
    unittest.main(verbosity=2)
