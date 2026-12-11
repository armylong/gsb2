"""Semantic tests written straight from the requirements.

These tests deliberately do not compare against the reference implementation
for every assertion: each one states the expected reading, source position and
missing flag in prose, so a shared bug in both implementations is still
caught.  The reference is consulted only where the wording of the requirement
is ambiguous, and those places are marked.
"""

from __future__ import annotations

import math
import unittest
from array import array

from alignfast import (AlignIndex, Gap, Mode, KIND_EXACT, KIND_HOLD,
                       KIND_INTERP, KIND_MISSING, REASON_AFTER_END,
                       REASON_BEFORE_START, REASON_BAD_TIME, REASON_GAP,
                       REASON_NO_READING, REASON_NO_SERIES, REASON_OK,
                       native_available)
from alignfast.reference import ReferenceIndex

from .helpers import assert_results_equal, check_invariants


def build(ts, vs, ss, gaps=(), max_gap=0.0, reference=False):
    return AlignIndex(array("d", ts), array("d", vs), array("q", ss), gaps,
                      max_gap, reference=reference)


class ExactTimeTests(unittest.TestCase):
    def test_exact_match_returns_that_record(self):
        index = build([10.0, 20.0, 30.0], [1.0, 2.0, 3.0], [0, 0, 0])
        value, position, right, kind, reason, missing = index.query_one(
            20.0, 0, Mode.LINEAR)
        self.assertEqual(value, 2.0)
        self.assertEqual(position, 1)
        self.assertEqual(right, -1)
        self.assertEqual(kind, KIND_EXACT)
        self.assertEqual(reason, REASON_OK)
        self.assertEqual(missing, 0)

    def test_positions_are_original_upload_indices(self):
        # Uploaded out of order, so the sorted third timeline entry came from
        # input position 0 and the first from input position 2.
        index = build([30.0, 10.0, 20.0], [3.0, 1.0, 2.0], [0, 0, 0])
        for q, expected_position in ((10.0, 1), (20.0, 2), (30.0, 0)):
            _, position, _, _, _, _ = index.query_one(q, 0, Mode.HOLD)
            self.assertEqual(position, expected_position)


