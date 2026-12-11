"""Fold-back / reverse-input orientation tests.

The historical defect: a whole workpiece measured on the return stroke is
stored in reverse station order; a tie-break that follows recording order
("first equal candidate wins") picks the opposite physical end of a flat top
on the return pass, so flat-top segments were assigned to the other side.

The component resolves ties by physical grid coordinate (leftmost) and maps
the winner back through the orientation transform, so a forward recording
and a reversed recording of the same physical workpiece return the same
physical coordinate and status.
"""
from __future__ import annotations

import unittest

import numpy as np

import toolscan as ts


def old_scan_order_tiebreak_physical_grid(h, valid, t, p, reverse=False):
    """Deliberately buggy reference: first max in ARRAY INDEX order.

    This models the old implementation whose tie representative followed the
    scan/recording order instead of the physical coordinate.
    """
    n = len(h)
    w = len(t)
    best_key = None
    best_i = -1
    for i in range(n):  # iterate array indices ascending (recording order)
        # Which profile offset aligns with array index i at move p?
        for k in range(w):
            z = p + k
            ii = n - 1 - z if reverse else z
            if ii != i:
                continue
            if not valid[i]:
                continue
            key = int(h[i]) - int(t[k])
            if best_key is None or key > best_key:  # strict -> first wins ties
                best_key = key
                best_i = i
    return best_i


class TestFoldBackRegression(unittest.TestCase):
    def test_asymmetric_plateau_forward_vs_reverse(self):
        # Plateau occupies physical grids 1..4; make it asymmetric by adding a
        # distinct tall point at grid 0 so the winner regime is unambiguous
        # for a flat tool over p=1, W=4.
        h = np.array([0, 7, 7, 7, 7, 0, 0], dtype=np.int32)
        v = np.ones(7, dtype=np.uint8)
        t = np.zeros(4, dtype=np.int32)
        p = 1

        fwd = ts.scan_one(h, t, p, valid=v, origin=100, spacing=3)
        hrev = h[::-1].copy()
        vrev = v[::-1].copy()
        rev = ts.scan_one(hrev, t, p, valid=vrev, orientation="reverse",
                          origin=100, spacing=3)

        # Same physical answer ...
        self.assertEqual(int(fwd.point_grid[0]), 1)
        self.assertEqual(int(rev.point_grid[0]), 1)
        self.assertEqual(int(fwd.point_x[0]), 103)
        self.assertEqual(int(rev.point_x[0]), 103)
        self.assertEqual(fwd.safety[0], rev.safety[0])
        self.assertEqual(int(fwd.tie_count[0]), 4)
        self.assertEqual(int(rev.tie_count[0]), 4)
        self.assertTrue(bool(fwd.tie[0]) and bool(rev.tie[0]))
        # ... and the reversed-array index maps back to the same physical point.
        self.assertEqual(hrev[rev.point_index[0]], h[fwd.point_index[0]])
        self.assertEqual(rev.point_index[0], 5)  # N-1-z = 6-1

        # The old recording-order tie break on the reversed record would pick
        # reversed index 2 -> physical grid 4, i.e. the OTHER side of the
        # plateau.  Our canonical physical rule never does that.
        old_rev_i = old_scan_order_tiebreak_physical_grid(
            hrev, vrev, t, p, reverse=True)
        old_phys_z = 6 - old_rev_i
        self.assertEqual(old_phys_z, 4)          # reproduces the historical bug
        self.assertNotEqual(old_phys_z, rev.point_grid[0])

        # On the forward record the old rule happened to agree (ascending
        # array order == ascending physical order) -- exactly why the bug
        # hid until the fold-back pass.
        old_fwd_i = old_scan_order_tiebreak_physical_grid(h, v, t, p,
                                                           reverse=False)
        self.assertEqual(old_fwd_i, fwd.point_index[0])

    def test_many_random_maps_orientation_invariant(self):
        rng = np.random.default_rng(71126)
        for case in range(40):
            n = int(rng.integers(2, 120))
            # Terrain with frequent plateaus/tiers.
            h = (rng.integers(-30, 31, size=n) // 5 * 5).astype(np.int32)
            if case % 3 == 0:  # inject a flat top
                a = int(rng.integers(0, n // 2))
                h[a:a + int(rng.integers(2, max(3, n // 3)))] = 25
            v = (rng.random(n) > float(rng.uniform(0.0, 0.25))).astype(np.uint8)
            k = int(rng.integers(1, 5))
            tools = [rng.integers(-10, 11,
                                  size=int(rng.integers(1, 16))).astype(np.int32)
                     for _ in range(k)]
            moves = rng.integers(-16, n + 4, size=int(rng.integers(1, 25)))
            origin = int(rng.integers(-1000, 1000))
            spacing = int(rng.integers(1, 5))

            qt = np.repeat(np.arange(k, dtype=np.int32), len(moves))
            qp = np.tile(moves.astype(np.int64), k)
            fwd = ts.scan_queries(h, tools, qt, qp, valid=v,
                                  origin=origin, spacing=spacing,
                                  orientation="forward", threads=1)
            hrev = np.ascontiguousarray(h[::-1])
            vrev = np.ascontiguousarray(v[::-1])
            rev = ts.scan_queries(hrev, tools, qt, qp, valid=vrev,
                                  origin=origin, spacing=spacing,
                                  orientation="reverse", threads=1)

            np.testing.assert_array_equal(fwd.status, rev.status,
                                          err_msg=f"case {case} status")
            np.testing.assert_array_equal(fwd.point_grid, rev.point_grid,
                                          err_msg=f"case {case} grid")
            np.testing.assert_array_equal(fwd.safety, rev.safety,
                                          err_msg=f"case {case} safety")
            np.testing.assert_array_equal(fwd.tie_count, rev.tie_count,
                                          err_msg=f"case {case} tie")
            np.testing.assert_array_equal(fwd.point_x, rev.point_x,
                                          err_msg=f"case {case} x")
            # Every reversed winner index must hold the same height as the
            # forward winner's physical station.
            ok = fwd.status == 0
            self.assertTrue(np.all(hrev[rev.point_index[ok]] ==
                                  h[fwd.point_index[ok]]))
            # And the index transform must be exact.
            np.testing.assert_array_equal(
                rev.point_index[ok], n - 1 - rev.point_grid[ok])

    def test_reverse_single_equals_reverse_batch(self):
        h = np.array([1, 5, 5, 5, 2, 0, 9], dtype=np.int32)
        hr = h[::-1].copy()
        t = np.array([1, 1, 1], dtype=np.int32)
        for p in (-1, 0, 2, 4, 6, 9):
            one = ts.scan_one(hr, t, p, orientation="reverse")
            batch = ts.scan(hr, t, np.array([p]), orientation="reverse")
            self.assertEqual(one.column_signature(0),
                            batch.column_signature(0), p)


if __name__ == "__main__":
    unittest.main(verbosity=2)
