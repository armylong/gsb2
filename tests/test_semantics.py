"""Contract tests: hand-computed truth, ties, empty/single points, edges,
missing data, overflow boundaries, coordinate mapping and argument errors."""
from __future__ import annotations

import unittest

import numpy as np

from tests.helpers import assert_results_equal
import toolscan as ts


class TestHandComputed(unittest.TestCase):
    def test_worked_example(self):
        # H = [10,20,30,25,40,40,15,5], T = [0,100,0], p = 1.
        # keys: k0 z1:20; k1 z2:-70; k2 z3:25 -> winner k2 @ grid 3.
        h = np.array([10, 20, 30, 25, 40, 40, 15, 5], dtype=np.int32)
        v = np.ones(8, dtype=np.uint8)
        t = np.array([0, 100, 0], dtype=np.int32)
        r = ts.scan_one(h, t, 1, valid=v)
        row = r.row(0)
        self.assertEqual(row.status, 0)  # TOOLSCAN_STATUS_OK
        self.assertTrue(row.ok)
        self.assertEqual((row.safety, row.point_grid, row.point_index,
                          row.offset, row.tie_count, row.tie),
                         (-25, 3, 3, 2, 1, False))
        self.assertEqual(row.x, 3)

    def test_safety_is_clearance_at_winner(self):
        # H[2]=30 against T[1]=100 gives the controlling worst clearance 70
        # in a configuration where another offset collides harder.
        h = np.array([0, 0, 30, 0], dtype=np.int32)
        t = np.array([0, 100, 0], dtype=np.int32)  # W=3, p=0 -> z 0,1,2
        r = ts.scan_one(h, t, 0)
        # keys: 0-0=0; 0-100=-100; 30-0=30 -> winner z2, safety=-30
        self.assertEqual((r.safety[0], r.point_grid[0], r.offset[0]),
                         (-30, 2, 2))

    def test_flat_top_tie_picks_leftmost_physical(self):
        h = np.array([0, 7, 7, 7, 7, 0, 0], dtype=np.int32)
        t = np.zeros(4, dtype=np.int32)
        r = ts.scan_one(h, t, 1)
        row = r.row(0)
        self.assertEqual((row.point_grid, row.point_index, row.offset,
                           row.tie_count, row.tie, row.safety),
                         (1, 1, 0, 4, True, -7))

    def test_stepped_profile_key_tie(self):
        # T=[3,0,3], H=[10,0,10], p=0 -> keys 7,0,7 -> tie z0/z2, z0 wins.
        h = np.array([10, 0, 10], dtype=np.int32)
        t = np.array([3, 0, 3], dtype=np.int32)
        r = ts.scan_one(h, t, 0)
        self.assertEqual((r.point_grid[0], r.offset[0], r.tie_count[0],
                          bool(r.tie[0]), r.safety[0]),
                         (0, 0, 2, True, -7))

    def test_tie_flag_false_for_unique_max(self):
        h = np.array([1, 9, 3], dtype=np.int32)
        t = np.zeros(3, dtype=np.int32)
        r = ts.scan_one(h, t, 0)
        self.assertEqual((r.point_grid[0], r.tie_count[0], bool(r.tie[0])),
                         (1, 1, False))


class TestEmptyAndSingleton(unittest.TestCase):
    def setUp(self):
        self.h = np.array([1, 2, 3, 4, 5], dtype=np.int32)
        self.v = np.array([1, 0, 1, 0, 1], dtype=np.uint8)
        self.t = np.array([10, 10, 10], dtype=np.int32)

    def test_position_wholly_outside(self):
        r = ts.scan_one(self.h, self.t, 10, valid=self.v)
        self.assertTrue(r.row(0).empty)
        self.assertEqual((r.status[0], r.safety[0], r.point_index[0],
                          r.point_grid[0], r.offset[0], r.tie_count[0],
                          r.tie[0]), (1, 0, -1, -1, -1, 0, 0))

    def test_left_edge_partial_overlap(self):
        r = ts.scan_one(self.h, self.t, -2, valid=self.v)
        row = r.row(0)
        self.assertTrue(row.ok)
        # z=-2,-1 out; z=0 -> index0 valid (h=1); k=2
        self.assertEqual((row.point_grid, row.point_index, row.offset,
                           row.tie_count), (0, 0, 2, 1))

    def test_only_one_valid_station(self):
        r = ts.scan_one(self.h, self.t, 1, valid=self.v)
        row = r.row(0)
        # z=1 idx1 missing; z=2 idx2 valid h=3; z=3 idx3 missing.
        self.assertEqual((row.status, row.point_grid, row.point_index,
                           row.offset, row.tie_count, row.tie),
                         (0, 2, 2, 1, 1, False))
        self.assertEqual(row.safety, 7)  # T[1]=10 - H[2]=3

    def test_all_missing_overlap_is_empty(self):
        r = ts.scan_one(self.h, self.t, 1,
                        valid=np.zeros(5, dtype=np.uint8))
        self.assertTrue(r.row(0).empty)

    def test_null_valid_means_all_valid(self):
        r = ts.scan_one(self.h, self.t, 1)
        self.assertTrue(r.row(0).ok)
        self.assertGreaterEqual(int(r.tie_count[0]), 1)

    def test_empty_move_range_tuple(self):
        for moves in ((10, 10), (10, 5), (5, 10, -1)):
            r = ts.scan(self.h, self.t, moves, valid=self.v)
            self.assertEqual(len(r), 0, moves)
            self.assertEqual(r.status.shape, (0,))

    def test_empty_query_batch(self):
        r = ts.scan_queries(self.h, [self.t], np.empty(0, np.int32),
                            np.empty(0, np.int64))
        self.assertEqual(len(r), 0)

    def test_empty_range_row_matches_batch(self):
        # An empty-overlap position embedded in a batch keeps the same state.
        moves = np.array([0, 10, 2], dtype=np.int64)
        batch = ts.scan(self.h, self.t, moves, valid=self.v, threads=1)
        single = ts.scan_one(self.h, self.t, 10, valid=self.v)
        # tool-major with one tool: row order == moves order -> index 1 is p=10
        self.assertEqual(batch.column_signature(1), single.column_signature(0))


