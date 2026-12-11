"""Test helpers: dataset properties, semantic invariants, faulthandler setup."""

from __future__ import annotations

import faulthandler
import math
import unittest
from array import array
from typing import List, Optional, Sequence

from alignfast import (AlignIndex, Gap, KIND_EXACT, KIND_HOLD, KIND_INTERP,
                       KIND_MISSING, REASON_AFTER_END, REASON_BEFORE_START,
                       REASON_BAD_TIME, REASON_GAP, REASON_NO_READING,
                       REASON_NO_SERIES, REASON_OK)
from alignfast.reference import ReferenceIndex

faulthandler.enable()


def as_doubles(values) -> array:
    return array("d", values)


def as_ints(values) -> array:
    return array("q", values)


def ref_index(timestamps, values, series, gaps=(), max_gap=0.0) -> ReferenceIndex:
    return ReferenceIndex(timestamps, values, series, gaps, max_gap)


def make_index(timestamps, values, series, gaps=(), max_gap=0.0,
               reference=False) -> AlignIndex:
    return AlignIndex(as_doubles(timestamps), as_doubles(values),
                      as_ints(series), gaps, max_gap, reference=reference)


def assert_results_equal(test: unittest.TestCase, left, right, context: str = ""):
    """Assert two QueryResult objects agree exactly, column by column."""
    test.assertEqual(len(left), len(right), context)
    for column in ("values", "positions", "right_positions", "kinds",
                   "reasons", "missing"):
        a = getattr(left, column)
        b = getattr(right, column)
        test.assertEqual(len(a), len(b), context)
        if column == "values":
            for i in range(len(a)):
                if math.isnan(a[i]):
                    test.assertTrue(math.isnan(b[i]), f"{context} value[{i}]")
                else:
                    test.assertEqual(a[i], b[i], f"{context} value[{i}]")
        else:
            test.assertEqual(a.tolist(), b.tolist(), context)


def check_invariants(test: unittest.TestCase, result, *, strict_positions=True):
    """Structural invariants every QueryResult must satisfy."""
    n = len(result)
    test.assertEqual(len(result.positions), n)
    test.assertEqual(len(result.right_positions), n)
    test.assertEqual(len(result.kinds), n)
    test.assertEqual(len(result.reasons), n)
    test.assertEqual(len(result.missing), n)
    for i in range(n):
        kind = result.kinds[i]
        reason = result.reasons[i]
        missing = result.missing[i]
        test.assertIn(kind, (KIND_EXACT, KIND_HOLD, KIND_INTERP, KIND_MISSING))
        test.assertIn(reason, (REASON_OK, REASON_BEFORE_START, REASON_AFTER_END,
                               REASON_GAP, REASON_NO_READING, REASON_NO_SERIES,
                               REASON_BAD_TIME))
        if missing:
            test.assertEqual(kind, KIND_MISSING)
            test.assertNotEqual(reason, REASON_OK)
            test.assertEqual(result.positions[i], -1)
            test.assertTrue(math.isnan(result.values[i]))
        else:
            test.assertEqual(kind != KIND_MISSING, True)
            test.assertEqual(reason, REASON_OK)
            test.assertGreaterEqual(result.positions[i], 0)
            if kind == KIND_EXACT:
                test.assertEqual(result.right_positions[i], -1)
            elif kind == KIND_INTERP:
                test.assertGreaterEqual(result.right_positions[i], 0)
            elif kind == KIND_HOLD:
                test.assertEqual(result.right_positions[i], -1)


def invariant_check(result, **kwargs):
    """Module-level wrapper so tests can import without a TestCase subclass."""

    class _Checker(unittest.TestCase):
        def runTest(self):
            check_invariants(self, result, **kwargs)

    _Checker().runTest()


def source_value(dataset, result, i, mode):
    """Recompute the expected reading straight from the dataset arrays.

    This is an independent statement of the contract that does not go through
    either implementation: it looks up the recorded source positions and
    re-derives the value from the original upload.
    """
    kind = result.kinds[i]
    if result.missing[i]:
        return None
    position = result.positions[i]
    if kind == KIND_EXACT:
        return dataset.values[position]
    if kind == KIND_HOLD:
        return dataset.values[position]
    if kind == KIND_INTERP:
        right = result.right_positions[i]
        q = dataset.query_times[i]
        # Positions are original input indices; their timestamps must bracket q.
        return dataset.values[position], dataset.values[right]
    return None


def nearest_bracket(dataset, sid: int, q: float):
    """Brute-force bracket of a query: the (t, value, position) pair around q.

    Used by the independent oracle tests below; O(n) on purpose.
    """
    left = None
    right = None
    for i in range(len(dataset.timestamps)):
        if dataset.series[i] != sid:
            continue
        t = dataset.timestamps[i]
        if t <= q:
            if left is None or (t, i) > (left[0], left[2]):
                left = (t, dataset.values[i], i)
        if t > q:
            if right is None or (t, i) < (right[0], right[2]):
                right = (t, dataset.values[i], i)
    return left, right
