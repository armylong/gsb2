"""API-shape tests: results are box-free arrays, batches may be empty, and
introspection works identically on both backends."""

from __future__ import annotations

import math
import unittest
from array import array

from alignfast import (AlignIndex, KIND_EXACT, KIND_HOLD, KIND_INTERP,
                       KIND_MISSING, REASON_GAP, REASON_OK, Mode)
from alignfast.reference import ReferenceIndex


class ResultShapeTests(unittest.TestCase):
    def test_columns_are_arrays_with_expected_typecodes(self):
        index = AlignIndex(array("d", [0.0, 10.0]), array("d", [0.0, 100.0]),
                           array("q", [0, 0]))
        result = index.query(array("d", [2.5, 20.0]), array("q", [0, 0]),
                             Mode.LINEAR)
        self.assertEqual(result.values.typecode, "d")
        self.assertEqual(result.positions.typecode, "q")
        self.assertEqual(result.right_positions.typecode, "q")
        self.assertEqual(result.kinds.typecode, "B")
        self.assertEqual(result.reasons.typecode, "B")
        self.assertEqual(result.missing.typecode, "B")
        self.assertEqual(len(result), 2)
        self.assertEqual(result.mode, Mode.LINEAR)

    def test_empty_batch_types(self):
        index = AlignIndex(array("d", [0.0]), array("d", [1.0]),
                           array("q", [0]))
        result = index.query(array("d"), array("q"), Mode.HOLD)
        self.assertEqual(len(result), 0)
        self.assertEqual(result.values.typecode, "d")
        self.assertEqual(result.missing.typecode, "B")

    def test_empty_dataset(self):
        for reference in (False, True):
            index = AlignIndex(array("d"), array("d"), array("q"),
                               reference=reference)
            result = index.query(array("d", [0.0, math.nan]),
                                 array("q", [0, 0]), Mode.LINEAR)
            self.assertEqual(result.reasons.tolist(), [5, 6])

    def test_sequence_inputs_accepted(self):
        index = AlignIndex([0.0, 1.0], [10.0, 20.0], [0, 0])
        result = index.query([0.5], [0], "hold")
        self.assertEqual(result.values[0], 10.0)
        self.assertEqual(result.kinds[0], KIND_HOLD)

    def test_numpy_input_when_available(self):
        try:
            import numpy as np
        except ImportError:
            self.skipTest("numpy not installed")
        times = np.array([0.0, 10.0], dtype=np.float64)
        values = np.array([0.0, 100.0], dtype=np.float64)
        series = np.array([0, 0], dtype=np.int64)
        index = AlignIndex(times, values, series)
        self.assertEqual(index.query_one(2.5, 0, Mode.LINEAR)[0], 25.0)

    def test_mismatched_query_lengths(self):
        index = AlignIndex(array("d", [0.0]), array("d", [1.0]),
                           array("q", [0]))
        with self.assertRaises(ValueError):
            index.query(array("d", [0.0, 1.0]), array("q", [0]), Mode.HOLD)

    def test_invalid_mode(self):
        index = AlignIndex(array("d", [0.0]), array("d", [1.0]),
                           array("q", [0]))
        with self.assertRaises(ValueError):
            index.query(array("d", [0.0]), array("q", [0]), "nearest")

    def test_as_dict_roundtrip(self):
        index = AlignIndex(array("d", [0.0, 10.0]), array("d", [0.0, 100.0]),
                           array("q", [0, 0]))
        payload = index.query(array("d", [2.5]), array("q", [0]),
                              Mode.LINEAR).as_dict()
        self.assertEqual(payload["mode"], "linear")
        self.assertEqual(payload["values"], [25.0])
        self.assertEqual(payload["positions"], [0])
        self.assertEqual(payload["right_positions"], [1])
        self.assertEqual(payload["kinds"], [KIND_INTERP])
        self.assertEqual(payload["reasons"], [REASON_OK])
        self.assertEqual(payload["missing"], [0])

    def test_query_one_tuple(self):
        index = AlignIndex(array("d", [0.0, 10.0]), array("d", [0.0, 100.0]),
                           array("q", [0, 0]))
        value, position, right, kind, reason, missing = index.query_one(
            10.0, 0, Mode.HOLD)
        self.assertEqual((value, position, right, kind, reason, missing),
                         (100.0, 1, -1, KIND_EXACT, REASON_OK, 0))

    def test_introspection_both_backends(self):
        data = ([0.0, 5.0, 5.0, 9.0], [1.0, 2.0, 8.0, 4.0], [0, 0, 0, 0])
        native = AlignIndex(*data)
        python = AlignIndex(*data, reference=True)
        self.assertEqual(native.n_records, python.n_records)
        self.assertEqual(native.n_distinct, python.n_distinct)
        self.assertEqual(native.n_series, python.n_series)
        self.assertEqual(native.n_distinct, 3)

    def test_reference_query_helper(self):
        from alignfast import reference_query
        result = reference_query([0.0, 10.0], [0.0, 100.0], [0, 0],
                                 [2.5, 7.5], [0, 0], mode="linear")
        self.assertEqual(result.values.tolist(), [25.0, 75.0])


if __name__ == "__main__":
    unittest.main()
