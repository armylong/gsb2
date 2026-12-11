import unittest

from falseaudit.engine import analyze_tables


class TestUnsampledConditions(unittest.TestCase):
    def test_design_uncovered_station_is_flagged_not_zero(self):
        tables = {
            "shifts": [{"shift_id": "ALL", "start": 0, "end": 1000}],
            "running": [
                {"station_id": "S1", "start": 0, "end": 1000},
                {"station_id": "S2", "start": 0, "end": 1000},
            ],
            "conditions": [],
            "alarms": [
                {"alarm_id": "A1", "station_id": "S1", "start": 100, "end": 200},   # d100 误报
                {"alarm_id": "A2", "station_id": "S2", "start": 300, "end": 500},   # d200 从未被抽
            ],
            "rounds": [
                {"round_id": "R1", "shift_id": "ALL", "station_id": "S1",
                 "scope_start": 0, "scope_end": 1000, "probability": 0.5},
            ],
            "segments": [
                {"segment_id": "G1", "round_id": "R1", "station_id": "S1",
                 "start": 90, "end": 210},
            ],
            "reviews": [
                {"segment_id": "G1", "alarm_id": "A1", "reviewer_id": "RV1", "verdict": 1},
            ],
        }
        r = analyze_tables(tables)
        line = r["line"]
        # S1: 100/.5 = 200; 全线生产时间 = 两工位各 1000 = 2000
        self.assertAlmostEqual(line["false_duration_hat_seconds"], 200.0)
        self.assertAlmostEqual(line["production_seconds"], 2000.0)
        self.assertAlmostEqual(line["false_time_rate"], 0.1)
        ib = line["identification_bounds"]
        # S2 设计外, 其 200s 报警时长是未知量 -> 上界 (200+200)/2000 = .2
        self.assertAlmostEqual(ib["uncovered_alarm_seconds"], 200.0)
        self.assertAlmostEqual(ib["false_time_rate_upper"], 0.2)
        gaps = r["coverage_gaps"]
        self.assertTrue(any(g["station_id"] == "S2" and g["reason"].startswith("该(班次")
                            for g in gaps))
        cell_s2 = [c for c in r["condition_cells"] if c["station_id"] == "S2"][0]
        self.assertEqual(cell_s2["status"], "unsampled")
        self.assertIsNone(cell_s2["false_time_rate"])
        self.assertIsNone(cell_s2["false_time_rate_ci95"])
        # 工况汇总里也能看到未覆盖
        cond = [c for c in r["conditions"] if c["condition"] == "未标注工况"][0]
        self.assertIn(cond["status"], ("partial_coverage", "unsampled"))

    def test_rare_condition_zero_false_sample_gets_positive_bound(self):
        tables = {
            "shifts": [{"shift_id": "ALL", "start": 0, "end": 1000}],
            "running": [{"station_id": "S1", "start": 0, "end": 1000}],
            "conditions": [
                {"station_id": "S1", "start": 0, "end": 900, "condition": "正常工况"},
                {"station_id": "S1", "start": 900, "end": 1000, "condition": "换型稀少"},
            ],
            "alarms": [
                {"alarm_id": "A1", "station_id": "S1", "start": 100, "end": 110},  # 正常, 判真
            ],
            "rounds": [
                {"round_id": "R1", "shift_id": "ALL", "station_id": "S1",
                 "scope_start": 0, "scope_end": 1000, "probability": 0.5},
            ],
            "segments": [
                {"segment_id": "G1", "round_id": "R1", "station_id": "S1",
                 "start": 90, "end": 120},
            ],
            "reviews": [
                {"segment_id": "G1", "alarm_id": "A1", "reviewer_id": "RV1", "verdict": 0},
            ],
        }
        r = analyze_tables(tables)
        rare = [c for c in r["condition_cells"] if c["condition"] == "换型稀少"][0]
        # 换型工况有生产时间 100s 但连报警都没有/没抽到 -> not_observed, 不给 0 的结论
        self.assertEqual(rare["status"], "not_observed")
        self.assertAlmostEqual(rare["identification_rate_high"], 0.0)  # 无报警 = 误报时长上限 0
        normal = [c for c in r["condition_cells"] if c["condition"] == "正常工况"][0]
        self.assertEqual(normal["status"], "zero_false_evidence")
        self.assertEqual(normal["false_time_rate"], 0.0)
        wlo, whi = normal["review_wilson95"]
        self.assertGreater(whi, 0.7)  # 一条样本全真, 上界仍很大
        # 全线点估计为 0 但区间上界为正 (簇方差退化时 Wilson 精度界可核对)
        self.assertEqual(r["line"]["false_duration_hat_seconds"], 0.0)

    def test_no_reviews_at_all_does_not_crash_and_flags_everything(self):
        tables = {
            "shifts": [{"shift_id": "ALL", "start": 0, "end": 100}],
            "running": [{"station_id": "S1", "start": 0, "end": 100}],
            "conditions": [],
            "alarms": [{"alarm_id": "A1", "station_id": "S1", "start": 10, "end": 20}],
            "rounds": [],
            "segments": [],
            "reviews": [],
        }
        r = analyze_tables(tables)
        self.assertEqual(r["line"]["reviewed_alarm_count"], 0)
        self.assertIsNone(r["line"]["false_time_rate_ci95"])
        self.assertTrue(r["coverage_gaps"])


if __name__ == "__main__":
    unittest.main()
