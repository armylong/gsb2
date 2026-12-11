"""Small-scale independent cross-check of the C++ matcher against the
pure-Python reference, covering edge inputs and the real calling path.

Run:  .venv/bin/python -m unittest discover -s tests -v
"""

import math
import os
import random
import sys
import unittest
from concurrent.futures import ThreadPoolExecutor

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, REPO)                    # built extension (inplace build)
sys.path.insert(0, os.path.join(REPO, "python"))

import factory_time_matcher as cpp          # noqa: E402
import time_matcher_ref as ref              # noqa: E402


def cpp_match(left, right, tol):
    return cpp.match(list(left), list(right), tol)


def floats_equal(a, b):
    """NaN-aware, bit-exact comparison of two float sequences."""
    a, b = list(a), list(b)
    if len(a) != len(b):
        return False
    return all(
        (math.isnan(x) and math.isnan(y)) or x == y for x, y in zip(a, b)
    )


def assert_same_result(tc, c, r):
    """Record-by-record, bit-exact comparison under the fixed convention."""
    n = len(r["left_index"])
    tc.assertEqual(list(c["left_index"]), r["left_index"])
    tc.assertEqual(int(c["match_count"]), r["match_count"])
    tc.assertEqual(sorted(int(j) for j in c["unmatched_right"]),
                   sorted(r["unmatched_right"]))
    for i in range(n):
        tc.assertEqual(int(c["status"][i]), r["status"][i],
                       msg=f"status differs at left {i}")
        tc.assertEqual(int(c["right_index"][i]), r["right_index"][i],
                       msg=f"right_index differs at left {i}")
        ce, re_ = float(c["err"][i]), r["err"][i]
        if math.isnan(re_):
            tc.assertTrue(math.isnan(ce), msg=f"err differs at left {i}")
        else:
            tc.assertEqual(ce, re_, msg=f"err differs at left {i}")


def canonical_form(result_status_err_right, left, right):
    """Permutation-invariant canonical form: multiset of matched pairs keyed
    by (left time, right time, err), plus multisets of unmatched times."""
    status, right_index, err = result_status_err_right
    pairs = sorted(
        (left[i], right[j], e)
        for i, (s, j, e) in enumerate(zip(status, right_index, err)) if s == 0
    )
    unmatched_left = sorted(left[i] for i, s in enumerate(status) if s != 0)
    used = {j for s, j in zip(status, right_index) if s == 0}
    unmatched_right = sorted(t for j, t in enumerate(right) if j not in used)
    return pairs, unmatched_left, unmatched_right


