import csv
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from support import run_curated, shift_row, cell_row  # noqa: E402

EXPECTED_LINE_FDUR = 520.0
EXPECTED_LINE_T = 169200.0
EXPECTED_LINE_RATE = 520.0 / 169200.0


class TestCuratedHandCalc(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.out = os.path.join(cls.tmp.name, "report")
        cls.report = run_curated(outdir=cls.out)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_line_totals_match_paper_calculation(self):
        line = self.report["line"]
        self.assertAlmostEqual(line["production_seconds"], EXPECTED_LINE_T, places=6)
        self.assertAlmostEqual(line["false_duration_hat_seconds"], EXPECTED_LINE_FDUR, places=6)
        self.assertAlmostEqual(line["false_time_rate"], EXPECTED_LINE_RATE, places=12)
        ci = line["false_time_rate_ci95"]
        # 手工方差 V=12200: se=sqrt(12200)/169200
        import math
        se = math.sqrt(12200.0) / 169200.0
        self.assertAlmostEqual(ci["se"], se, delta=1e-12)
        self.assertAlmostEqual(ci["low"], max(0, EXPECTED_LINE_RATE - 1.959964 * se), delta=1e-9)
        self.assertAlmostEqual(ci["high"], min(1, EXPECTED_LINE_RATE + 1.959964 * se), delta=1e-9)
        # demo 打印过的区间
        self.assertAlmostEqual(ci["low"] * 100, 0.1794, delta=0.001)
        self.assertAlmostEqual(ci["high"] * 100, 0.4353, delta=0.001)

    def test_shift_totals(self):
        d1 = shift_row(self.report, "D1")
        n1 = shift_row(self.report, "N1")
        self.assertAlmostEqual(d1["production_seconds"], 86400)
        self.assertAlmostEqual(d1["false_duration_hat_seconds"], 310)
        self.assertAlmostEqual(n1["production_seconds"], 82800)
        self.assertAlmostEqual(n1["false_duration_hat_seconds"], 210)
        self.assertEqual(d1["dispute_count"], 2)
        self.assertAlmostEqual(d1["dispute_seconds"], 90)
        self.assertEqual(n1["dispute_count"], 0)

    def test_overlap_coverage_q_and_single_count(self):
        # A001/A002 被 R1+R4 两轮覆盖, q=1-(1-.5)^2=.75; 每条报警只计一次
        audit_path = os.path.join(self.out, "audit_alarm_weights.csv")
        with open(audit_path, encoding="utf-8") as fh:
            rows = {r["alarm_id"]: r for r in csv.DictReader(fh)}
        self.assertAlmostEqual(float(rows["A001"]["coverage_q"]), 0.75)
        self.assertAlmostEqual(float(rows["A001"]["soft_false_label"]), 1.0)
        self.assertAlmostEqual(float(rows["A001"]["false_duration_hat_seconds"]), 80.0)
        self.assertAlmostEqual(float(rows["A002"]["coverage_q"]), 0.75)
        self.assertAlmostEqual(float(rows["A002"]["soft_false_label"]), 0.5)
        self.assertAlmostEqual(float(rows["A002"]["false_duration_hat_seconds"]), 20.0)
        # A009 单轮 p=.5 -> 60/0.5=120
        self.assertAlmostEqual(float(rows["A009"]["false_duration_hat_seconds"]), 120.0)
        # A008 p=.2 但判真 -> 0
        self.assertAlmostEqual(float(rows["A008"]["false_duration_hat_seconds"]), 0.0)

    def test_dispute_file_is_checkable(self):
        p = os.path.join(self.out, "disputes.csv")
        with open(p, encoding="utf-8") as fh:
            rows = list(csv.DictReader(fh))
        self.assertEqual([r["alarm_id"] for r in rows], ["A002", "A004"])
        by = {r["alarm_id"]: r for r in rows}
        self.assertAlmostEqual(float(by["A002"]["disputed_seconds"]), 30)
        self.assertIn("RV1:true", by["A002"]["verdicts"])
        self.assertIn("RV2:false", by["A002"]["verdicts"])
        self.assertEqual(by["A002"]["segments"], "G101;G401")
        self.assertAlmostEqual(float(by["A004"]["disputed_seconds"]), 60)
        self.assertIn("RV3:false", by["A004"]["verdicts"])
        self.assertIn("RV4:true", by["A004"]["verdicts"])
        self.assertEqual(self.report["disputes"]["count"], 2)
        self.assertAlmostEqual(self.report["disputes"]["seconds"], 90)

    def test_unsampled_and_not_observed_conditions_flagged(self):
        gaps = {(g["shift_id"], g["station_id"], g["condition"]): g
                for g in self.report["coverage_gaps"]}
        # S3 夜班完全没有轮次 -> 设计外不可估计
        g = gaps[("N1", "S3", "正常工况")]
        self.assertAlmostEqual(g["production_seconds"], 25200)
        self.assertEqual(g["alarm_count"], 1)
        self.assertAlmostEqual(g["alarm_seconds"], 50)
        c = cell_row(self.report, "N1", "S3", "正常工况")
        self.assertEqual(c["status"], "unsampled")
        self.assertIsNone(c["false_time_rate"])
        self.assertIsNone(c["false_time_rate_ci95"])
        self.assertAlmostEqual(c["identification_rate_high"], 50 / 25200)
        # S3 白班换型工况在轮次范围内但本轮没抽到该工况的段 -> not_observed
        c2 = cell_row(self.report, "D1", "S3", "换型稀少")
        self.assertEqual(c2["status"], "not_observed")
        self.assertAlmostEqual(c2["identification_rate_high"], 40 / 3600)
        # 全线识别界包含未覆盖的 A011 50s (A007 的 40s 属设计内 q=.2 不计入设计外界)
        ib = self.report["line"]["identification_bounds"]
        self.assertAlmostEqual(ib["uncovered_alarm_seconds"], 50)
        self.assertAlmostEqual(ib["false_time_rate_upper"], (520 + 50) / 169200)

    def test_zero_false_cell_keeps_positive_precision_bound(self):
        c = cell_row(self.report, "D1", "S3", "正常工况")
        self.assertEqual(c["status"], "zero_false_evidence")
        self.assertEqual(c["false_duration_hat_seconds"], 0.0)
        wlo, whi = c["review_wilson95"]
        self.assertIsNotNone(whi)
        self.assertGreater(whi, 0.7)  # 只有 1 条复核且全真, 不能给精确零

    def test_outputs_written(self):
        for name in ("report.json",):
            pass  # report.json 由 CLI 层写; engine 写三张 CSV
        for fname in ("disputes.csv", "strata.csv", "audit_alarm_weights.csv"):
            self.assertTrue(os.path.exists(os.path.join(self.out, fname)), fname)


if __name__ == "__main__":
    unittest.main()
