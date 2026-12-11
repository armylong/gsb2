"""Requirement 1/2 - any order, repeated times, between records, near
endpoints and on both sides of a discontinuity: one consistent rule.

The point of these tests is invariance: the same query must give the same
(answer, source position, missing flag) no matter where it appears in the
batch, whether the batch was submitted in a different order, whether the index
was built from shuffled upload order, or whether the request reuses an index
that already answered other queries.
"""

from __future__ import annotations

import math
import random
import unittest
from array import array

from alignfast import (AlignIndex, Gap, Mode, KIND_EXACT, KIND_HOLD,
                       KIND_INTERP, KIND_MISSING, REASON_GAP, REASON_OK,
                       native_available)
from alignfast.reference import ReferenceIndex

from .datasets import build_dataset, build_queries
from .helpers import assert_results_equal, check_invariants


def query(index, times, mode, series=None):
    qs = array("q", [0] * len(times)) if series is None else array("q", series)
    return index.query(array("d", times), qs, mode)


class BatchOrderTests(unittest.TestCase):
    def test_arbitrary_submission_order(self):
        dataset = build_dataset(series_count=2, records_per_series=40,
                                duplicate_fraction=0.3, gaps_per_series=1,
                                seed=3)
        index = AlignIndex(dataset.timestamps, dataset.values,
                           dataset.series, dataset.gaps, dataset.max_gap)
        times, sids = build_queries(dataset, 400, seed=9)
        original = index.query(times, sids, Mode.LINEAR)
        rng = random.Random(12)
        perm = list(range(len(times)))
        rng.shuffle(perm)
        shuffled = index.query(array("d", [times[i] for i in perm]),
                               array("q", [sids[i] for i in perm]),
                               Mode.LINEAR)
        for slot, source in enumerate(perm):
            for column in ("values", "positions", "right_positions", "kinds",
                           "reasons", "missing"):
                got = getattr(shuffled, column)[slot]
                want = getattr(original, column)[source]
                if column == "values":
                    if math.isnan(want):
                        self.assertTrue(math.isnan(got))
                    else:
                        self.assertEqual(got, want)
                else:
                    self.assertEqual(got, want)

    def test_parallel_batches_reuse_consistent_with_cold(self):
        import threading
        dataset = build_dataset(series_count=3, records_per_series=200,
                                duplicate_fraction=0.2, gaps_per_series=2,
                                seed=5)
        index = AlignIndex(dataset.timestamps, dataset.values,
                           dataset.series, dataset.gaps, dataset.max_gap)
        rng = random.Random(21)
        batches = []
        for _ in range(8):
            times, sids = build_queries(dataset, 500, seed=rng.randrange(10**6))
            batches.append((times, sids, index.query(times, sids, Mode.LINEAR)))
        # Cold reference for every batch.
        cold = []
        for times, sids, _ in batches:
            fresh = AlignIndex(dataset.timestamps, dataset.values,
                               dataset.series, dataset.gaps, dataset.max_gap)
            cold.append(fresh.query(times, sids, Mode.LINEAR))
        # Warm index answering batches concurrently, out of order.
        results = [None] * len(batches)
        errors = []

        def work(slot):
            try:
                times, sids, _ = batches[slot]
                results[slot] = index.query(times, sids, Mode.LINEAR)
            except BaseException as error:  # pragma: no cover - reported
                errors.append(error)

        threads = [threading.Thread(target=work, args=(i,))
                   for i in range(len(batches))]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(errors, [])
        for cold_result, warm_result in zip(cold, results):
            assert_results_equal(self, cold_result, warm_result, "cold vs warm")
            check_invariants(self, warm_result)


