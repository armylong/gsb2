"""整数充分统计量、合并等价与大刻度分辨的单元测试。"""

import unittest
from fractions import Fraction

from powder_audit.moments import CHANNELS, MomentAccumulator


class TestMoments(unittest.TestCase):
    def test_hand_computed_moments(self):
        acc = MomentAccumulator(("x", "y"))
        rows = [(1, 10), (2, 20), (3, 30), (4, 40)]
        for r in rows:
            acc.add_values(r)
        self.assertEqual(acc.n, 4)
        self.assertEqual(acc.sum1("x"), 10)
        self.assertEqual(acc.sum1("y"), 100)
        self.assertEqual(acc.sum_sq("x"), 30)
        # C(x,x) = n Σx² − (Σx)² = 4*30 − 100 = 20
        self.assertEqual(acc.centered_cross("x", "x"), 20)
        self.assertEqual(acc.centered_cross("x", "y"), 200)  # 4*1000-10*100
        self.assertEqual(acc.mean_exact("x"), Fraction(5, 2))
        # 总体方差 = C/n² = 20/16 = 5/4
        self.assertEqual(acc.variance_exact("x"), Fraction(5, 4))

    def test_merge_equals_single_pass(self):
        rows = [(i, i * 3 + 1) for i in range(1000)]
        full = MomentAccumulator(("x", "y"))
        a = MomentAccumulator(("x", "y"))
        b = MomentAccumulator(("x", "y"))
        for i, r in enumerate(rows):
            full.add_values(r)
            (a if i < 400 else b).add_values(r)
        merged = MomentAccumulator(("x", "y")).merge(a).merge(b)
        self.assertEqual(merged.snapshot(), full.snapshot())
        # 合并顺序任意也一致（整数加法）。
        rev = MomentAccumulator(("x", "y")).merge(b).merge(a)
        self.assertEqual(rev.snapshot(), full.snapshot())

    def test_merge_many_empty(self):
        self.assertIsNone(MomentAccumulator.merge_many([]))

    def test_huge_integer_ticks_one_tick_separable(self):
        big = 10_000_000_000_000_000  # > 2^53, float64 ULP=2
        a = MomentAccumulator(("z",))
        b = MomentAccumulator(("z",))
        base = [big + 0, big + 1, big + 2, big + 3, big + 100, big + 101]
        for v in base:
            a.add_values([v])
        for i, v in enumerate(base):
            b.add_values([v + (1 if i == 1 else 0)])  # 只差一格的合法读数
        # 精确均值相差 1/6 tick。
        self.assertEqual(b.mean_exact("z") - a.mean_exact("z"), Fraction(1, 6))
        # 中心化平方和必须能反映这一格（朴素 float 会把 big+1 吞成 big）。
        self.assertNotEqual(a.centered_cross("z", "z"), b.centered_cross("z", "z"))
        # 对照：float64 视角下两值相同。
        self.assertEqual(float(big + 1), float(big))

    def test_accumulator_memory_independent_of_rows(self):
        acc = MomentAccumulator(CHANNELS)
        self.assertEqual(len(acc.sxx), len(CHANNELS) * (len(CHANNELS) + 1) // 2)
        for i in range(200_000):
            acc.add_values([i % 7, i % 13, 500_000 + i, 500_100 + i, 100])
        self.assertEqual(acc.n, 200_000)
        self.assertEqual(len(acc.sxx), 15)


if __name__ == "__main__":
    unittest.main()