class EdgeInputTests(unittest.TestCase):
    def check(self, left, right, tol):
        assert_same_result(self, cpp_match(left, right, tol),
                           ref.match(left, right, tol))

    def test_empty(self):
        self.check([], [], 0.1)
        self.check([1.0, 2.0], [], 0.1)
        self.check([], [1.0, 2.0], 0.1)

    def test_single(self):
        self.check([1.0], [1.0], 0.0)
        self.check([1.0], [1.5], 0.1)

    def test_duplicate_times(self):
        self.check([1.0, 1.0, 1.0], [1.0, 1.0], 0.0)
        self.check([1.0, 1.0], [1.0, 1.0, 1.0], 0.0)
        self.check([2.0, 2.0, 2.0], [2.0, 2.0, 2.0], 0.0)

    def test_equidistant_candidates(self):
        # Both rights exactly tol away; lower right index must win.
        self.check([5.0], [4.0, 6.0], 1.0)
        self.check([5.0], [6.0, 4.0], 1.0)
        self.check([0.0], [1.0, -1.0], 1.0)
        # Two lefts, symmetric rights -> deterministic index tie-break.
        self.check([5.0, 5.0], [4.0, 6.0], 1.0)

    def test_tolerance_boundary(self):
        # Exactly representable boundary: err == tol must match.
        self.check([1.0], [0.5], 0.5)
        self.check([1.0], [1.5], 0.5)
        self.check([1.0], [0.4], 0.5)
        # tol = 0: only bit-identical timestamps pair up.
        self.check([1.0, 2.0], [2.0, 3.0], 0.0)
        # Binary-exact fractions around the boundary.
        for k in range(1, 12):
            tol = 2.0 ** -k
            self.check([1.0], [1.0 + tol], tol)
            self.check([1.0], [1.0 + 2 * tol], tol)
            self.check([1.0], [1.0 - tol], tol)

    def test_nan_and_inf(self):
        nan = float("nan")
        inf = float("inf")
        self.check([nan, 1.0], [1.0, nan], 0.1)
        self.check([nan], [nan], 0.0)
        self.check([inf], [inf], 0.1)          # inf-inf = NaN, never matches
        self.check([1.0], [inf, -inf], 1e18)

    def test_contention_taken_reason(self):
        # Two lefts want the same single right; loser must report TAKEN.
        self.check([1.00, 1.01], [1.005], 0.01)
        # Chain: each right is stolen by a closer left.
        self.check([0.0, 0.4, 0.8], [0.39, 0.41, 0.79], 0.02)

    def test_unmatched_right_reporting(self):
        c = cpp_match([0.0], [0.0, 5.0, 9.0], 0.1)
        self.assertEqual(sorted(int(j) for j in c["unmatched_right"]), [1, 2])

    def test_invalid_tol(self):
        with self.assertRaises(Exception):
            cpp.TimeMatcher(-0.1)
        with self.assertRaises(Exception):
            cpp.TimeMatcher(float("nan"))
        with self.assertRaises(ValueError):
            ref.match([1.0], [1.0], -0.1)


class DeterminismTests(unittest.TestCase):
    def test_repeated_runs_identical(self):
        rng = random.Random(7)
        left = [rng.uniform(0, 100) for _ in range(500)]
        right = [t + rng.uniform(-0.05, 0.05) for t in left[:400]]
        right += [rng.uniform(0, 100) for _ in range(100)]
        first = cpp_match(left, right, 0.05)
        for _ in range(5):
            again = cpp_match(left, right, 0.05)
            self.assertEqual(list(first["right_index"]), list(again["right_index"]))
            self.assertTrue(floats_equal(first["err"], again["err"]))
            self.assertEqual(list(first["status"]), list(again["status"]))

    def test_permutation_fixed_canonical_form(self):
        # Different input orders of the same logical data must yield the same
        # canonical pairing (multiset of matched pairs by timestamp + error).
        rng = random.Random(11)
        left = [rng.uniform(0, 50) for _ in range(300)]
        left += [10.0, 10.0, 10.0]              # exact duplicates
        right = [t + rng.uniform(-0.02, 0.02) for t in left[:250]]
        right += [10.0, 10.0]
        right += [rng.uniform(0, 50) for _ in range(50)]
        tol = 0.03

        base = cpp_match(left, right, tol)
        base_canon = canonical_form(
            (list(base["status"]), list(base["right_index"]), list(base["err"])),
            left, right)

        for seed in range(5):
            perm_l = list(range(len(left)))
            perm_r = list(range(len(right)))
            random.Random(100 + seed).shuffle(perm_l)
            random.Random(200 + seed).shuffle(perm_r)
            pl = [left[i] for i in perm_l]
            pr = [right[j] for j in perm_r]
            got = cpp_match(pl, pr, tol)
            got_canon = canonical_form(
                (list(got["status"]), list(got["right_index"]), list(got["err"])),
                pl, pr)
            self.assertEqual(base_canon, got_canon)

    def test_batching_does_not_change_results(self):
        rng = random.Random(23)
        left = [rng.uniform(0, 1000) for _ in range(2000)]
        right = [t + rng.uniform(-0.04, 0.04) for t in left[:1800]]
        right += [rng.uniform(0, 1000) for _ in range(300)]
        tol = 0.05

        one_shot = cpp_match(left, right, tol)

        # Feed the same data in many small interleaved batches.
        m = cpp.TimeMatcher(tol)
        r = ref.TimeMatcherRef(tol)
        step = 97
        for k in range(0, max(len(left), len(right)), step):
            if k < len(left):
                m.add_left(left[k:k + step])
                r.add_left(left[k:k + step])
            if k < len(right):
                m.add_right(right[k:k + step])
                r.add_right(right[k:k + step])
        batched = m.finalize()

        self.assertEqual(list(one_shot["status"]), list(batched["status"]))
        self.assertEqual(list(one_shot["right_index"]), list(batched["right_index"]))
        self.assertTrue(floats_equal(one_shot["err"], batched["err"]))
        # Batched C++ must also equal batched reference, record by record.
        assert_same_result(self, batched, r.finalize())

    def test_parallel_instances_independent(self):
        # Many matchers finalized concurrently must each equal their
        # sequential result (no shared state, GIL released during compute).
        datasets = []
        for seed in range(8):
            rng = random.Random(1000 + seed)
            left = [rng.uniform(0, 200) for _ in range(800)]
            right = [t + rng.uniform(-0.03, 0.03) for t in left[:700]]
            tol = 0.05
            expected = cpp_match(left, right, tol)
            datasets.append((left, right, tol, expected))

        def work(item):
            left, right, tol, _ = item
            m = cpp.TimeMatcher(tol)
            mid = len(left) // 2
            m.add_left(left[:mid])
            m.add_right(right[:mid])
            m.add_left(left[mid:])
            m.add_right(right[mid:])
            return m.finalize()

        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(work, datasets))
        for (left, right, tol, expected), got in zip(datasets, results):
            self.assertEqual(list(expected["right_index"]), list(got["right_index"]))
            self.assertTrue(floats_equal(expected["err"], got["err"]))
            self.assertEqual(list(expected["status"]), list(got["status"]))