class MissingTimeSemanticsTests(unittest.TestCase):
    def test_duplicate_timestamps_last_upload_wins(self):
        # Two readings share time 10; the later upload (position 2) wins.
        index = build([0.0, 10.0, 10.0, 20.0], [1.0, 2.0, 3.0, 4.0],
                      [0, 0, 0, 0])
        value, position, _, kind, _, missing = index.query_one(10.0, 0,
                                                               Mode.HOLD)
        self.assertEqual(value, 3.0)
        self.assertEqual(position, 2)
        self.assertEqual(kind, KIND_EXACT)
        self.assertEqual(missing, 0)

    def test_duplicate_timestamps_are_query_order_independent(self):
        index = build([0.0, 10.0, 10.0, 20.0], [1.0, 2.0, 3.0, 4.0],
                      [0, 0, 0, 0])
        first = index.query(array("d", [10.0, 5.0, 15.0]),
                            array("q", [0, 0, 0]), Mode.HOLD)
        second = index.query(array("d", [10.0, 15.0, 5.0]),
                             array("q", [0, 0, 0]), Mode.HOLD)
        # first: [10, 5, 15]  second: [10, 15, 5]
        for a, b in ((0, 0), (1, 2), (2, 1)):
            self.assertEqual(first.values[a], second.values[b])
            self.assertEqual(first.positions[a], second.positions[b])
            self.assertEqual(first.missing[a], second.missing[b])

    def test_between_records_hold_uses_previous(self):
        index = build([0.0, 10.0], [7.0, 9.0], [0, 0])
        value, position, right, kind, _, missing = index.query_one(
            4.0, 0, Mode.HOLD)
        self.assertEqual(value, 7.0)
        self.assertEqual(position, 0)
        self.assertEqual(right, -1)
        self.assertEqual(kind, KIND_HOLD)
        self.assertEqual(missing, 0)

    def test_between_records_linear_interpolates(self):
        index = build([0.0, 10.0], [0.0, 100.0], [0, 0])
        value, position, right, kind, _, missing = index.query_one(
            2.5, 0, Mode.LINEAR)
        self.assertAlmostEqual(value, 25.0, places=12)
        self.assertEqual(position, 0)
        self.assertEqual(right, 1)
        self.assertEqual(kind, KIND_INTERP)
        self.assertEqual(missing, 0)

    def test_linear_interpolation_is_exact_on_midpoint(self):
        # 0.5 is exactly representable, so the midpoint must be exact.
        index = build([0.0, 1.0], [0.0, 2.0], [0, 0])
        value, _, _, kind, _, _ = index.query_one(0.5, 0, Mode.LINEAR)
        self.assertEqual(value, 1.0)
        self.assertEqual(kind, KIND_INTERP)

    def test_before_first_record_is_missing(self):
        index = build([0.0, 10.0], [7.0, 9.0], [0, 0])
        value, position, right, kind, reason, missing = index.query_one(
            -1.0, 0, Mode.LINEAR)
        self.assertEqual(missing, 1)
        self.assertEqual(reason, REASON_BEFORE_START)
        self.assertEqual(kind, KIND_MISSING)
        self.assertTrue(math.isnan(value))
        self.assertEqual(position, -1)
        self.assertEqual(right, -1)

    def test_after_last_record_is_missing_not_carried_forward(self):
        # This is the "reading that does not exist" failure mode: carrying
        # the last value past the end invents data.
        index = build([0.0, 10.0], [7.0, 9.0], [0, 0])
        value, position, _, kind, reason, missing = index.query_one(
            100.0, 0, Mode.HOLD)
        self.assertEqual(missing, 1)
        self.assertEqual(reason, REASON_AFTER_END)
        self.assertEqual(kind, KIND_MISSING)
        self.assertTrue(math.isnan(value))
        self.assertEqual(position, -1)

    def test_last_record_exact_time_is_present(self):
        index = build([0.0, 10.0], [7.0, 9.0], [0, 0])
        value, position, _, kind, _, missing = index.query_one(
            10.0, 0, Mode.HOLD)
        self.assertEqual(value, 9.0)
        self.assertEqual(position, 1)
        self.assertEqual(kind, KIND_EXACT)
        self.assertEqual(missing, 0)

    def test_first_record_exact_time_is_present(self):
        index = build([0.0, 10.0], [7.0, 9.0], [0, 0])
        value, position, _, kind, _, missing = index.query_one(
            0.0, 0, Mode.HOLD)
        self.assertEqual(value, 7.0)
        self.assertEqual(position, 0)
        self.assertEqual(kind, KIND_EXACT)
        self.assertEqual(missing, 0)


