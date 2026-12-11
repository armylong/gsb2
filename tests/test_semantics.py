"""Hand-computed correctness cases for every subtle requirement.

These cases encode the ground truth a careful reviewer would compute by hand:
exact tie ordering, signed selection, cross-calibration intervals, missing
mask handling (never zero-fill), and signed-integer boundary consistency.
"""
import unittest

import numpy as np

from scalefast import (
    Calibration,
    Segment,
    analyze_batch,
    analyze_segment,
    reference_batch_numpy,
    reference_batch_scalar,
)
from scalefast._native import ScaleFastError


def sig(report):
    return report.tie_order_signature()


class TestBasicTies(unittest.TestCase):
    def setUp(self):
        # W=1 deltas: [0,10,0,5,0,0,0]
        # W=2 deltas: [10,10,5,5,0,0]
        self.raw = np.array([0, 0, 10, 10, 15, 15, 15, 15], dtype=np.int32)
        self.valid = np.ones(8, dtype=np.uint8)
        self.seg = [Segment(0, 8, Calibration.integer(1, 0, 0),
                            segment_id=1, port=1)]

    def test_winner_and_ascending_tie_order(self):
        rep = analyze_batch(self.raw, self.valid, self.seg, [1, 2], threads=1)
        w1 = rep.segments[0].span(1)
        self.assertEqual(w1.status, "ok")
        self.assertEqual(w1.best_delta_q, 10)
        self.assertEqual(w1.best_text, "10")
        self.assertEqual((w1.best_start, w1.best_end), (1, 2))
        self.assertEqual(w1.tie_starts(), (1,))

        w2 = rep.segments[0].span(2)
        self.assertEqual(w2.best_delta_q, 10)
        # The tie list is the occurrence order (ascending start), both in the
        # single-segment report and inside the batch report.
        self.assertEqual(w2.tie_starts(), (0, 1))
        self.assertEqual([(t.start, t.end) for t in w2.ties], [(0, 2), (1, 3)])
        self.assertEqual([t.delta_q for t in w2.ties], [10, 10])
        self.assertEqual([r.span for r in rep.segments[0].spans], [1, 2])

    def test_matches_both_independent_oracles(self):
        got = analyze_batch(self.raw, self.valid, self.seg, [1, 2])
        scalar = reference_batch_scalar(self.raw, self.valid, self.seg, [1, 2])
        numpy_ref = reference_batch_numpy(self.raw, self.valid, self.seg, [1, 2])
        self.assertEqual(sig(got), sig(scalar))
        self.assertEqual(sig(got), sig(numpy_ref))


class TestSignedSelection(unittest.TestCase):
    def test_signed_max_prefers_positive_even_when_negative_is_larger(self):
        raw = np.array([0, 5, -95], dtype=np.int32)  # W=1: +5, -100
        valid = np.ones(3, dtype=np.uint8)
        seg = [Segment(0, 3, Calibration.integer(1, 0, 0))]
        spans = [1]

        up = analyze_batch(raw, valid, seg, spans, mode="signed_max", threads=1)
        r = up.segments[0].span(1)
        self.assertEqual((r.best_delta_q, r.best_start), (5, 0))

        down = analyze_batch(raw, valid, seg, spans, mode="signed_min", threads=1)
        r = down.segments[0].span(1)
        self.assertEqual((r.best_delta_q, r.best_start), (-100, 1))
        self.assertEqual(r.best_text, "-100")

        mag = analyze_batch(raw, valid, seg, spans, mode="abs_max", threads=1)
        r = mag.segments[0].span(1)
        self.assertEqual(r.best_key_q, 100)
        self.assertEqual(r.best_delta_q, -100)  # signed increment retained
        self.assertEqual(r.tie_starts(), (1,))


