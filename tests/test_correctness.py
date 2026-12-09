#!/usr/bin/env python3
"""spatial3d 的 unittest 回归套件: python3 -m unittest discover -s tests -v"""

import math
import os
import random
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from spatial3d import PointIndex, native_available  # noqa: E402
from spatial3d import reference as ref  # noqa: E402


def _rng(seed):
    return random.Random(seed)


class TestBasicSemantics(unittest.TestCase):
    PTS = [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (0.0, 1.0, 0.0),
           (0.0, 0.0, 1.0), (1.0, 1.0, 1.0), (0.0, 0.0, 0.0)]

    def setUp(self):
        self.idx = PointIndex(self.PTS)

    def test_backend_native(self):
        if native_available():
            self.assertEqual(self.idx.backend_name, "c-kdtree")

    def test_radius_zero_returns_duplicates_by_id(self):
        got = self.idx.radius_pairs((0, 0, 0), 0.0)
        self.assertEqual(got, [(0, 0.0), (5, 0.0)])
        self.assertEqual(self.idx.radius((0, 0, 0), 0.0), [0, 5])

    def test_radius_inclusive_and_ordered(self):
        for r in (0.0, 1.0, math.sqrt(2.0), 2.0):
            self.assertEqual(self.idx.radius_pairs((0, 0, 0), r),
                             ref.radius_pairs_ref(self.PTS, (0, 0, 0), r))

    def test_box_inclusive(self):
        self.assertEqual(self.idx.box((-0.1, -0.1, -0.1), (0.5, 0.5, 0.5)), [0, 5])
        self.assertEqual(self.idx.box((0, 0, 0), (1, 1, 1)), list(range(6)))

    def test_box_inverted_is_empty(self):
        self.assertEqual(self.idx.box((1, 1, 1), (0, 0, 0)), [])

    def test_knn_tie_break_by_id(self):
        self.assertEqual(self.idx.knn((0, 0, 0), 2), [(0, 0.0), (5, 0.0)])
        self.assertEqual(self.idx.knn((1, 1, 1), 3),
                         [(4, 0.0), (1, math.sqrt(2.0)), (2, math.sqrt(2.0))])
        # d2 相同(均为 2)时按编号: id1 在 id2 前; 原点对 (1,1,1) 距离 sqrt3 排后

    def test_knn_k_greater_than_n(self):
        for k in (6, 7, 100, 10 ** 9):
            self.assertEqual(self.idx.knn((0, 0, 0), k),
                             ref.knn_pairs_ref(self.PTS, (0, 0, 0), k))

    def test_knn_k_zero(self):
        self.assertEqual(self.idx.knn((0, 0, 0), 0), [])
        self.assertEqual(self.idx.knn_indices((0, 0, 0), 0), [])

    def test_empty_cloud(self):
        empty = PointIndex([])
        self.assertEqual(empty.radius((0, 0, 0), 1.0), [])
        self.assertEqual(empty.box((0, 0, 0), (1, 1, 1)), [])
        self.assertEqual(empty.knn((0, 0, 0), 5), [])
        self.assertEqual(empty.radius_batch([(0, 0, 0)], 1.0), [[]])
        self.assertEqual(empty.knn_batch([(0, 0, 0)], 3), [[]])


