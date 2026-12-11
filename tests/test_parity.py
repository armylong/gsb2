"""Parity: the native fast path must match the Python reference exactly."""

from __future__ import annotations

import math
import unittest
from array import array

from alignfast import AlignIndex, Mode, native_available
from alignfast.reference import ReferenceIndex
from .datasets import build_dataset, build_queries
from .helpers import assert_results_equal, check_invariants, make_index


CASES = {
    "empty": dict(series_count=0, records_per_series=0),
    "single": dict(series_count=1, records_per_series=1),
    "two": dict(series_count=1, records_per_series=2),
    "plain": dict(series_count=3, records_per_series=200),
    "duplicates": dict(series_count=2, records_per_series=150,
                       duplicate_fraction=0.6),
    "nans": dict(series_count=2, records_per_series=150, nan_fraction=0.2),
    "gaps": dict(series_count=3, records_per_series=200, gaps_per_series=3),
    "maxgap": dict(series_count=2, records_per_series=100, max_gap=1.5),
    "everything": dict(series_count=4, records_per_series=100,
                       duplicate_fraction=0.4, nan_fraction=0.1,
                       gaps_per_series=2, max_gap=3.0),
    "big-sentinel": dict(series_count=2, records_per_series=50,
                         huge_sentinel=True, gaps_per_series=1),
    "many-series": dict(series_count=50, records_per_series=10),
}


@unittest.skipUnless(native_available(), "native fast path not built")
class ParityTests(unittest.TestCase):
    def check_case(self, name, dataset, modes=(Mode.HOLD, Mode.LINEAR)):
        fast = AlignIndex(dataset.timestamps, dataset.values, dataset.series,
                          dataset.gaps, dataset.max_gap)
        slow = ReferenceIndex(dataset.timestamps, dataset.values,
                              dataset.series, dataset.gaps, dataset.max_gap)
        q_times, q_series = build_queries(dataset, 500, seed=hash(name) & 0xFFFF)
        for mode in modes:
            expected = slow.query(q_times, q_series, mode)
            actual = fast.query(q_times, q_series, mode)
            assert_results_equal(self, expected, actual, f"{name}/{mode}")
            check_invariants(self, actual)

    def test_all_cases(self):
        for name, kwargs in CASES.items():
            with self.subTest(case=name):
                dataset = build_dataset(**kwargs, seed=len(name))
                self.check_case(name, dataset)

    def test_empty_series_queries(self):
        dataset = build_dataset(series_count=3, records_per_series=2)
        fast = AlignIndex(dataset.timestamps, dataset.values, dataset.series,
                          (), 0.0)
        slow = ReferenceIndex(dataset.timestamps, dataset.values,
                              dataset.series)
        # Series 5 does not exist at all.
        q_times = array("d", [0.0, 1.0, float("nan")])
        q_series = array("q", [5, 5, 5])
        for mode in (Mode.HOLD, Mode.LINEAR):
            assert_results_equal(self, slow.query(q_times, q_series, mode),
                                 fast.query(q_times, q_series, mode),
                                 "unknown series")

    def test_empty_query_batch(self):
        dataset = build_dataset(series_count=2, records_per_series=10)
        for reference in (False, True):
            index = make_index(dataset.timestamps, dataset.values,
                               dataset.series, reference=reference)
            result = index.query(array("d"), array("q"), Mode.LINEAR)
            self.assertEqual(len(result), 0)
            self.assertEqual(result.values.typecode, "d")

    def test_case_matrix_and_harness(self):
        # The harness must be exhaustive enough to exercise every kind and
        # every reason at least once across the case matrix.
        seen_kinds = set()
        seen_reasons = set()
        for name, kwargs in CASES.items():
            dataset = build_dataset(**kwargs, seed=17)
            index = make_index(dataset.timestamps, dataset.values,
                               dataset.series, dataset.gaps, dataset.max_gap,
                               reference=False)
            q_times, q_series = build_queries(dataset, 300, seed=3)
            for mode in (Mode.HOLD, Mode.LINEAR):
                result = index.query(q_times, q_series, mode)
                seen_kinds.update(result.kinds)
                seen_reasons.update(result.reasons)
        self.assertEqual(seen_kinds, {0, 1, 2, 3},
                         f"kinds covered: {seen_kinds}")
        self.assertEqual(seen_reasons, {0, 1, 2, 3, 4, 5, 6},
                         f"reasons covered: {seen_reasons}")


@unittest.skipUnless(native_available(), "native fast path not built")
class DuplicateOrderTests(unittest.TestCase):
    """Duplicate handling must not depend on upload order permutations."""

    def test_permutation_invariance(self):
        import random
        base = build_dataset(series_count=2, records_per_series=50,
                             duplicate_fraction=0.8, seed=11)
        # A permutation is only "same data" when it does not reorder records
        # that share a timestamp: the duplicate tie-break is defined on the
        # relative upload order, so shuffling within a run changes the data.
        # Move whole duplicate runs as units, preserving their order per run.
        perm = []
        for sid in range(int(max(base.series)) + 1):
            records = [(base.timestamps[i], i) for i in range(len(base))
                       if base.series[i] == sid]
            records.sort(key=lambda pair: (pair[0], pair[1]))
            runs = []
            for stamp, i in records:
                if not runs or runs[-1][0] != stamp:
                    runs.append((stamp, [i]))
                else:
                    runs[-1][1].append(i)
            rng = random.Random(4 + sid)
            rng.shuffle(runs)
            for _stamp, positions in runs:
                perm.extend(positions)
        permuted = base.copy_with(
            timestamps=[base.timestamps[i] for i in perm],
            values=[base.values[i] for i in perm],
            series=[base.series[i] for i in perm],
        )
        q_times, q_series = build_queries(base, 300, seed=5)
        a = make_index(base.timestamps, base.values, base.series, reference=False)
        b = make_index(permuted.timestamps, permuted.values, permuted.series,
                       reference=False)
        a_ref = make_index(base.timestamps, base.values, base.series,
                           reference=True)
        for mode in (Mode.HOLD, Mode.LINEAR):
            ra = a.query(q_times, q_series, mode)
            rb = b.query(q_times, q_series, mode)
            rr = a_ref.query(q_times, q_series, mode)
            # Values and missing flags must be identical; source positions
            # may legitimately differ (they point at the winning upload).
            for i in range(len(ra)):
                if math.isnan(ra.values[i]):
                    self.assertTrue(math.isnan(rb.values[i]))
                else:
                    self.assertEqual(ra.values[i], rb.values[i])
                self.assertEqual(ra.missing[i], rb.missing[i])
                self.assertEqual(ra.kinds[i], rb.kinds[i])
            assert_results_equal(self, rr, ra, "base->ref")


if __name__ == "__main__":
    unittest.main()