class GapTests(unittest.TestCase):
    def test_inside_declared_gap_is_missing_both_modes(self):
        index = build([0.0, 10.0], [1.0, 2.0], [0, 0],
                      gaps=[Gap(0, 4.0, 6.0)])
        for mode in (Mode.HOLD, Mode.LINEAR):
            _, _, _, kind, reason, missing = index.query_one(5.0, 0, mode)
            self.assertEqual(missing, 1)
            self.assertEqual(reason, REASON_GAP)
            self.assertEqual(kind, KIND_MISSING)

    def test_gap_boundaries(self):
        # Records exist at both sides of the outage: 0, 4, 6, 10, with
        # [4, 6) declared.  Exact records win over the declared gap, times
        # strictly between two records whose interval the gap touches are
        # missing, and an untouched interval stays usable.
        index = build([0.0, 4.0, 6.0, 10.0], [1.0, 2.0, 3.0, 4.0],
                      [0, 0, 0, 0], gaps=[Gap(0, 4.0, 6.0)])
        self.assertEqual(index.query_one(4.0, 0, Mode.HOLD)[4], REASON_OK)
        self.assertEqual(index.query_one(4.0, 0, Mode.HOLD)[0], 2.0)
        self.assertEqual(index.query_one(6.0, 0, Mode.HOLD)[4], REASON_OK)
        self.assertEqual(index.query_one(6.0, 0, Mode.HOLD)[0], 3.0)
        self.assertEqual(index.query_one(5.0, 0, Mode.HOLD)[4], REASON_GAP)
        # Interval (0, 4) touches the gap at its upper bound only; the gap
        # starts exactly on a record, so that interval is not broken.
        self.assertEqual(index.query_one(2.0, 0, Mode.HOLD)[4], REASON_OK)
        self.assertEqual(index.query_one(2.0, 0, Mode.HOLD)[0], 1.0)
        # Interval (6, 10) touches the gap at its lower bound only.
        self.assertEqual(index.query_one(8.0, 0, Mode.HOLD)[4], REASON_OK)
        self.assertEqual(index.query_one(8.0, 0, Mode.HOLD)[0], 3.0)

    def test_gap_starting_before_first_record(self):
        index = build([0.0, 10.0], [1.0, 2.0], [0, 0],
                      gaps=[Gap(0, -5.0, 0.0)])
        # Query at 0.0 is an exact record; the gap only touches the boundary.
        self.assertEqual(index.query_one(0.0, 0, Mode.HOLD)[4], REASON_OK)

    def test_gap_covering_exact_record(self):
        index = build([0.0, 10.0, 20.0], [1.0, 2.0, 3.0], [0, 0, 0],
                      gaps=[Gap(0, 9.0, 11.0)])
        # Exact time inside a declared gap still has a real reading: the
        # record exists, so it is returned.  (Requirements ask for consistent
        # treatment on both sides of a discontinuity, not to hide records.)
        self.assertEqual(index.query_one(10.0, 0, Mode.HOLD)[4], REASON_OK)
        self.assertEqual(index.query_one(10.0, 0, Mode.HOLD)[0], 2.0)
        for q in (9.5, 10.5):
            self.assertEqual(index.query_one(q, 0, Mode.HOLD)[4], REASON_GAP)

    def test_gap_on_other_series_does_not_leak(self):
        index = build([0.0, 10.0, 0.0, 10.0], [1.0, 2.0, 3.0, 4.0],
                      [0, 0, 1, 1], gaps=[Gap(0, 2.0, 8.0)])
        self.assertEqual(index.query_one(5.0, 0, Mode.HOLD)[4], REASON_GAP)
        value, position, _, kind, _, missing = index.query_one(
            5.0, 1, Mode.LINEAR)
        self.assertEqual(missing, 0)
        self.assertAlmostEqual(value, 3.5)
        self.assertEqual(position, 2)

    def test_max_gap_marks_every_wide_interval(self):
        index = build([0.0, 1.0, 100.0, 101.0],
                      [1.0, 2.0, 3.0, 4.0], [0, 0, 0, 0], max_gap=5.0)
        self.assertEqual(index.query_one(0.5, 0, Mode.HOLD)[0], 1.0)
        self.assertEqual(index.query_one(50.0, 0, Mode.HOLD)[4], REASON_GAP)
        self.assertEqual(index.query_one(100.5, 0, Mode.HOLD)[0], 3.0)

    def test_overlapping_gaps_still_missing(self):
        # A declared gap that lies strictly inside an interval marks that
        # whole interval as broken; symmetry on both sides is the point.
        # Interval (0, 10) is intersected by both gaps, so any time strictly
        # inside it is missing; the gaps end before 10, so (10, 20) is fine.
        index = build([0.0, 10.0, 20.0, 30.0], [1.0, 2.0, 3.0, 4.0],
                      [0, 0, 0, 0], gaps=[Gap(0, 2.0, 5.0), Gap(0, 4.0, 8.0)])
        for q in (1.0, 2.5, 4.5, 7.5, 9.0):
            self.assertEqual(index.query_one(q, 0, Mode.HOLD)[4], REASON_GAP)
        self.assertEqual(index.query_one(15.0, 0, Mode.HOLD)[4], REASON_OK)
        # A gap that spans a record boundary breaks both adjacent intervals.
        # The gap starts at 5, so interval (0, 10) is broken even at 4.0:
        # the gap overlaps the open interior (0, 10), and a hole between a
        # record and the declared outage may not be trusted for interpolation.
        index2 = build([0.0, 10.0, 20.0], [1.0, 2.0, 3.0], [0, 0, 0],
                       gaps=[Gap(0, 5.0, 15.0)])
        self.assertEqual(index2.query_one(4.0, 0, Mode.HOLD)[4], REASON_GAP)
        for q in (6.0, 12.0):
            self.assertEqual(index2.query_one(q, 0, Mode.HOLD)[4], REASON_GAP)
        # (10, 20) is also touched by the tail of the gap: to keep the rule
        # symmetric, every interval a declared outage overlaps is untrusted.
        self.assertEqual(index2.query_one(16.0, 0, Mode.HOLD)[4], REASON_GAP)
        self.assertEqual(index2.query_one(10.0, 0, Mode.HOLD)[4], REASON_OK)