class RealCallTests(unittest.TestCase):
    """Exercise the real calling path the way factory code would."""

    def test_three_lines_with_clock_offsets(self):
        rng = random.Random(42)
        # Line A (reference clock) events every ~1s with jitter.
        line_a = [t + rng.uniform(-0.002, 0.002) for t in range(1000)]
        # Line B clock is 37 ms fast and drops 5% of events.
        line_b = [t + 0.037 + rng.uniform(-0.002, 0.002)
                  for t in range(1000) if rng.random() > 0.05]
        tol = 0.05
        res = cpp_match(line_a, line_b, tol)
        matched = int(res["match_count"])
        self.assertGreaterEqual(matched, 900)
        # Every matched pair respects the tolerance; errors are near 37 ms.
        for i, s in enumerate(res["status"]):
            if int(s) == cpp.MATCHED:
                e = float(res["err"][i])
                self.assertLessEqual(e, tol)
                self.assertAlmostEqual(e, 0.037, delta=0.005)
        # Reference agrees on every record.
        assert_same_result(self, res, ref.match(line_a, line_b, tol))

    def test_accepts_lists_and_numpy(self):
        import numpy as np
        a = cpp.match([1.0, 2.0], [1.001, 2.5], 0.01)
        b = cpp.match(np.array([1.0, 2.0]), np.array([1.001, 2.5]), 0.01)
        self.assertEqual(list(a["right_index"]), list(b["right_index"]))
        self.assertTrue(floats_equal(a["err"], b["err"]))

    def test_matcher_reuse_after_reset(self):
        m = cpp.TimeMatcher(0.1)
        m.add_left([1.0])
        m.add_right([1.0])
        first = m.finalize()
        self.assertEqual(int(first["match_count"]), 1)
        m.reset()
        self.assertEqual(m.left_count(), 0)
        m.add_left([2.0])
        second = m.finalize()
        self.assertEqual(int(second["match_count"]), 0)
        self.assertEqual(int(second["status"][0]), cpp.NO_CANDIDATE)


if __name__ == "__main__":
    unittest.main()
