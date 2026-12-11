import unittest

from falseaudit.intervals import (
    ConditionIndex, ShiftIndex, allocate_alarm, build_denominators,
    merge_intervals, wilson_interval, cp_zero_upper,
)


class TestIntervalAlgebra(unittest.TestCase):
    def test_merge_touching_and_overlap(self):
        # 首尾相接的半开区间必须合并 (拆分/合并不变量的基础)
        self.assertEqual(merge_intervals([(0, 10), (10, 20)]), [(0, 20)])
        # (0,10)+(5,20) -> (0,20), 与 (20,30) 首尾相接 -> (0,30)
        self.assertEqual(merge_intervals([(20, 30), (0, 10), (5, 20)]), [(0, 30)])
        # 中间有缝 [15,20) 时不能合并
        self.assertEqual(merge_intervals([(20, 30), (0, 10), (5, 15)]), [(0, 15), (20, 30)])
        self.assertEqual(merge_intervals([(0, 5), (6, 10)]), [(0, 5), (6, 10)])
        self.assertEqual(merge_intervals([]), [])

    def test_condition_index_split_merge_equivalent(self):
        rows_one = [(0, 3600, "A"), (3600, 7200, "A"), (7200, 10800, "B")]
        rows_split = [(0, 1800, "A"), (1800, 3600, "A"), (3600, 5400, "A"),
                      (5400, 7200, "A"), (7200, 9000, "B"), (9000, 10800, "B")]
        ci1 = ConditionIndex(rows_one)
        ci2 = ConditionIndex(rows_split)
        for t in (0, 1, 1799, 1800, 3600, 5400, 7199, 7200, 9000, 10799):
            self.assertEqual(ci1.label_at(t), ci2.label_at(t), t)
        for iv in [(0, 10800), (100, 9000), (3500, 7300)]:
            p1 = ci1.pieces(iv)
            p2 = ci2.pieces(iv)
            norm = lambda ps: [(round(seg[0], 9), round(seg[1], 9), lab) for seg, lab in ps]
            self.assertEqual(norm(p1), norm(p2))

    def test_overlapping_different_labels_raises(self):
        with self.assertRaises(ValueError):
            ConditionIndex([("S1", 0, 10, "A"), ("S1", 5, 15, "B")], "S1")

    def test_shift_index_pieces(self):
        si = ShiftIndex([("D1", 0, 100), ("N1", 100, 200)])
        pieces = si.pieces((50, 150))
        self.assertEqual(pieces, [((50, 100), "D1"), ((100, 150), "N1")])
        self.assertEqual(si.shift_at(0), "D1")
        self.assertEqual(si.shift_at(100), "N1")

    def test_denominator_split_merge_invariant(self):
        shifts = ShiftIndex([("D1", 0, 1000), ("N1", 1000, 2000)])
        running_merged = [("S1", 0, 2000)]  # 跨班次的一整段
        running_split = [("S1", 0, 1000), ("S1", 1000, 2000)]
        cond_merged = {"S1": ConditionIndex([(0, 1200, "A"), (1200, 2000, "B")])}
        cond_split = {"S1": ConditionIndex([(0, 600, "A"), (600, 1200, "A"),
                                             (1200, 1600, "B"), (1600, 2000, "B")])}
        d1 = build_denominators(shifts, running_merged, cond_merged)
        d2 = build_denominators(shifts, running_split, cond_split)
        self.assertEqual(d1[0], d2[0])
        self.assertAlmostEqual(d1[2], 2000.0)
        # D1 内 A=1000 (0-1000 全在 A), B=0; N1 内 A=200 (1000-1200), B=800
        self.assertAlmostEqual(d1[0][("D1", "S1", "A")], 1000)
        self.assertAlmostEqual(d1[0][("N1", "S1", "A")], 200)
        self.assertAlmostEqual(d1[0][("N1", "S1", "B")], 800)

    def test_allocate_clips_to_running(self):
        si = ShiftIndex([("ALL", 0, 10000)])
        ci = {"S1": ConditionIndex([(0, 500, "A"), (500, 1000, "B")])}
        run = merge_intervals([(0, 1000)])
        pieces = allocate_alarm((400, 700), "S1", si, run, ci)
        total = sum(p[3] for p in pieces)
        self.assertAlmostEqual(total, 300)
        labels = [(p[2], p[3]) for p in pieces]
        self.assertEqual(labels, [("A", 100), ("B", 200)])
        # 报警超出运行段的部分被裁掉
        pieces2 = allocate_alarm((900, 1200), "S1", si, run, ci)
        self.assertAlmostEqual(sum(p[3] for p in pieces2), 100)

    def test_wilson_and_cp(self):
        lo, hi = wilson_interval(0, 1, 0.95)
        self.assertAlmostEqual(lo, 0.0, places=6)
        self.assertGreater(hi, 0.7)
        self.assertAlmostEqual(cp_zero_upper(1, 0.95), 1 - 0.05, places=9)
        self.assertAlmostEqual(cp_zero_upper(3, 0.95), 1 - 0.05 ** (1 / 3), places=9)


if __name__ == "__main__":
    unittest.main()