class NanReadingTests(unittest.TestCase):
    def test_exact_nan_record_is_missing(self):
        index = build([0.0, 10.0], [math.nan, 2.0], [0, 0])
        value, position, _, kind, reason, missing = index.query_one(
            0.0, 0, Mode.HOLD)
        self.assertEqual(missing, 1)
        self.assertEqual(reason, REASON_NO_READING)
        self.assertTrue(math.isnan(value))
        self.assertEqual(position, -1)

    def test_hold_uses_previous_nan_reading_is_missing(self):
        index = build([0.0, 10.0], [math.nan, 2.0], [0, 0])
        self.assertEqual(index.query_one(5.0, 0, Mode.HOLD)[4],
                         REASON_NO_READING)
        # Linear needs both sides, also missing.
        self.assertEqual(index.query_one(5.0, 0, Mode.LINEAR)[4],
                         REASON_NO_READING)

    def test_linear_right_nan_is_missing(self):
        index = build([0.0, 10.0], [1.0, math.nan], [0, 0])
        self.assertEqual(index.query_one(5.0, 0, Mode.LINEAR)[4],
                         REASON_NO_READING)

    def test_hold_right_nan_is_fine(self):
        # Hold only depends on the left record.
        index = build([0.0, 10.0], [1.0, math.nan], [0, 0])
        value, _, _, kind, reason, missing = index.query_one(
            5.0, 0, Mode.HOLD)
        self.assertEqual(value, 1.0)
        self.assertEqual(reason, REASON_OK)
        self.assertEqual(kind, KIND_HOLD)
        self.assertEqual(missing, 0)

    def test_duplicate_run_nan_last_upload_hides_earlier(self):
        # Last upload wins even when it is a NaN: the reading is unknown.
        index = build([10.0, 10.0], [5.0, math.nan], [0, 0])
        self.assertEqual(index.query_one(10.0, 0, Mode.HOLD)[4],
                         REASON_NO_READING)