class EndpointTests(unittest.TestCase):
    def test_endpoints_consistent_both_modes(self):
        dataset = build_dataset(series_count=2, records_per_series=6,
                                duplicate_fraction=0.2, seed=2)
        index = AlignIndex(dataset.timestamps, dataset.values,
                           dataset.series, dataset.gaps, dataset.max_gap)
        reference = ReferenceIndex(dataset.timestamps, dataset.values,
                                   dataset.series, dataset.gaps,
                                   dataset.max_gap)
        for sid in reference.series_ids():
            times = reference._series[sid][0]
            probes = [times[0], times[-1],
                      times[0] - 1e-6, times[-1] + 1e-6,
                      math.nextafter(times[0], -math.inf),
                      math.nextafter(times[-1], math.inf)]
            for mode in (Mode.HOLD, Mode.LINEAR):
                expected = reference.query(array("d", probes),
                                           array("q", [sid] * len(probes)),
                                           mode)
                got = index.query(array("d", probes),
                                  array("q", [sid] * len(probes)), mode)
                assert_results_equal(self, expected, got, f"endpoint {sid}")
                for value, position, kind, missing in zip(
                        got.values, got.positions, got.kinds, got.missing):
                    if missing == 0:
                        self.assertIn(kind, (KIND_EXACT, KIND_HOLD,
                                             KIND_INTERP))
                        self.assertGreaterEqual(position, 0)

    def test_no_extrapolation_past_either_end(self):
        # The precise worry in the prompt: never invent a reading across an
        # outage.  Any query beyond the last or before the first record of a
        # series must be marked missing, in every mode.
        dataset = build_dataset(series_count=1, records_per_series=5,
                                seed=8)
        index = AlignIndex(dataset.timestamps, dataset.values,
                           dataset.series)
        low = min(dataset.timestamps) - 1.0
        high = max(dataset.timestamps) + 1.0
        for mode in (Mode.HOLD, Mode.LINEAR):
            for q in (low, high, math.inf, -math.inf):
                result = query(index, [q], mode)
                self.assertEqual(result.missing[0], 1, f"{mode} {q}")


class DuplicateTimeTests(unittest.TestCase):
    def test_duplicate_run_answers_one_consistent_record(self):
        ts = [0.0, 5.0, 5.0, 5.0, 9.0]
        vs = [1.0, 2.0, 4.0, 8.0, 16.0]
        index = AlignIndex(array("d", ts), array("d", vs), array("q", [0] * 5))
        reference = ReferenceIndex(ts, vs, [0] * 5)
        for mode in (Mode.HOLD, Mode.LINEAR):
            for q in (4.0, 5.0, 6.0):
                one = index.query_one(q, 0, mode)
                two = reference.query_one(q, 0, mode)
                self.assertEqual(one[1:], two[1:])
        # Time 5 resolves to the last upload, position 3, value 8.
        self.assertEqual(index.query_one(5.0, 0, Mode.LINEAR)[0], 8.0)
        self.assertEqual(index.query_one(5.0, 0, Mode.LINEAR)[1], 3)

    def test_duplicate_runs_do_not_shift_brackets(self):
        # Duplicate-heavy upload with gaps: the bracket chosen for q must use
        # the surviving distinct timestamps, never a dropped duplicate.
        dataset = build_dataset(series_count=2, records_per_series=30,
                                duplicate_fraction=0.9, gaps_per_series=1,
                                seed=42)
        index = AlignIndex(dataset.timestamps, dataset.values,
                           dataset.series, dataset.gaps, dataset.max_gap)
        reference = ReferenceIndex(dataset.timestamps, dataset.values,
                                   dataset.series, dataset.gaps,
                                   dataset.max_gap)
        times, sids = build_queries(dataset, 600, seed=42)
        for mode in (Mode.HOLD, Mode.LINEAR):
            assert_results_equal(self,
                                 reference.query(times, sids, mode),
                                 index.query(times, sids, mode),
                                 f"dups {mode}")


class DiscontinuitySymmetryTests(unittest.TestCase):
    def test_same_flag_either_side_of_gap(self):
        # A record on each side, a declared gap between them: queries at the
        # same offsets before and after the gap must agree.
        index = AlignIndex(array("d", [0.0, 10.0]), array("d", [1.0, 2.0]),
                           array("q", [0, 0]), [Gap(0, 4.0, 6.0)])
        for mode in (Mode.HOLD, Mode.LINEAR):
            for before, after in ((3.5, 6.5), (3.0, 7.0), (3.999, 6.001)):
                left = index.query_one(before, 0, mode)
                right = index.query_one(after, 0, mode)
                self.assertEqual(left[4], right[4])
                self.assertEqual(left[5], right[5])
                self.assertEqual(left[3], right[3])


@unittest.skipUnless(native_available(), "native fast path not built")
class ReferenceAgreementTests(unittest.TestCase):
    def test_all_categories_agree(self):
        dataset = build_dataset(series_count=3, records_per_series=100,
                                duplicate_fraction=0.3, nan_fraction=0.05,
                                gaps_per_series=2, max_gap=4.0, seed=6)
        fast = AlignIndex(dataset.timestamps, dataset.values,
                          dataset.series, dataset.gaps, dataset.max_gap)
        slow = ReferenceIndex(dataset.timestamps, dataset.values,
                              dataset.series, dataset.gaps, dataset.max_gap)
        times, sids = build_queries(dataset, 2000, seed=6)
        for mode in (Mode.HOLD, Mode.LINEAR):
            assert_results_equal(self, slow.query(times, sids, mode),
                                 fast.query(times, sids, mode), str(mode))


if __name__ == "__main__":
    unittest.main()