class TestCrossCalibrationBoundary(unittest.TestCase):
    def test_window_spans_handoff_and_uses_each_segment_calibration(self):
        n = 8
        raw = np.zeros(n, dtype=np.int32)
        raw[0] = 0
        raw[4] = 10  # first sample of segment B
        valid = np.ones(n, dtype=np.uint8)
        segs = [
            Segment(0, 4, Calibration.integer(1, 0, 0), segment_id=1, port=1),
            Segment(4, 8, Calibration.integer(2, 100, 0), segment_id=2, port=2),
        ]
        # W=4: segment A's only start is s=0, interval [0,4] crosses the boundary.
        rep = analyze_batch(raw, valid, segs, [4], threads=1)
        a = rep.segment(1).span(4)
        # q_A(raw0) = 0 ; q_B(raw4) = 100 + 2*10 = 120
        self.assertEqual(a.best_delta_q, 120)
        self.assertEqual((a.best_start, a.best_end), (0, 4))
        # Applying A's scale to both ends would wrongly give 10.
        self.assertNotEqual(a.best_delta_q, 10)
        b = rep.segment(2).span(4)
        self.assertEqual(b.status, "no_window")  # no W-distance start inside B

        scalar = reference_batch_scalar(raw, valid, segs, [4])
        numpy_ref = reference_batch_numpy(raw, valid, segs, [4])
        self.assertEqual(sig(rep), sig(scalar))
        self.assertEqual(sig(rep), sig(numpy_ref))

    def test_rich_cross_boundary_randomish_case(self):
        rng = np.random.default_rng(4242)
        n = 64
        raw = rng.integers(-500, 500, size=n).astype(np.int32)
        valid = np.ones(n, dtype=np.uint8)
        valid[7:9] = 0
        segs = [
            Segment(0, 20, Calibration.integer(3, -7, 0), 1, 1),
            Segment(20, 41, Calibration.integer(5, 11, 0), 2, 2),
            Segment(41, 64, Calibration.integer(-2, 3, 0), 3, 1),
        ]
        spans = [1, 2, 3, 7, 16, 25]
        for mode in ("signed_max", "signed_min", "abs_max"):
            for policy in ("pair", "complete"):
                got = analyze_batch(raw, valid, segs, spans, mode=mode,
                                    missing=policy, threads=1)
                want_s = reference_batch_scalar(
                    raw, valid, segs, spans, mode=mode, missing=policy)
                want_n = reference_batch_numpy(
                    raw, valid, segs, spans, mode=mode, missing=policy)
                self.assertEqual(sig(got), sig(want_s),
                                 f"scalar mismatch {mode}/{policy}")
                self.assertEqual(sig(got), sig(want_n),
                                 f"numpy mismatch {mode}/{policy}")


class TestMissingData(unittest.TestCase):
    def _case(self):
        # Position 2 is missing and stores the zero sentinel. A zero-fill
        # scan would score s=0 (raw[2]-raw[0] = 0 - (-100) = 100).
        raw = np.array([-100, 0, 0, 5, 0, 5], dtype=np.int32)
        valid = np.array([1, 1, 0, 1, 1, 1], dtype=np.uint8)
        seg = [Segment(0, 6, Calibration.integer(1, 0, 0), segment_id=7, port=2)]
        return raw, valid, seg

    def test_pair_policy_skips_missing_endpoint_and_reports_inner_gap(self):
        raw, valid, seg = self._case()
        rep = analyze_batch(raw, valid, seg, [2], missing="pair", threads=1)
        r = rep.segments[0].span(2)
        # Valid winner is s=1: raw[3]-raw[1] = 5, interval [1,3] has one
        # missing interior position (index 2).
        self.assertEqual(r.status, "ok")
        self.assertEqual((r.best_delta_q, r.best_start), (5, 1))
        self.assertEqual(r.gap_count, 1)
        self.assertEqual(r.tie_starts(), (1,))
        # The bogus zero-fill winner s=0 (delta 100) must not appear.
        all_starts = {t.start for sr in rep.segments[0].spans for t in sr.ties}
        self.assertNotIn(0, all_starts)

    def test_complete_policy_excludes_spans_with_inner_gap(self):
        raw, valid, seg = self._case()
        rep = analyze_batch(raw, valid, seg, [2], missing="complete", threads=1)
        r = rep.segments[0].span(2)
        # Only [3,5] is fully observed: raw[5]-raw[3] = 0.
        self.assertEqual((r.best_delta_q, r.best_start), (0, 3))
        self.assertEqual(r.gap_count, 0)

    def test_invalid_interior_raw_value_never_used(self):
        raw_a, valid, seg = self._case()
        raw_b = raw_a.copy()
        raw_b[2] = 999_999  # invalid slot carries a arbitrary sentinel
        a = analyze_batch(raw_a, valid, seg, [1, 2, 3], threads=1)
        b = analyze_batch(raw_b, valid, seg, [1, 2, 3], threads=1)
        self.assertEqual(sig(a), sig(b))

    def test_all_missing_is_no_window_not_zero(self):
        raw = np.zeros(10, dtype=np.int32)
        valid = np.zeros(10, dtype=np.uint8)
        seg = [Segment(0, 10, Calibration.integer(1, 0, 0))]
        rep = analyze_batch(raw, valid, seg, [1, 3, 9], threads=1)
        for r in rep.segments[0].spans:
            self.assertEqual(r.status, "no_window")
            self.assertIsNone(r.best_delta_q)
            self.assertEqual(r.tie_count, 0)

    def test_span_longer_than_line_is_no_window(self):
        raw = np.arange(5, dtype=np.int32)
        valid = np.ones(5, dtype=np.uint8)
        seg = [Segment(0, 5, Calibration.integer(1, 0, 0))]
        rep = analyze_batch(raw, valid, seg, [5, 100], threads=1)
        self.assertTrue(all(r.status == "no_window" for r in rep.segments[0].spans))