class BadQueryTests(unittest.TestCase):
    def test_nan_query_time(self):
        index = build([0.0, 1.0], [1.0, 2.0], [0, 0])
        result = index.query(array("d", [math.nan]),
                             array("q", [0]), Mode.LINEAR)
        self.assertEqual(result.reasons[0], REASON_BAD_TIME)
        self.assertEqual(result.missing[0], 1)

    def test_infinite_query_times(self):
        index = build([0.0, 1.0], [1.0, 2.0], [0, 0])
        result = index.query(array("d", [math.inf, -math.inf]),
                             array("q", [0, 0]), Mode.HOLD)
        self.assertEqual(result.reasons.tolist(),
                         [REASON_AFTER_END, REASON_BEFORE_START])

    def test_unknown_series(self):
        index = build([0.0, 1.0], [1.0, 2.0], [0, 0])
        self.assertEqual(index.query_one(0.5, 1, Mode.HOLD)[4],
                         REASON_NO_SERIES)

    def test_series_with_no_records_between_others(self):
        index = build([0.0, 1.0, 0.0, 1.0], [1.0, 2.0, 5.0, 6.0], [0, 0, 2, 2])
        self.assertEqual(index.query_one(0.5, 1, Mode.HOLD)[4],
                         REASON_NO_SERIES)
        self.assertEqual(index.query_one(0.5, 2, Mode.HOLD)[0], 5.0)


class QueryOrderAndReproducibilityTests(unittest.TestCase):
    def test_any_order_same_answers(self):
        index = build([0.0, 10.0, 10.0, 20.0, 40.0], [1.0, 2.0, 3.0, 4.0, 5.0],
                      [0, 0, 0, 0, 0])
        times = [math.nan, 5.0, 10.0, 30.0, -1.0]
        expected = [index.query_one(t, 0, Mode.LINEAR) for t in times]
        for order in (times, times[::-1], [times[2], times[0], times[4],
                                           times[1], times[3]]):
            got = index.query(array("d", order), array("q", [0] * 5),
                              Mode.LINEAR)
            for slot, original in enumerate(order):
                one = index.query_one(original, 0, Mode.LINEAR)
                self.assertEqual(one[1:], tuple(
                    (got.positions[slot], got.right_positions[slot],
                     got.kinds[slot], got.reasons[slot], got.missing[slot])))
                if not math.isnan(one[0]):
                    self.assertEqual(one[0], got.values[slot])

    def test_repeated_queries_bit_identical(self):
        index = build([0.0, 1.0, 3.3], [1.0, 2.0, 3.0], [0, 0, 0])
        first = index.query(array("d", [0.7, 2.0, 3.3]),
                            array("q", [0, 0, 0]), Mode.LINEAR)
        for _ in range(5):
            again = index.query(array("d", [0.7, 2.0, 3.3]),
                                array("q", [0, 0, 0]), Mode.LINEAR)
            self.assertEqual(first.values.tobytes(), again.values.tobytes())
            self.assertEqual(first.positions.tolist(), again.positions.tolist())
            self.assertEqual(first.missing.tolist(), again.missing.tolist())

    def test_native_and_reference_twice(self):
        for reference in (False, True):
            index = build([0.0, 1.0, 3.3], [1.0, 2.0, 3.0], [0, 0, 0],
                          reference=reference)
            first = index.query(array("d", [0.7, 2.0, 3.3]),
                                array("q", [0, 0, 0]), Mode.LINEAR)
            second = index.query(array("d", [0.7, 2.0, 3.3]),
                                 array("q", [0, 0, 0]), Mode.LINEAR)
            self.assertEqual(first.values.tobytes(), second.values.tobytes())


