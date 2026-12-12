"""合成数据测试（需求 4）：真实差与停止规则已知。

- 真实差为 0：区间应以约 95% 频率覆盖 0；
- 确有小差异：区间应覆盖真实差，且在样本足够时不含 0；
- 大部分试片提前停止（少量命中）：必须标记证据不足，不能给出确定结论。
"""

import math
import os
import random
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from cabletest.collector import Collector
from cabletest.compare import compare
from cabletest.records import make_record

UPPER = 30.0  # 试验上限：到此未击穿即停机（右删失）


def _groups_for(mean_a, mean_b, n, censor, seed):
    """生成一组两厂商数据并返回比对结果。两厂商均值可不同（尺度差异）。"""
    rng = random.Random(seed)
    c = Collector()
    for vendor, mean in (("甲", mean_a), ("乙", mean_b)):
        for i in range(n):
            t = rng.expovariate(1.0 / mean)
            if t >= censor:
                c.add(make_record(vendor, "b1", "1", censor, True, 1.0, specimen=f"s{i}"))
            else:
                c.add(make_record(vendor, "b1", "1", t, False, 1.0, specimen=f"s{i}"))
    return compare(c.finalize())


def _pair(rep):
    return rep.levels[0].pairs[0]


def _true_restricted_mean_diff(mean_a, mean_b, hi):
    """指数分布受限均值之差的解析值：E[min(T,hi)] = m*(1-exp(-hi/m))（lo≈0）。"""
    def rm(m):
        return m * (1.0 - math.exp(-hi / m))
    return rm(mean_b) - rm(mean_a)


class TestSyntheticEqualMeans(unittest.TestCase):
    def test_zero_true_diff_coverage(self):
        """真实差为 0 时，95% 区间覆盖 0 的频率应接近名义水平。"""
        reps, covers = 300, 0
        for seed in range(reps):
            rep = _groups_for(20.0, 20.0, 200, UPPER, seed)
            p = _pair(rep)
            if p.diff_ci[0] <= 0.0 <= p.diff_ci[1]:
                covers += 1
        rate = covers / reps
        self.assertGreater(rate, 0.90, f"覆盖率 {rate:.3f} 过低")
        self.assertLess(rate, 0.995, f"覆盖率 {rate:.3f} 过高，区间可能过宽")


class TestSyntheticSmallDiff(unittest.TestCase):
    def test_small_true_diff_detected(self):
        """确有小差异：区间覆盖真实差；样本足够时不含 0。"""
        mean_a, mean_b = 20.0, 26.0
        true_d = _true_restricted_mean_diff(mean_a, mean_b, UPPER)  # 乙 - 甲 ≈ +2.2
        reps, cover_true, exclude_zero = 200, 0, 0
        for seed in range(1000, 1000 + reps):
            p = _pair(_groups_for(mean_a, mean_b, 600, UPPER, seed))
            # diff 定义为 vendor_a - vendor_b，按实际 a 换算真实差符号
            td = true_d if p.vendor_a == "乙" else -true_d
            if p.diff_ci[0] <= td <= p.diff_ci[1]:
                cover_true += 1
            if p.diff_ci[0] > 0.0 or p.diff_ci[1] < 0.0:
                exclude_zero += 1
        self.assertGreater(cover_true / reps, 0.90)
        # 差异真实存在且样本足够：绝大多数重复应排除 0
        self.assertGreater(exclude_zero / reps, 0.90)

    def test_direction_correct(self):
        p = _pair(_groups_for(20.0, 26.0, 2000, UPPER, 42))
        # 乙整体偏大：diff 符号应与 vendor_a 是否为乙一致
        self.assertEqual(p.diff > 0.0, p.vendor_a == "乙")


class TestHeavyCensoring(unittest.TestCase):
    def test_few_hits_no_firm_conclusion(self):
        """大部分试片到上限停机：少量命中不能给出确定结论。"""
        # 上限 2.0，均值 20：约 90% 删失；每厂商 30 条 -> 期望命中 ~3
        rep = _groups_for(20.0, 20.0, 30, 2.0, 7)
        p = _pair(rep)
        self.assertEqual(p.evidence, "insufficient")
        self.assertIn("不能给出确定结论", p.note)
        # 区间必须跨 0：不得从少量命中给出两厂商有别的确定结论
        self.assertLessEqual(p.diff_ci[0], 0.0)
        self.assertGreaterEqual(p.diff_ci[1], 0.0)

    def test_indeterminate_range_listed(self):
        """超出共同观测支撑的范围必须列为无法判断。"""
        rep = _groups_for(20.0, 20.0, 100, UPPER, 3)
        lv = rep.levels[0]
        lo, hi = lv.comparable_range
        self.assertTrue(lv.indeterminate)
        self.assertIn(f"({hi:g}, +inf)", lv.indeterminate[0])
        self.assertLessEqual(lo, hi)


if __name__ == "__main__":
    unittest.main()
