import unittest

from falseaudit.engine import analyze_tables


def _tables(alarms, rounds, segments, reviews, *, shifts=None, running=None, conditions=None):
    return {
        "shifts": shifts or [{"shift_id": "ALL", "start": 0, "end": 1000}],
        "running": running or [{"station_id": "S1", "start": 0, "end": 1000}],
        "conditions": conditions or [],
        "alarms": alarms,
        "rounds": rounds,
        "segments": segments,
        "reviews": reviews,
    }


class TestOverlapDedupAndDispute(unittest.TestCase):
    def test_same_alarm_two_rounds_two_reviewers_counted_once(self):
        tables = _tables(
            alarms=[{"alarm_id": "A1", "station_id": "S1", "start": 100, "end": 200}],
            rounds=[
                {"round_id": "R1", "shift_id": "ALL", "station_id": "S1",
                 "scope_start": 0, "scope_end": 1000, "probability": 0.5},
                {"round_id": "R2", "shift_id": "ALL", "station_id": "S1",
                 "scope_start": 0, "scope_end": 1000, "probability": 0.5},
            ],
            segments=[
                {"segment_id": "G1", "round_id": "R1", "station_id": "S1",
                 "start": 90, "end": 210},
                {"segment_id": "G2", "round_id": "R2", "station_id": "S1",
                 "start": 90, "end": 210},
            ],
            reviews=[
                {"segment_id": "G1", "alarm_id": "A1", "reviewer_id": "RV1", "verdict": 1},
                {"segment_id": "G2", "alarm_id": "A1", "reviewer_id": "RV2", "verdict": 1},
            ],
        )
        r = analyze_tables(tables)
        line = r["line"]
        # q = 1-(1-.5)^2 = .75; 60? 不, d=100 -> 100/.75
        self.assertAlmostEqual(line["false_duration_hat_seconds"], 100 / 0.75, places=6)
        self.assertAlmostEqual(line["production_seconds"], 1000)
        self.assertEqual(line["dispute_alarm_count"], 0)
        # 审计表只有一条报警记录, 没有按两个复核员累计两份
        self.assertEqual(line["reviewed_alarm_count"], 1)

    def test_cross_round_dispute_soft_label_and_dispute_amount(self):
        tables = _tables(
            alarms=[{"alarm_id": "A1", "station_id": "S1", "start": 100, "end": 200}],
            rounds=[
                {"round_id": "R1", "shift_id": "ALL", "station_id": "S1",
                 "scope_start": 0, "scope_end": 1000, "probability": 0.5},
                {"round_id": "R2", "shift_id": "ALL", "station_id": "S1",
                 "scope_start": 0, "scope_end": 1000, "probability": 0.5},
            ],
            segments=[
                {"segment_id": "G1", "round_id": "R1", "station_id": "S1",
                 "start": 90, "end": 210},
                {"segment_id": "G2", "round_id": "R2", "station_id": "S1",
                 "start": 90, "end": 210},
            ],
            reviews=[
                {"segment_id": "G1", "alarm_id": "A1", "reviewer_id": "RV1", "verdict": 1},
                {"segment_id": "G2", "alarm_id": "A1", "reviewer_id": "RV2", "verdict": 0},
            ],
        )
        r = analyze_tables(tables)
        line = r["line"]
        # 软标签 0.5 -> 50/.75 = 66.6667; 争议量 = 整段 100 秒 (只列一次)
        self.assertAlmostEqual(line["false_duration_hat_seconds"], 50 / 0.75, places=6)
        self.assertEqual(line["dispute_alarm_count"], 1)
        self.assertAlmostEqual(line["dispute_seconds"], 100)
        self.assertEqual(r["disputes"]["count"], 1)

    def test_double_review_same_segment_no_double_production_time(self):
        # 同一段被两个复核员看到且意见相反: 不能把两份判定时长累加
        tables = _tables(
            alarms=[{"alarm_id": "A1", "station_id": "S1", "start": 0, "end": 100}],
            rounds=[{"round_id": "R1", "shift_id": "ALL", "station_id": "S1",
                     "scope_start": 0, "scope_end": 1000, "probability": 1.0}],
            segments=[{"segment_id": "G1", "round_id": "R1", "station_id": "S1",
                       "start": 0, "end": 100}],
            reviews=[
                {"segment_id": "G1", "alarm_id": "A1", "reviewer_id": "RV1", "verdict": 1},
                {"segment_id": "G1", "alarm_id": "A1", "reviewer_id": "RV2", "verdict": 0},
            ],
        )
        r = analyze_tables(tables)
        self.assertAlmostEqual(r["line"]["false_duration_hat_seconds"], 50.0, places=6)
        self.assertAlmostEqual(r["line"]["dispute_seconds"], 100.0)
        # 分母仍是实际生产时间 1000, 不是 2000 (两个人看同一段)
        self.assertAlmostEqual(r["line"]["production_seconds"], 1000)

    def test_agreed_double_review_counts_one_alarm_once(self):
        tables = _tables(
            alarms=[{"alarm_id": "A1", "station_id": "S1", "start": 0, "end": 100}],
            rounds=[{"round_id": "R1", "shift_id": "ALL", "station_id": "S1",
                     "scope_start": 0, "scope_end": 1000, "probability": 1.0}],
            segments=[{"segment_id": "G1", "round_id": "R1", "station_id": "S1",
                       "start": 0, "end": 100}],
            reviews=[
                {"segment_id": "G1", "alarm_id": "A1", "reviewer_id": "RV1", "verdict": 1},
                {"segment_id": "G1", "alarm_id": "A1", "reviewer_id": "RV2", "verdict": 1},
                # 同一复核员补报一次 -> 去重
                {"segment_id": "G1", "alarm_id": "A1", "reviewer_id": "RV1", "verdict": 1},
            ],
        )
        r = analyze_tables(tables)
        self.assertAlmostEqual(r["line"]["false_duration_hat_seconds"], 100.0)
        self.assertEqual(r["line"]["dispute_alarm_count"], 0)
        self.assertTrue(any("去重" in w for w in r["meta"]["warnings"]))

    def test_expired_p1_short_channel_does_not_corrupt_q(self):
        # 回归: p=1 的短范围通道在报警时刻已过期, 剩余 p=.5 长通道的 q 必须仍是 .5
        tables = _tables(
            shifts=[{"shift_id": "ALL", "start": 0, "end": 200}],
            running=[{"station_id": "S1", "start": 0, "end": 200}],
            alarms=[{"alarm_id": "A1", "station_id": "S1", "start": 150, "end": 170}],
            rounds=[
                {"round_id": "RA", "shift_id": "ALL", "station_id": "S1",
                 "scope_start": 0, "scope_end": 200, "probability": 0.5},
                {"round_id": "RB", "shift_id": "ALL", "station_id": "S1",
                 "scope_start": 50, "scope_end": 100, "probability": 1.0},
            ],
            segments=[
                {"segment_id": "G1", "round_id": "RA", "station_id": "S1",
                 "start": 140, "end": 170},
                {"segment_id": "G2", "round_id": "RB", "station_id": "S1",
                 "start": 50, "end": 100},
            ],
            reviews=[
                {"segment_id": "G1", "alarm_id": "A1", "reviewer_id": "RV1", "verdict": 1},
            ],
        )
        r = analyze_tables(tables)
        # q=.5 -> 20/.5=40; 若被过期 p=1 通道污染成 q=1 则只会得到 20
        self.assertAlmostEqual(r["line"]["false_duration_hat_seconds"], 40.0, places=6)

    def test_segment_only_mode_with_probability(self):
        # 没有 rounds.csv: 段自带 probability, 通道即段范围
        tables = _tables(
            alarms=[{"alarm_id": "A1", "station_id": "S1", "start": 100, "end": 160}],
            rounds=[],
            segments=[{"segment_id": "G1", "round_id": "", "station_id": "S1",
                       "start": 90, "end": 200, "probability": 0.25}],
            reviews=[{"segment_id": "G1", "alarm_id": "A1",
                      "reviewer_id": "RV1", "verdict": 1}],
        )
        r = analyze_tables(tables)
        # q=.25 -> 60/.25=240
        self.assertAlmostEqual(r["line"]["false_duration_hat_seconds"], 240.0, places=6)


if __name__ == "__main__":
    unittest.main()