class TestIntegerBoundaryConsistency(unittest.TestCase):
    def test_decimal_boundary_exact_across_float_and_integer_calibration(self):
        # Consecutive W=1 deltas are 999999 and 1000000 fixed units.
        raw = np.array([0, 999_999, 1_999_999], dtype=np.int32)
        valid = np.ones(3, dtype=np.uint8)
        spans = [1]

        int_cal = [Segment(0, 3, Calibration.integer(1, 0, decimals=6))]
        float_cal = [Segment(0, 3, Calibration(gain=1e-6, offset=0.0, decimals=6))]
        ri = analyze_batch(raw, valid, int_cal, spans, threads=1)
        rf = analyze_batch(raw, valid, float_cal, spans, threads=1)
        self.assertEqual(sig(ri), sig(rf))
        r = ri.segments[0].span(1)
        self.assertEqual(r.best_delta_q, 1_000_000)
        self.assertEqual(r.best_text, "1.000000")
        self.assertEqual(r.best_start, 1)

    def test_signed_integer_boundary_order(self):
        raw = np.array([0, -999_999, -1_999_999], dtype=np.int32)
        valid = np.ones(3, dtype=np.uint8)
        seg = [Segment(0, 3, Calibration.integer(1, 0, decimals=6))]
        up = analyze_batch(raw, valid, seg, [1], mode="signed_max", threads=1)
        self.assertEqual(up.segments[0].span(1).best_text, "-0.999999")
        dn = analyze_batch(raw, valid, seg, [1], mode="signed_min", threads=1)
        self.assertEqual(dn.segments[0].span(1).best_text, "-1.000000")

    def test_exact_million_unit_tie_order_is_stable(self):
        raw = np.array([0, 5, 1_000_000, 1_000_005, 10, 10], dtype=np.int32)
        valid = np.ones(6, dtype=np.uint8)
        seg = [Segment(0, 6, Calibration.integer(1, 0, decimals=6))]
        expected = None
        for threads in (1, 0):
            for _ in range(5):
                rep = analyze_batch(raw, valid, seg, [2], threads=threads)
                s = rep.segments[0].span(2).tie_starts()
                self.assertEqual(s, (0, 1))
                signature = sig(rep)
                if expected is None:
                    expected = signature
                else:
                    self.assertEqual(signature, expected)


class TestTwoPortsBatch(unittest.TestCase):
    def test_mixed_ports_each_segment_independently_matches_oracle(self):
        rng = np.random.default_rng(99)
        n = 2000
        raw = rng.integers(-2000, 2000, size=n).astype(np.int32)
        valid = (rng.random(n) > 0.02).astype(np.uint8)
        valid[500:503] = 0
        segs = [
            Segment(0, 500, Calibration.integer(1, 0, 0), 101, 1),
            Segment(500, 1000, Calibration.integer(4, -20, 0), 102, 2),
            Segment(1000, 1500, Calibration.integer(-2, 7, 0), 103, 1),
            Segment(1500, 2000, Calibration.integer(3, 100, 0), 104, 2),
        ]
        spans = [1, 4, 16, 64]
        rep = analyze_batch(raw, valid, segs, spans, threads=1)
        scalar = reference_batch_scalar(raw, valid, segs, spans)
        numpy_ref = reference_batch_numpy(raw, valid, segs, spans)
        self.assertEqual(sig(rep), sig(scalar))
        self.assertEqual(sig(rep), sig(numpy_ref))

        # Port filtering keeps each mouth's report independently addressable.
        port1 = rep.by_port(1)
        port2 = rep.by_port(2)
        self.assertEqual([s.segment_id for s in port1], [101, 103])
        self.assertEqual([s.segment_id for s in port2], [102, 104])
        for s in rep.segments:
            self.assertEqual(s.spans.__len__(), 4)
            rows = s.as_rows()
            self.assertEqual(len(rows), 4)
            self.assertTrue(all("tie_starts" in row for row in rows))