class TestMissingHandling(unittest.TestCase):
    def test_mask_and_sentinel_equivalent(self):
        h = np.array([10, -999, 30, -999, 50], dtype=np.int32)
        mask = np.array([1, 0, 1, 0, 1], dtype=np.uint8)
        t = np.array([0, 0, 0], dtype=np.int32)
        moves = np.array([0, 1, 2], dtype=np.int64)
        by_mask = ts.scan(h, t, moves, valid=mask, threads=1)
        by_sentinel = ts.scan(h, t, moves, missing=-999, threads=1)
        assert_results_equal(self, by_mask, by_sentinel)

    def test_invalid_height_values_never_used(self):
        h1 = np.array([10, 9999, 30, 8888, 50], dtype=np.int32)
        h2 = np.array([10, -2147483648, 30, 2147483647, 50], dtype=np.int32)
        v = np.array([1, 0, 1, 0, 1], dtype=np.uint8)
        t = np.array([0, 0, 0], dtype=np.int32)
        moves = np.arange(5, dtype=np.int64)
        r1 = ts.scan(h1, t, moves, valid=v)
        r2 = ts.scan(h2, t, moves, valid=v)
        assert_results_equal(self, r1, r2)

    def test_missing_list_sentinels(self):
        h = np.array([1, -1, 2, -2, 3], dtype=np.int32)
        r = ts.scan_one(h, np.zeros(3, np.int32), 0, missing=[-1, -2])
        # p=0 W=3 covers z0 h1 valid, z1 sentinel missing, z2 h2 valid.
        self.assertEqual((r.status[0], r.point_grid[0]), (0, 2))


class TestMixedToolsAndDtypes(unittest.TestCase):
    def test_two_tools_one_call_exact(self):
        h = np.array([5, 9, 20, 20, 20, 1], dtype=np.int32)
        v = np.ones(6, dtype=np.uint8)
        tools = [np.array([100, 0], dtype=np.int32),
                 np.array([0, 0, 0], dtype=np.int32)]
        qt = np.array([0, 1], dtype=np.int32)
        qp = np.array([0, 2], dtype=np.int64)
        r = ts.scan_queries(h, tools, qt, qp, valid=v, threads=1)
        self.assertEqual((r.safety[0], r.point_grid[0], r.offset[0]),
                         (-9, 1, 1))
        self.assertEqual((r.safety[1], r.point_grid[1], r.offset[1],
                           r.tie_count[1]), (-20, 2, 0, 3))

    def test_supported_dtypes_match_scalar_oracle(self):
        rng = np.random.default_rng(42)
        base = rng.integers(-1000, 1000, size=64)
        for dtype in (np.int8, np.int16, np.int32, np.int64,
                      np.uint8, np.uint16, np.uint32):
            if dtype in (np.int8, np.uint8):
                h = base.astype(dtype)
            elif dtype == np.uint16:
                h = (base + 1000).astype(dtype)
            elif dtype == np.uint32:
                h = (base + 1_000_000).astype(dtype)
            else:
                h = base.astype(dtype)
            t = rng.integers(-50, 50, size=9).astype(np.int32)
            moves = rng.integers(-5, 60, size=30)
            r = ts.scan(h, [t], moves, threads=1)
            o = ts.reference_scalar(h, [t],
                                    np.zeros(30, np.int32), moves)
            assert_results_equal(self, r, o)

    def test_bool_height_map(self):
        h = np.array([0, 1, 1, 0, 1], dtype=bool)
        t = np.zeros(2, dtype=np.int32)
        r = ts.scan_one(h, t, 1)
        self.assertTrue(r.row(0).ok)
        self.assertEqual(r.point_grid[0], 1)


