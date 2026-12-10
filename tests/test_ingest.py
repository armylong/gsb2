"""输入解析与列识别测试。"""

import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from calcheck.ingest import (  # noqa: E402
    build_alias_map,
    detect_columns,
    iter_jsonl,
    iter_records,
    parse_number,
)


class ParseNumberTest(unittest.TestCase):
    def test_basic_forms(self):
        self.assertEqual(parse_number("123.45"), (123.45, "ok"))
        self.assertEqual(parse_number("1e-6"), (1e-6, "ok"))
        self.assertEqual(parse_number("  -0.001 "), (-0.001, "ok"))
        self.assertEqual(parse_number("1,234.56"), (1234.56, "ok"))
        self.assertEqual(parse_number(3), (3.0, "ok"))

    def test_missing_tokens(self):
        for tok in ("", "NA", "n/a", "null", "None", "缺测", "--", "."):
            v, st = parse_number(tok)
            self.assertIsNone(v)
            self.assertEqual(st, "missing", tok)

    def test_bad_and_nonfinite(self):
        for tok in ("abc", "1.2.3", "inf", "-inf", "1e999"):
            v, st = parse_number(tok)
            self.assertIsNone(v)
            self.assertEqual(st, "bad", tok)

    def test_nan_token_treated_as_missing(self):
        # 导出数据里的 NaN 标记按缺测处理（与 Decimal oracle 口径一致）
        v, st = parse_number("NaN")
        self.assertIsNone(v)
        self.assertEqual(st, "missing")


class HeaderMappingTest(unittest.TestCase):
    def test_chinese_aliases(self):
        header = ["工位号", "上报时间", "基准电压", "读数1", "读数2", "权重", "记录号"]
        idx = detect_columns(header)
        self.assertEqual(header[idx["station"]], "工位号")
        self.assertEqual(header[idx["time"]], "上报时间")
        self.assertEqual(header[idx["base"]], "基准电压")
        self.assertEqual(header[idx["x"]], "读数1")
        self.assertEqual(header[idx["y"]], "读数2")
        self.assertEqual(header[idx["weight"]], "权重")
        self.assertEqual(header[idx["id"]], "记录号")

    def test_override_wins(self):
        amap = build_alias_map({"x": " channel-a "})
        idx = detect_columns(["channel_a", "y"], alias_map=amap)
        self.assertIn("x", idx)

    def test_whitespace_case_insensitive(self):
        idx = detect_columns(["Reading One", "READING-TWO", "Ref Voltage"])
        self.assertIn("x", idx)
        self.assertIn("y", idx)
        self.assertIn("base", idx)


class StreamReaderTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_csv_missing_and_blank(self):
        p = self.dir / "a.csv"
        p.write_text(
            "station,time,baseline,x,y,weight\n"
            "S1,t1,10,10.1,10.2,1\n"
            "\n"
            "S1,t2,10,,10.2,1\n"
            "S1,t3,10,10.3,,2\n",
            encoding="utf-8")
        rows = list(iter_records(str(p)))
        self.assertTrue(any(r.status.get("_blank") == "blank" for r in rows))
        data = [r for r in rows if not r.status.get("_blank")]
        self.assertEqual(data[0].x, 10.1)
        self.assertEqual(data[0].status["x"], "ok")
        self.assertIsNone(data[1].x)
        self.assertEqual(data[1].status["x"], "missing")
        self.assertIsNone(data[2].y)
        self.assertEqual(data[2].status["y"], "missing")
        self.assertEqual(data[2].weight, 2.0)

    def test_jsonl(self):
        p = self.dir / "a.jsonl"
        p.write_text(
            "\n".join([
                json.dumps({"工位": "S9", "时间": "t", "基准电压": 1.0,
                            "读数1": 1.01, "读数2": 1.02, "权重": 3}),
                "{not json",
            ]),
            encoding="utf-8")
        rows = list(iter_jsonl(str(p)))
        self.assertEqual(rows[0].station, "S9")
        self.assertAlmostEqual(rows[0].base, 1.0)
        self.assertEqual(rows[0].weight, 3.0)
        self.assertEqual(rows[1].status.get("_json"), "bad")

    def test_gbk_encoding_fallback(self):
        p = self.dir / "gbk.csv"
        content = "工位,时间,基准,读数1,读数2\nA,t,1,2,3\n"
        p.write_bytes(content.encode("gb18030"))
        rows = list(iter_records(str(p)))
        self.assertEqual(rows[0].station, "A")
        self.assertEqual(rows[0].x, 2.0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
