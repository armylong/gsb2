"""数值内核与记录契约的单元测试。"""

import math
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from colorbatch.core import (  # noqa: E402
    Calibration,
    Moments,
    RecordError,
    evaluate_segment,
    segment_from_record,
)


class TestHandCalculated(unittest.TestCase):
    def test_exact_affine_fit(self):
        rec = {"sample_id": "T1",
               "readings": [1.0, 2.0, 3.0],
               "references": [2.0, 4.0, 6.0]}
        seg = segment_from_record(rec)
        theta = Calibration(1.0, 0.0)
        res, red = evaluate_segment(seg, theta)
        self.assertEqual(res.calibrated, (1.0, 2.0, 3.0))
        self.assertAlmostEqual(res.metrics.bias, -2.0, places=12)
        self.assertAlmostEqual(res.metrics.mae, 2.0, places=12)
        # 残差 c-y = [-1,-2,-3]，SSE=14。
        self.assertAlmostEqual(res.metrics.rmse, math.sqrt(14.0 / 3.0), places=12)
        self.assertAlmostEqual(res.metrics.max_abs, 3.0, places=12)
        fit = red.moments.fit(theta)
        self.assertTrue(fit.applied)
        self.assertAlmostEqual(fit.gain, 2.0, places=12)
        self.assertAlmostEqual(fit.offset, 0.0, places=12)
        self.assertAlmostEqual(fit.r2, 1.0, places=12)

    def test_initial_params_are_the_recompute_basis(self):
        # 用 theta=(0,0) 复算：校准序列全 0，误差就是 -reference。
        rec = {"sample_id": "T", "readings": [1.0, 2.0], "references": [3.0, 5.0]}
        seg = segment_from_record(rec)
        res, _ = evaluate_segment(seg, Calibration(0.0, 0.0))
        self.assertEqual(res.calibrated, (0.0, 0.0))
        self.assertAlmostEqual(res.metrics.bias, -4.0, places=12)
        self.assertAlmostEqual(res.metrics.rmse, math.sqrt(17.0), places=12)


class TestMissingMasking(unittest.TestCase):
    def test_missing_flag_and_null_equivalent(self):
        base = {"sample_id": "S", "readings": [1.0, 2.0, 3.0, 4.0],
                "references": [2.0, 4.0, 6.0, 8.0]}
        a = segment_from_record({**base, "missing": [False, True, False, True]})
        b = segment_from_record({"sample_id": "S",
                                  "readings": [1.0, None, 3.0, None],
                                  "references": [2.0, 4.0, 6.0, 8.0]})
        self.assertEqual(a.valid, (True, False, True, False))
        self.assertEqual(b.valid, (True, False, True, False))
        theta = Calibration(1.0, 0.0)
        ra, ma = evaluate_segment(a, theta)
        rb, mb = evaluate_segment(b, theta)
        self.assertEqual(ra.calibrated, rb.calibrated)
        self.assertEqual(ra.metrics, rb.metrics)
        self.assertAlmostEqual(ma.moments.cxx, mb.moments.cxx, places=14)

    def test_missing_indices_and_mask_convention(self):
        rec = {"sample_id": "S", "readings": [1.0, 2.0, 3.0],
               "references": [2.0, 4.0, 6.0], "missing_indices": [1]}
        seg = segment_from_record(rec)
        self.assertEqual(seg.valid, (True, False, True))

        rec2 = {"sample_id": "S", "readings": [1.0, 2.0, 3.0],
                "references": [2.0, 4.0, 6.0], "mask": [1, 0, 1]}
        seg2 = segment_from_record(rec2)
        self.assertEqual(seg2.valid, (True, False, True))

    def test_all_missing_does_not_update(self):
        rec = {"sample_id": "EMPTY", "readings": [1.0, 2.0],
               "references": [2.0, 4.0], "missing": [True, True]}
        seg = segment_from_record(rec)
        res, red = evaluate_segment(seg, Calibration(1.0, 0.0))
        self.assertEqual(res.status, "no_valid_measurements")
        self.assertIsNone(res.metrics.rmse)
        self.assertEqual(res.calibrated, (None, None))
        fit = red.moments.fit(Calibration(1.0, 0.0))
        self.assertFalse(fit.applied)
        self.assertEqual(fit.reason, "no_valid_points")

    def test_missing_positions_change_nothing_vs_truncated(self):
        # 长段末尾两个位置缺测，与只含相同有效点的短段，统计必须一致。
        long_rec = {"sample_id": "L",
                    "readings": [1.0, 2.0, 3.0, 4.0, 5.0],
                    "references": [2.0, 4.0, 6.0, 8.0, 10.0],
                    "missing": [False, False, False, True, True]}
        short_rec = {"sample_id": "L",
                     "readings": [1.0, 2.0, 3.0],
                     "references": [2.0, 4.0, 6.0]}
        theta = Calibration(0.9, 0.1)
        rl, rdl = evaluate_segment(segment_from_record(long_rec), theta)
        rs, rds = evaluate_segment(segment_from_record(short_rec), theta)
        self.assertEqual(rl.metrics, rs.metrics)
        self.assertAlmostEqual(rdl.moments.cxx, rds.moments.cxx, places=14)
        self.assertAlmostEqual(rdl.moments.cxy, rds.moments.cxy, places=14)
        self.assertEqual([v for v in rl.calibrated if v is not None],
                         list(rs.calibrated))


