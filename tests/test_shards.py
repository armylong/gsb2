"""Requirement 3 & 5: identical local conditions -> identical tie ordering in
single-segment and batch reports; results stay exactly aligned when the call is
sharded by position chunks or by segment groups, across shard sizes."""
import unittest

import numpy as np

from scalefast import (
    Calibration,
    Segment,
    analyze_batch,
    analyze_position_sharded,
    analyze_segment_sharded,
    reference_batch_scalar,
)


def signature(report):
    return report.tie_order_signature()


def build_mixed_case(seed=20261212, n=4000):
    rng = np.random.default_rng(seed)
    raw = rng.integers(-5000, 5000, size=n).astype(np.int32)
    valid = (rng.random(n) > 0.03).astype(np.uint8)
    # A couple of contiguous outages at proportional positions.
    for center in (int(n * 0.30), int(n * 0.75)):
        a, b = max(0, center - 3), min(n, center + 3)
        valid[a:b] = 0
    raw[valid == 0] = 0
    c1, c2, c3 = int(n * 0.225), int(n * 0.475), int(n * 0.725)
    segs = [
        Segment(0, c1, Calibration.integer(11, -50, 2), 201, 1),
        Segment(c1, c2, Calibration.integer(7, 30, 2), 202, 2),
        Segment(c2, c3, Calibration.integer(-5, 90, 2), 203, 1),
        Segment(c3, n, Calibration.integer(13, -120, 2), 204, 2),
    ]
    spans = [1, 2, 5, 13, 64, 200]
    return raw, valid, segs, spans


class TestSingleVsBatchOrder(unittest.TestCase):
    def test_one_segment_batch_equals_single_report_order(self):
        rng = np.random.default_rng(11)
        n = 800
        raw = rng.integers(-1000, 1000, size=n).astype(np.int32)
        valid = (rng.random(n) > 0.04).astype(np.uint8)
        cal = Calibration.integer(4, 17, 3)
        spans = [1, 4, 16, 128]

        single = __import__("scalefast", fromlist=["analyze_segment"]).analyze_segment(
            raw, valid, cal, spans, segment_id=5, port=9, threads=1)
        batch = analyze_batch(
            raw, valid, [Segment(0, n, cal, segment_id=5, port=9)],
            spans, threads=1)

        def ss(sr):
            return [(r.span, r.status, r.best_delta_q, r.tie_starts(),
                     tuple(t.delta_q for t in r.ties)) for r in sr.spans]

        self.assertEqual(ss(single), ss(batch.segments[0]))
        oracle = reference_batch_scalar(
            raw, valid, [Segment(0, n, cal, segment_id=5, port=9)], spans)
        self.assertEqual(ss(single), ss(oracle.segments[0]))


class TestPositionShardAlignment(unittest.TestCase):
    def test_chunk_sizes_all_align_to_monolithic(self):
        raw, valid, segs, spans = build_mixed_case()
        mono = analyze_batch(raw, valid, segs, spans, threads=1)
        mono_sig = signature(mono)
        oracle_sig = signature(reference_batch_scalar(raw, valid, segs, spans))
        self.assertEqual(mono_sig, oracle_sig)

        for chunk in [1, 2, 3, 7, 17, 100, 333, 1000, 4000]:
            sharded = analyze_position_sharded(
                raw, valid, segs, spans, chunk_size=chunk, threads=1)
            self.assertEqual(
                signature(sharded), mono_sig,
                msg=f"position shard chunk_size={chunk} diverged")
            # Tie order specifically must match per segment/span.
            for a, b in zip(mono.segments, sharded.segments):
                for ra, rb in zip(a.spans, b.spans):
                    self.assertEqual(ra.tie_starts(), rb.tie_starts(),
                                     msg=f"tie order chunk={chunk} "
                                         f"seg={a.segment_id} span={ra.span}")

    def test_sharded_under_modes_and_complete_policy(self):
        raw, valid, segs, spans = build_mixed_case(seed=424242, n=1500)
        for mode in ("signed_max", "signed_min", "abs_max"):
            for policy in ("pair", "complete"):
                mono = analyze_batch(raw, valid, segs, spans, mode=mode,
                                     missing=policy, threads=1)
                sharded = analyze_position_sharded(
                    raw, valid, segs, spans, chunk_size=137,
                    mode=mode, missing=policy, threads=1)
                self.assertEqual(signature(sharded), signature(mono),
                                 f"{mode}/{policy}")


class TestSegmentShardAlignment(unittest.TestCase):
    def test_segment_shard_sizes_align(self):
        raw, valid, segs, spans = build_mixed_case()
        mono = analyze_batch(raw, valid, segs, spans, threads=1)
        for shard in [1, 2, 3, 4, 7]:
            out = analyze_segment_sharded(
                raw, valid, segs, spans, shard_size=shard, threads=1)
            self.assertEqual(signature(out), signature(mono),
                             msg=f"segment shard_size={shard}")
            self.assertEqual([s.segment_id for s in out.segments],
                             [s.segment_id for s in mono.segments])

    def test_segment_shard_edge_cross_boundary_still_calibrated(self):
        # Two segments; shard_size=1 puts each in its own call, yet the first
        # segment's cross-boundary winner must still see the second calibration
        # because the full table is passed every time.
        n = 64
        raw = np.zeros(n, dtype=np.int32)
        raw[0] = 0
        raw[32] = 10
        valid = np.ones(n, dtype=np.uint8)
        segs = [
            Segment(0, 32, Calibration.integer(1, 0, 0), 1, 1),
            Segment(32, 64, Calibration.integer(2, 100, 0), 2, 2),
        ]
        spans = [32]
        mono = analyze_batch(raw, valid, segs, spans, threads=1)
        sharded = analyze_segment_sharded(
            raw, valid, segs, spans, shard_size=1, threads=1)
        self.assertEqual(signature(sharded), signature(mono))
        self.assertEqual(mono.segment(1).span(32).best_delta_q, 120)
        self.assertEqual(sharded.segment(1).span(32).best_delta_q, 120)


if __name__ == "__main__":
    unittest.main(verbosity=2)
