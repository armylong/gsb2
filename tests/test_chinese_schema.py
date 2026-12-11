import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from falseaudit.engine import analyze_files  # noqa: E402


class TestChineseHeaders(unittest.TestCase):
    def test_chinese_headers_and_verdicts(self):
        with tempfile.TemporaryDirectory() as td:
            def w(name, header, rows):
                p = os.path.join(td, name)
                with open(p, "w", encoding="utf-8", newline="") as fh:
                    import csv
                    wr = csv.writer(fh)
                    wr.writerow(header)
                    wr.writerows(rows)
                return p

            paths = {
                "shifts": w("shifts.csv", ["班次", "开始时间", "结束时间"],
                            [["白班", 0, 1000]]),
                "running": w("running.csv", ["工位编号", "开始时间", "结束时间"],
                             [["S1", 0, 1000]]),
                "conditions": w("conditions.csv",
                                ["工位编号", "开始时间", "结束时间", "工况"],
                                [["S1", 0, 1000, "正常工况"]]),
                "alarms": w("alarms.csv",
                            ["报警编号", "工位编号", "开始时间", "结束时间"],
                            [["A1", "S1", 100, 200],
                             ["A2", "S1", 300, 360]]),
                "rounds": w("rounds.csv",
                            ["轮次", "班次", "工位编号", "范围开始", "范围结束", "抽查几率"],
                            [["R1", "白班", "S1", 0, 1000, 0.5]]),
                "segments": w("segments.csv",
                              ["抽查段id", "轮次", "工位编号", "开始时间", "结束时间"],
                              [["G1", "R1", "S1", 90, 370]]),
                "reviews": w("reviews.csv",
                            ["抽查段id", "报警编号", "复核员", "判定"],
                            [["G1", "A1", "复核员甲", "误报"],
                             ["G1", "A2", "复核员甲", "误报"],
                             ["G1", "A2", "复核员乙", "真报"]]),
            }
            r = analyze_files(paths)
            line = r["line"]
            # A1: 100/0.5=200; A2 分歧软标签 .5: 60*.5/.5=60 -> 合计 260
            self.assertAlmostEqual(line["false_duration_hat_seconds"], 260.0, places=6)
            self.assertAlmostEqual(line["false_time_rate"], 0.26, places=9)
            self.assertEqual(line["dispute_alarm_count"], 1)
            self.assertAlmostEqual(line["dispute_seconds"], 60.0)
            # 中文班次名原样保留
            self.assertEqual(r["shifts"][0]["shift_id"], "白班")
            # 中文工况名进入分层
            self.assertTrue(any(c["condition"] == "正常工况" for c in r["conditions"]))


if __name__ == "__main__":
    unittest.main()