class TestDtypesAndValidation(unittest.TestCase):
    def test_signed_dtypes_agree(self):
        base = np.array([0, 100, 25, 200, -50, 12], dtype=np.int64)
        valid = np.ones(6, dtype=np.uint8)
        seg = [Segment(0, 6, Calibration.integer(2, 1, 0))]
        spans = [1, 2, 3]
        sigs = []
        for dt in (np.int16, np.int32, np.int64):
            rep = analyze_batch(base.astype(dt), valid, seg, spans, threads=1)
            sigs.append(sig(rep))
        self.assertEqual(sigs[0], sigs[1])
        self.assertEqual(sigs[1], sigs[2])

    def test_float_raw_rejected(self):
        with self.assertRaises(ScaleFastError):
            analyze_batch(np.zeros(4, dtype=np.float64),
                          np.ones(4, dtype=np.uint8),
                          [Segment(0, 4, Calibration.integer(1))], [1])

    def test_mask_length_mismatch_rejected(self):
        with self.assertRaises(ScaleFastError):
            analyze_batch(np.zeros(4, dtype=np.int32),
                          np.ones(5, dtype=np.uint8),
                          [Segment(0, 4, Calibration.integer(1))], [1])

    def test_overlapping_segments_rejected(self):
        raw = np.zeros(10, dtype=np.int32)
        valid = np.ones(10, dtype=np.uint8)
        segs = [Segment(0, 6, Calibration.integer(1), segment_id=1),
                Segment(5, 10, Calibration.integer(2), segment_id=2)]
        with self.assertRaises(ScaleFastError):
            analyze_batch(raw, valid, segs, [1], threads=1)

    def test_duplicate_segment_id_rejected(self):
        raw = np.zeros(10, dtype=np.int32)
        valid = np.ones(10, dtype=np.uint8)
        segs = [Segment(0, 5, Calibration.integer(1), segment_id=1),
                Segment(5, 10, Calibration.integer(2), segment_id=1)]
        with self.assertRaises(ValueError):
            analyze_batch(raw, valid, segs, [1])

    def test_zero_span_rejected(self):
        raw = np.zeros(4, dtype=np.int32)
        valid = np.ones(4, dtype=np.uint8)
        with self.assertRaises(ValueError):
            analyze_batch(raw, valid,
                          [Segment(0, 4, Calibration.integer(1))], [0])

    def test_bool_mask_accepted(self):
        raw = np.array([0, 1, 0, 2], dtype=np.int32)
        valid = np.array([True, True, False, True])
        rep = analyze_batch(raw, valid,
                             [Segment(0, 4, Calibration.integer(1))], [1],
                             missing="pair", threads=1)
        self.assertEqual(rep.segments[0].span(1).status, "ok")


class TestSingleSegmentWrapper(unittest.TestCase):
    @staticmethod
    def _segment_signature(sr):
        return [
            (sr.segment_id, r.span, r.status, r.best_delta_q, r.best_key_q,
             tuple((t.start, t.delta_q) for t in r.ties))
            for r in sr.spans
        ]

    def test_wrapper_uses_same_ordering_as_one_segment_batch(self):
        rng = np.random.default_rng(7)
        raw = rng.integers(-100, 100, size=500).astype(np.int32)
        valid = (rng.random(500) > 0.05).astype(np.uint8)
        cal = Calibration.integer(3, 5, decimals=2)
        spans = [1, 3, 10, 50]
        single = analyze_segment(raw, valid, cal, spans,
                                  segment_id=9, port=3, threads=1)
        batch = analyze_batch(
            raw, valid,
            [Segment(0, 500, cal, segment_id=9, port=3)],
            spans, threads=1)
        # Requirement 3: identical local conditions -> identical tie order.
        self.assertEqual(self._segment_signature(single),
                         self._segment_signature(batch.segments[0]))
        # And both agree with the independent exact oracle.
        oracle = reference_batch_scalar(
            raw, valid, [Segment(0, 500, cal, segment_id=9, port=3)], spans)
        self.assertEqual(self._segment_signature(single),
                         self._segment_signature(oracle.segments[0]))


if __name__ == "__main__":
    unittest.main(verbosity=2)