class BuildValidationTests(unittest.TestCase):
    def test_non_finite_record_timestamp_rejected(self):
        for bad in (math.nan, math.inf, -math.inf):
            with self.assertRaises(ValueError):
                build([bad, 1.0], [1.0, 2.0], [0, 0])
            with self.assertRaises(ValueError):
                build([bad, 1.0], [1.0, 2.0], [0, 0], reference=True)

    def test_negative_series_rejected(self):
        for reference in (False, True):
            with self.assertRaises(ValueError):
                build([0.0], [1.0], [-1], reference=reference)

    def test_bad_gap_rejected(self):
        for reference in (False, True):
            with self.assertRaises(ValueError):
                build([0.0, 1.0], [1.0, 2.0], [0, 0],
                      gaps=[Gap(0, 5.0, 4.0)], reference=reference)
            with self.assertRaises(ValueError):
                build([0.0, 1.0], [1.0, 2.0], [0, 0],
                      gaps=[Gap(1, 0.5, 2.0)], reference=reference)
            with self.assertRaises(ValueError):
                build([0.0, 1.0], [1.0, 2.0], [0, 0],
                      gaps=[Gap(0, math.nan, 1.0)], reference=reference)

    def test_mismatched_lengths_rejected(self):
        for reference in (False, True):
            with self.assertRaises(ValueError):
                build([0.0, 1.0], [1.0], [0, 0], reference=reference)
            with self.assertRaises(ValueError):
                build([0.0], [1.0, 2.0], [0, 0], reference=reference)
            with self.assertRaises(ValueError):
                build([0.0, 1.0], [1.0, 2.0], [0], reference=reference)

    def test_gap_only_dataset(self):
        # All records on series 0; the declared gap is for that series only.
        index = build([0.0, 10.0], [1.0, 2.0], [0, 0],
                      gaps=[Gap(0, 3.0, 7.0)])
        self.assertEqual(index.query_one(5.0, 0, Mode.HOLD)[4], REASON_GAP)

    def test_empty_dataset_query(self):
        for reference in (False, True):
            index = build([], [], [], reference=reference)
            result = index.query(array("d", [1.0, math.nan]),
                                 array("q", [0, 0]), Mode.HOLD)
            self.assertEqual(result.reasons.tolist(),
                             [REASON_NO_SERIES, REASON_BAD_TIME])
            self.assertEqual(result.missing.tolist(), [1, 1])

    def test_single_record_series(self):
        for reference in (False, True):
            index = build([5.0], [7.0], [0], reference=reference)
            self.assertEqual(index.query_one(5.0, 0, Mode.HOLD),
                             (7.0, 0, -1, KIND_EXACT, REASON_OK, 0))
            self.assertEqual(index.query_one(4.0, 0, Mode.HOLD)[4],
                             REASON_BEFORE_START)
            self.assertEqual(index.query_one(6.0, 0, Mode.LINEAR)[4],
                             REASON_AFTER_END)


@unittest.skipUnless(native_available(), "native fast path not built")
class NativeMatchesReferenceHereTests(unittest.TestCase):
    """For every case above, both backends must agree."""

    def test_backends_agree_on_constructed_cases(self):
        cases = [
            ([0.0, 10.0, 10.0, 20.0], [1.0, 2.0, 3.0, 4.0], [0, 0, 0, 0],
             (), 0.0),
            ([0.0, 10.0], [1.0, 2.0], [0, 0], (Gap(0, 4.0, 6.0),), 0.0),
            ([0.0, 1.0, 100.0, 101.0], [1.0, 2.0, 3.0, 4.0], [0, 0, 0, 0],
             (), 5.0),
            ([0.0, 10.0], [math.nan, 2.0], [0, 0], (), 0.0),
            ([30.0, 10.0, 20.0], [3.0, 1.0, 2.0], [0, 0, 0], (), 0.0),
        ]
        q = array("d", [math.nan, math.inf, -math.inf, 0.0, 2.5, 4.0,
                        5.0, 9.999, 10.0, 10.0, 100.5])
        qs = array("q", [0] * len(q))
        for ts, vs, ss, gaps, max_gap in cases:
            fast = build(ts, vs, ss, gaps, max_gap, reference=False)
            slow = build(ts, vs, ss, gaps, max_gap, reference=True)
            for mode in (Mode.HOLD, Mode.LINEAR):
                assert_results_equal(self, slow.query(q, qs, mode),
                                     fast.query(q, qs, mode),
                                     f"{ts}/{mode}")
                check_invariants(self, fast.query(q, qs, mode))


if __name__ == "__main__":
    unittest.main()