class TestDistributions(unittest.TestCase):
    def _assert_matches(self, pts, queries, radii, boxes, ks):
        for backend in ("native", "pure"):
            idx = PointIndex(pts, backend=backend)
            for q in queries:
                for r in radii:
                    self.assertEqual(idx.radius_pairs(q, r),
                                     ref.radius_pairs_ref(pts, q, r),
                                     msg=f"backend={backend} radius q={q} r={r}")
                for lo, hi in boxes:
                    self.assertEqual(idx.box(lo, hi),
                                     ref.box_indices_ref(pts, lo, hi),
                                     msg=f"backend={backend} box {lo},{hi}")
                for k in ks:
                    self.assertEqual(idx.knn(q, k),
                                     ref.knn_pairs_ref(pts, q, k),
                                     msg=f"backend={backend} knn q={q} k={k}")
            idx.close()

    def test_uniform_random_fuzz(self):
        rng = _rng(42)
        for _ in range(30):
            n = rng.randrange(0, 120)
            pts = [(rng.random(), rng.random(), rng.random()) for _ in range(n)]
            qs = [(rng.random(), rng.random(), rng.random()) for _ in range(4)]
            radii = [0.0, rng.random() * 0.6, 0.05, 0.3]
            boxes = [((rng.random(),) * 3, (rng.random(),) * 3)]
            ks = [1, 2, rng.randrange(1, max(2, n + 1)), n + 5]
            self._assert_matches(pts, qs, radii, boxes, ks)

    def test_integer_grid_ties(self):
        grid = [(float(x), float(y), float(z))
                for x in range(6) for y in range(6) for z in range(6)]
        qs = [(0.0, 0.0, 0.0), (3.0, 3.0, 3.0), (5.0, 5.0, 5.0)]
        self._assert_matches(grid, qs, [0.0, 1.0, math.sqrt(2), 2.0, 4.0],
                             [((0, 0, 0), (2, 2, 2)), ((2, 2, 2), (5, 5, 5))],
                             [1, 3, 7, 20, 216, 300])

    def test_duplicates(self):
        rng = _rng(7)
        centers = [(rng.random(), rng.random(), rng.random()) for _ in range(5)]
        pts = [centers[rng.randrange(5)] for _ in range(300)]
        q = pts[10]
        idx = PointIndex(pts)
        zero = idx.radius(q, 0.0)
        self.assertEqual(zero, [i for i, p in enumerate(pts) if p == q])
        self._assert_matches(pts, [q, (0.5, 0.5, 0.5)], [0.0, 1e-12, 0.2],
                             [((0, 0, 0), (1, 1, 1))], [1, 10, 300, 999])

    def test_skewed_clusters(self):
        rng = _rng(123)
        centers = [(rng.uniform(0.2, 0.8), rng.uniform(0.2, 0.8),
                    rng.uniform(0.2, 0.8)) for _ in range(5)]
        pts = []
        for _ in range(2000):
            if rng.random() < 0.9:
                c = centers[rng.randrange(5)]
                pts.append(tuple(c[j] + rng.gauss(0, 0.01) for j in range(3)))
            else:
                pts.append((rng.random(), rng.random(), rng.random()))
        qs = [pts[0], pts[999], (0.5, 0.5, 0.5)]
        self._assert_matches(pts, qs, [0.0, 0.01, 0.05, 0.5],
                             [((0.45, 0.45, 0.45), (0.55, 0.55, 0.55))],
                             [1, 10, 100, 2000, 5000])

    def test_columnar_input(self):
        # 列式 (xs, ys, zs) -> 行点 (0,0,0),(1,0,0),(2,0,0)
        idx = PointIndex(([0.0, 1.0, 2.0], [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]))
        self.assertEqual(idx.radius((0, 0, 0), 1.0), [0, 1])
        self.assertEqual(idx.knn((0, 0, 0), 2), [(0, 0.0), (1, 1.0)])


class TestBatchAndValidation(unittest.TestCase):
    def test_batch_matches_single_and_reference(self):
        rng = _rng(99)
        pts = [(rng.random(), rng.random(), rng.random()) for _ in range(500)]
        qs = [(rng.random(), rng.random(), rng.random()) for _ in range(20)]
        idx = PointIndex(pts)
        rb = idx.radius_batch(qs, 0.1)
        self.assertEqual(rb, [ref.radius_indices_ref(pts, q, 0.1) for q in qs])
        boxes = [((q[0] - 0.1, q[1] - 0.1, q[2] - 0.1),
                  (q[0] + 0.1, q[1] + 0.1, q[2] + 0.1)) for q in qs]
        bb = idx.box_batch(boxes)
        self.assertEqual(bb, [ref.box_indices_ref(pts, *b) for b in boxes])
        kb = idx.knn_batch(qs, 8)
        self.assertEqual(kb, [ref.knn_pairs_ref(pts, q, 8) for q in qs])
        # 每查询不同半径
        radii = [0.05 + i * 0.001 for i in range(len(qs))]
        rb2 = idx.radius_batch(qs, radii)
        self.assertEqual(rb2, [ref.radius_indices_ref(pts, q, r)
                              for q, r in zip(qs, radii)])

    def test_invalid_arguments(self):
        idx = PointIndex([(0, 0, 0)])
        with self.assertRaises(ValueError):
            idx.radius((0, 0, 0), -1.0)
        with self.assertRaises(ValueError):
            idx.radius((0, 0, 0), float("nan"))
        with self.assertRaises(TypeError):
            idx.knn((0, 0, 0), 1.5)
        with self.assertRaises(ValueError):
            idx.knn((0, 0, 0), -1)
        with self.assertRaises((TypeError, ValueError)):
            PointIndex([(1, 2)])
        with self.assertRaises((TypeError, ValueError)):
            PointIndex("not-points")

    def test_context_manager_and_repeated_close(self):
        with PointIndex([(0, 0, 0)]) as idx:
            self.assertEqual(idx.knn((0, 0, 0), 1), [(0, 0.0)])
        idx.close()
        idx.close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