class TestCoordinatesAndArguments(unittest.TestCase):
    def test_origin_spacing_physical_coordinates(self):
        h = np.array([3, 1, 4, 1, 5, 9, 2, 6], dtype=np.int32)
        t = np.array([0, 0, 0], dtype=np.int32)
        r = ts.scan_one(h, t, 2, origin=1000, spacing=2)
        # winner z=4 (H=5) -> x = 1000 + 2*4 = 1008
        self.assertEqual((r.point_grid[0], r.point_x[0]), (4, 1008))

    def test_negative_origin(self):
        h = np.array([1, 2, 3], dtype=np.int32)
        r = ts.scan_one(h, np.ones(1, np.int32), 1, origin=-50, spacing=10)
        self.assertEqual(r.point_x[0], -40)  # z=1 -> -50+10

    def test_bad_spacing_and_orientation(self):
        h = np.zeros(4, np.int32)
        with self.assertRaises(ts.ToolScanError):
            ts.scan_one(h, np.zeros(2, np.int32), 0, spacing=0)
        with self.assertRaises(ts.ToolScanError):
            ts.scan_one(h, np.zeros(2, np.int32), 0, orientation="sideways")

    def test_float_heights_rejected(self):
        with self.assertRaises(ts.ToolScanError):
            ts.scan_one(np.array([1.0, 2.0]), np.zeros(2, np.int32), 0)

    def test_empty_tool_rejected(self):
        with self.assertRaises(ts.ToolScanError):
            ts.scan_one(np.zeros(4, np.int32), np.empty(0, np.int32), 0)

    def test_tool_id_out_of_range(self):
        h = np.zeros(4, np.int32)
        with self.assertRaises(ts.ToolScanError):
            ts.scan_queries(h, [np.zeros(2, np.int32)],
                            np.array([7], np.int32), np.array([0], np.int64))

    def test_moves_wrong_shape(self):
        h = np.zeros(4, np.int32)
        with self.assertRaises(ts.ToolScanError):
            ts.scan(h, np.zeros(2, np.int32),
                    np.zeros((2, 2), dtype=np.int64))

    def test_valid_length_mismatch(self):
        h = np.zeros(4, np.int32)
        with self.assertRaises(ts.ToolScanError):
            ts.scan_one(h, np.zeros(2, np.int32), 0,
                        valid=np.ones(3, np.uint8))


class TestOverflowBoundaries(unittest.TestCase):
    def test_int32_subtraction_wrap_does_not_flip_max(self):
        imax, imin = np.int32(2147483647), np.int32(-2147483648)
        # Candidate A key = INT32_MAX - INT32_MIN = 4294967295; a 32-bit
        # wrapped subtraction yields -1 and would wrongly lose to key 0.
        h = np.array([int(imax), 0], dtype=np.int32)
        t = np.array([int(imin), 0], dtype=np.int32)
        r = ts.scan_one(h, t, 0, threads=1)
        self.assertEqual((r.status[0], r.point_grid[0], r.offset[0],
                          r.safety[0]), (0, 0, 0, -4294967295))

    def test_int32_other_wrap_direction(self):
        imax, imin = 2147483647, -2147483648
        # A key = INT32_MIN - INT32_MAX = -4294967295; wrapped int32 gives
        # +1 and would falsely beat candidate B with key 0.
        h = np.array([imin, 0], dtype=np.int32)
        t = np.array([imax, 0], dtype=np.int32)
        r = ts.scan_one(h, t, 0)
        self.assertEqual((r.point_grid[0], r.offset[0], r.safety[0]),
                         (1, 1, 0))

    def test_int64_extreme_selection_exact(self):
        # Comparison must stay correct for full int64 records even though the
        # int64 safety field is only guaranteed on the int32 domain.
        h = np.array([np.int64(2**63 - 1), np.int64(0)], dtype=np.int64)
        t = np.array([0, 0], dtype=np.int32)
        r = ts.scan_one(h, t, 0, threads=1)
        self.assertEqual((r.status[0], r.point_grid[0], r.offset[0]),
                         (0, 0, 0))
        h2 = np.array([np.int64(-(2**63)), np.int64(0)], dtype=np.int64)
        r2 = ts.scan_one(h2, t, 0)
        self.assertEqual((r2.point_grid[0], r2.offset[0]), (1, 1))


if __name__ == "__main__":
    unittest.main(verbosity=2)
