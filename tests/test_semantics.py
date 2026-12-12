"""口径测试：记录校验、同一试片重复测量合并、到上限才停的删失语义。"""

import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from cabletest.collector import Collector
from cabletest.records import RecordError, make_record, parse_censored


class TestRecordParsing(unittest.TestCase):
    def test_unit_conversion(self):
        r = make_record("A", "b1", "1", 20000.0, False, 1.0, unit="V")
        self.assertAlmostEqual(r.value, 20.0)  # canonical kV
        r = make_record("A", "b1", "1", 0.02, False, 1.0, unit="MV")
        self.assertAlmostEqual(r.value, 20.0)

    def test_offset_subtracted_before_scaling(self):
        # 零点偏移以读数原始单位给出：先减偏移再乘因子
        r = make_record("A", "b1", "1", 20100.0, False, 1.0, unit="V", offset=100.0)
        self.assertAlmostEqual(r.value, 20.0)

    def test_censored_tokens(self):
        for tok in ("1", "true", "yes", "上限", "censored"):
            self.assertTrue(parse_censored(tok))
        for tok in ("0", "false", "no", "击穿", "event"):
            self.assertFalse(parse_censored(tok))
        with self.assertRaises(ValueError):
            parse_censored("maybe")

    def test_validation(self):
        with self.assertRaises(RecordError):
            make_record("A", "b", "1", 1.0, False, 0.0)  # 权重必须为正
        with self.assertRaises(RecordError):
            make_record("A", "b", "1", 1.0, False, 1.0, unit="英尺")
        with self.assertRaises(RecordError):
            make_record("", "b", "1", 1.0, False, 1.0)


def _collect(recs):
    c = Collector()
    for r in recs:
        c.add(r)
    return c.finalize()


class TestDedup(unittest.TestCase):
    def test_event_min_wins(self):
        # 同一试片两次击穿记录：取最小击穿值
        groups = _collect([
            make_record("A", "b1", "1", 21.0, False, 1.0, specimen="s1"),
            make_record("A", "b1", "1", 19.5, False, 0.5, specimen="s1"),
        ])
        g = groups[("A", "1")]
        self.assertEqual(g.n, 1)
        self.assertAlmostEqual(g.values[0], 19.5)
        self.assertEqual(g.censored[0], 0)
        self.assertAlmostEqual(g.weights[0], 1.0)  # 权重取最大

    def test_all_censored_takes_max(self):
        # 全部到上限停机：取最大停机值，仍为删失
        groups = _collect([
            make_record("A", "b1", "1", 25.0, True, 1.0, specimen="s1"),
            make_record("A", "b1", "1", 28.0, True, 2.0, specimen="s1"),
        ])
        g = groups[("A", "1")]
        self.assertEqual(g.n, 1)
        self.assertAlmostEqual(g.values[0], 28.0)
        self.assertEqual(g.censored[0], 1)
        self.assertAlmostEqual(g.weights[0], 2.0)

    def test_event_beats_censoring(self):
        # 一击穿一停机：以击穿记录为准
        groups = _collect([
            make_record("A", "b1", "1", 30.0, True, 1.0, specimen="s1"),
            make_record("A", "b1", "1", 22.0, False, 1.0, specimen="s1"),
        ])
        g = groups[("A", "1")]
        self.assertEqual(g.n, 1)
        self.assertAlmostEqual(g.values[0], 22.0)
        self.assertEqual(g.censored[0], 0)

    def test_dedup_key_scope(self):
        # 不同批次/等级/厂商的同编号试片不合并
        groups = _collect([
            make_record("A", "b1", "1", 20.0, False, 1.0, specimen="s1"),
            make_record("A", "b2", "1", 21.0, False, 1.0, specimen="s1"),
            make_record("A", "b1", "2", 22.0, False, 1.0, specimen="s1"),
            make_record("B", "b1", "1", 23.0, False, 1.0, specimen="s1"),
        ])
        self.assertEqual(groups[("A", "1")].n, 2)
        self.assertEqual(groups[("A", "2")].n, 1)
        self.assertEqual(groups[("B", "1")].n, 1)

    def test_no_specimen_means_unique(self):
        groups = _collect([
            make_record("A", "b1", "1", 20.0, False, 1.0),
            make_record("A", "b1", "1", 20.0, False, 1.0),
        ])
        self.assertEqual(groups[("A", "1")].n, 2)

    def test_idempotent_reimport(self):
        # 分次导出再合并 / 重复导入同一文件：结果不变（幂等）
        recs = [
            make_record("A", "b1", "1", 21.0, False, 1.0, specimen="s1"),
            make_record("A", "b1", "1", 25.0, True, 1.0, specimen="s2"),
            make_record("B", "b1", "1", 20.0, False, 1.0, specimen="s9"),
        ]
        g1 = _collect(recs)
        g2 = _collect(recs + recs)  # 重复导入
        for key in g1:
            self.assertEqual(g1[key].n, g2[key].n)
            self.assertEqual(sorted(g1[key].values), sorted(g2[key].values))


if __name__ == "__main__":
    unittest.main()
