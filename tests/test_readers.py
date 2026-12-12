"""真实车间导出表头（带单位后缀 / 中文别名）与 JSONL 记录的读取测试。"""

import json
import shutil
import tempfile
import unittest
from pathlib import Path

from powder_audit.pipeline import analyze_path


class TestFlexibleReaders(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="pa_reader_"))

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_csv_with_unit_suffixed_chinese_headers(self):
        d = self.tmp / "ds" / "reports"
        d.mkdir(parents=True)
        # 故意使用带单位 / 括号的车间表头；刻度列仍为整数 tick。
        (d / "shift.csv").write_text(
            "车号,配方号,班次,班报号,称重时间,湿度(%),温度(°C),"
            "配料秤读数(kg),落料秤读数(kg)\n"
            "C1,R001,早班,BR1,20260101080000,4520,25123,500123,501200\n"
            "C2,R001,早班,BR1,20260101080100,4600,25200,500200,501400\n"
            "C3,R001,早班,BR1,20260101080200,4480,24990,500050,501100\n",
            encoding="utf-8",
        )
        # 无 recipes.json：配方表不启用，R001 可直接分组。
        report = analyze_path(self.tmp / "ds")
        self.assertEqual(report["counts"]["rows_read"], 3)
        self.assertEqual(report["counts"]["valid"], 3)
        r = report["by_recipe"]["R001"]
        self.assertEqual(r["n_valid"], 3)
        # (500123 + 500200 + 500050) / 3 = 1500373/3
        self.assertEqual(r["channels"]["reading_a"]["mean_exact"], "1500373/3")
        sp = r["relationships"]["scale_pair_after_temperature"]
        self.assertIn(sp["verdict"], ("positive", "negative", "undecidable"))

    def test_jsonl_with_chinese_keys(self):
        d = self.tmp / "jsonlds"
        (d / "reports").mkdir(parents=True)
        rows = [
            {"编号": "J1", "配方": "R7", "班次": "夜班", "班报": "BRJ",
             "时间": "20260101200000", "湿度": 4500, "温度": 25000,
             "配料秤读数": 500000, "落料秤读数": 500100},
            {"编号": "J2", "配方": "R7", "班次": "夜班", "班报": "BRJ",
             "时间": "20260101200100", "湿度": 4600, "温度": 25100,
             "配料秤读数": 500200, "落料秤读数": 500300},
        ]
        (d / "reports" / "shift.jsonl").write_text(
            "\n".join(json.dumps(r, ensure_ascii=False) for r in rows), encoding="utf-8")
        report = analyze_path(d)
        self.assertEqual(report["counts"]["valid"], 2)
        self.assertIn("R7", report["by_recipe"])
        self.assertEqual(report["by_shift"]["夜班"]["n_valid"], 2)


if __name__ == "__main__":
    unittest.main()