class TestRecordContract(unittest.TestCase):
    def test_scalar_reference_broadcast(self):
        seg = segment_from_record({"sample_id": "S", "readings": [1.0, 2.0, 3.0],
                                   "references": 5.0})
        self.assertEqual(seg.references, (5.0, 5.0, 5.0))
        self.assertEqual(seg.valid_count, 3)

    def test_length_mismatch_raises(self):
        with self.assertRaises(RecordError):
            segment_from_record({"sample_id": "S", "readings": [1, 2],
                                 "references": [1]})

    def test_marker_length_mismatch_raises(self):
        with self.assertRaises(RecordError):
            segment_from_record({"sample_id": "S", "readings": [1, 2],
                                 "references": [1, 2], "missing": [True]})

    def test_missing_id_raises(self):
        with self.assertRaises(RecordError):
            segment_from_record({"readings": [1], "references": [1]})

    def test_int_id_normalized_to_string(self):
        seg = segment_from_record({"sample_id": 42, "readings": [1.0],
                                   "references": [2.0]})
        self.assertEqual(seg.sample_id, "42")


class TestMomentsMerge(unittest.TestCase):
    def test_merge_matches_fold_and_order_stable(self):
        pairs = [(float(i), 2.0 * i + 1.0 + 0.01 * (i % 3)) for i in range(100)]
        full = Moments()
        for x, y in pairs:
            full.add_point(x, y)

        # 按 7/20/其余 三块合并，再换一种块顺序合并。
        cuts = [pairs[:7], pairs[7:27], pairs[27:]]
        m1 = Moments()
        for block in cuts:
            b = Moments()
            for x, y in block:
                b.add_point(x, y)
            m1.merge(b)

        order = [cuts[2], cuts[0], cuts[1]]
        m2 = Moments()
        for block in order:
            b = Moments()
            for x, y in block:
                b.add_point(x, y)
            m2.merge(b)

        self.assertEqual(m1.n, full.n)
        self.assertAlmostEqual(m1.mx, full.mx, places=12)
        self.assertAlmostEqual(m1.cxx, full.cxx, delta=1e-9)
        ff = full.fit(Calibration(0, 0))
        f1 = m1.fit(Calibration(0, 0))
        f2 = m2.fit(Calibration(0, 0))
        # 两种分块/合并顺序都必须与逐点完整折叠的拟合一致。
        self.assertAlmostEqual(f1.gain, ff.gain, places=12)
        self.assertAlmostEqual(f1.offset, ff.offset, places=10)
        self.assertAlmostEqual(f2.gain, ff.gain, places=12)
        self.assertAlmostEqual(f2.offset, ff.offset, places=10)
        # 数据只在 y=2x+1 上叠加了 0.01*(i%3) 的小周期扰动，斜率接近 2。
        self.assertAlmostEqual(f1.gain, 2.0, delta=1e-3)

    def test_constant_reading_keeps_initial(self):
        m = Moments()
        for _ in range(50):
            m.add_point(10.0, 12.0)
        fit = m.fit(Calibration(0.5, 0.25))
        self.assertFalse(fit.applied)
        self.assertEqual(fit.reason, "constant_reading_keep_initial")
        self.assertEqual((fit.gain, fit.offset), (0.5, 0.25))


if __name__ == "__main__":
    unittest.main(verbosity=2)
