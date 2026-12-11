"""Randomized differential tests: native C++ must equal the exact scalar
oracle and the vectorized NumPy reference on many small adversarial shapes."""
import unittest

import numpy as np

from scalefast import (
    Calibration,
    Segment,
    analyze_batch,
    reference_batch_numpy,
    reference_batch_scalar,
)


def signature(report):
    return report.tie_order_signature()


def make_case(rng, *, gapped=False):
    n = int(rng.integers(1, 160))
    dt = rng.choice([np.int16, np.int32, np.int64])
    if dt == np.int16:
        raw = rng.integers(-800, 800, size=n).astype(np.int16)
    else:
        raw = rng.integers(-4000, 4000, size=n).astype(dt)

    missing_rate = float(rng.uniform(0.0, 0.28))
    valid = (rng.random(n) > missing_rate).astype(np.uint8)
    # Field export stores missing slots as zero sentinel.
    raw[valid == 0] = 0

    d = int(rng.integers(0, 5))  # shared fixed-point quantum for the batch
    k = int(rng.integers(1, 5))
    if n == 1:
        cuts = []
    else:
        cuts = sorted(int(x) for x in rng.choice(
            np.arange(1, n), size=min(k - 1, n - 1), replace=False))
    bounds = [0, *cuts, n]

    segments = []
    for i in range(len(bounds) - 1):
        a, b = bounds[i], bounds[i + 1]
        if gapped and b - a > 6 and i % 2 == 1:
            # Leave an uncovered calibration gap inside this range by
            # shrinking the segment; the gap positions have no calibration.
            a += int(rng.integers(1, max(2, (b - a) // 3)))
        if a >= b:
            continue
        gq = int(rng.integers(1, 13))
        oq = int(rng.integers(-40, 41))
        segments.append(Segment(
            start=a, end=b,
            calibration=Calibration.integer(gq, oq, decimals=d),
            segment_id=1000 + i, port=int(rng.integers(1, 3)),
        ))

    pool = [1, 2, 3, 5, 8, 13, 21]
    nsp = int(rng.integers(1, 6))
    spans = [int(x) for x in rng.choice(pool, size=min(nsp, len(pool)),
                                        replace=False)]
    if rng.random() < 0.25:
        spans.append(int(n + int(rng.integers(1, 5))))  # no-window span
    spans = sorted(set(spans))
    return raw, valid, segments, spans, d


MODES = ["signed_max", "signed_min", "abs_max"]
POLICIES = ["pair", "complete"]


class TestRandomDifferential(unittest.TestCase):
    def test_many_random_cases_all_modes_policies(self):
        rng = np.random.default_rng(20261212)
        checked = 0
        for case_i in range(48):
            raw, valid, segs, spans, d = make_case(rng)
            combos = [(m, p) for m in MODES for p in POLICIES]
            if case_i < 12:
                chosen = combos
            else:
                chosen = [combos[int(rng.integers(0, len(combos)))]]
            for mode, policy in chosen:
                got = analyze_batch(raw, valid, segs, spans, mode=mode,
                                     missing=policy, threads=1)
                scalar = reference_batch_scalar(
                    raw, valid, segs, spans, mode=mode, missing=policy)
                numpy_ref = reference_batch_numpy(
                    raw, valid, segs, spans, mode=mode, missing=policy)
                self.assertEqual(signature(got), signature(scalar),
                                 f"native!=scalar case={case_i} {mode}/{policy} "
                                 f"n={len(raw)} segs={[(s.start,s.end) for s in segs]} "
                                 f"spans={spans}")
                self.assertEqual(signature(got), signature(numpy_ref),
                                 f"native!=numpy case={case_i} {mode}/{policy}")
                checked += 1
        self.assertGreaterEqual(checked, 60)

    def test_gapped_calibration_coverage(self):
        rng = np.random.default_rng(777)
        for _ in range(20):
            raw, valid, segs, spans, d = make_case(rng, gapped=True)
            got = analyze_batch(raw, valid, segs, spans, threads=1)
            scalar = reference_batch_scalar(raw, valid, segs, spans)
            numpy_ref = reference_batch_numpy(raw, valid, segs, spans)
            self.assertEqual(signature(got), signature(scalar))
            self.assertEqual(signature(got), signature(numpy_ref))

    def test_thread_count_does_not_change_ordering(self):
        rng = np.random.default_rng(31337)
        for _ in range(12):
            raw, valid, segs, spans, d = make_case(rng)
            s1 = signature(analyze_batch(raw, valid, segs, spans, threads=1))
            s2 = signature(analyze_batch(raw, valid, segs, spans, threads=0))
            s4 = signature(analyze_batch(raw, valid, segs, spans, threads=4))
            self.assertEqual(s1, s2)
            self.assertEqual(s1, s4)

    def test_float_decimal_calibration_matches_integer_quantum(self):
        rng = np.random.default_rng(55)
        n = 80
        raw = rng.integers(-100000, 100000, size=n).astype(np.int32)
        valid = np.ones(n, dtype=np.uint8)
        # gain 0.001 at 3 decimals is exactly gain_q=1.
        float_segs = [Segment(0, 40, Calibration(gain=0.001, offset=0.0, decimals=3),
                               segment_id=1, port=1),
                      Segment(40, 80, Calibration(gain=0.002, offset=1.5, decimals=3),
                              segment_id=2, port=2)]
        int_segs = [Segment(0, 40, Calibration.integer(1, 0, 3), 1, 1),
                    Segment(40, 80, Calibration.integer(2, 1500, 3), 2, 2)]
        spans = [1, 3, 11]
        a = analyze_batch(raw, valid, float_segs, spans, threads=1)
        b = analyze_batch(raw, valid, int_segs, spans, threads=1)
        self.assertEqual(signature(a), signature(b))


if __name__ == "__main__":
    unittest.main(verbosity=2)
