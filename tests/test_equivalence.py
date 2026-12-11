"""Randomized equivalence: native C++ vs the independent scalar oracle and
the NumPy checker, plus single-vs-batch and chunk alignment invariants."""
from __future__ import annotations

import unittest

import numpy as np

from tests.helpers import assert_results_equal, packed_cartesian
import toolscan as ts


def random_case(rng, n=None, k=None, max_w=21, move_span=None):
    n = int(rng.integers(1, 220)) if n is None else n
    k = int(rng.integers(1, 5)) if k is None else k
    h = rng.integers(-1000, 1000, size=n, dtype=np.int32)
    miss = rng.random(n) < float(rng.uniform(0.0, 0.35))
    valid = (~miss).astype(np.uint8)
    tools = []
    for _ in range(k):
        w = int(rng.integers(1, max_w + 1))
        tools.append(rng.integers(-200, 200, size=w, dtype=np.int32))
    span = move_span if move_span is not None else n + max_w + 5
    p_count = int(rng.integers(1, 40))
    moves = rng.integers(-max_w - 2, span, size=p_count).astype(np.int64)
    q_tool, q_pos = packed_cartesian(tools, moves)
    return h, valid, tools, moves, q_tool, q_pos


class TestRandomEquivalence(unittest.TestCase):
    def test_many_random_cases_three_way(self):
        rng = np.random.default_rng(20261212)
        for seed in range(60):
            rng = np.random.default_rng(1000 + seed)
            h, v, tools, moves, qt, qp = random_case(rng)
            for orient in ("forward", "reverse"):
                for threads in (1, 4):
                    native = ts.scan_queries(
                        h, tools, qt, qp, valid=v, orientation=orient,
                        threads=threads)
                    scalar = ts.reference_scalar(
                        h, tools, qt, qp, valid=v, orientation=orient)
                    numpy_ref = ts.reference_numpy(
                        h, tools, qt, qp, valid=v, orientation=orient)
                    assert_results_equal(self, native, scalar)
                    assert_results_equal(self, native, numpy_ref)

    def test_medium_benchmark_shape(self):
        rng = np.random.default_rng(71126)
        n = 5000
        h, v = ts.synth.make_height_map(n=n, seed=71126, missing_rate=0.1)
        tools = ts.synth.make_tools(widths=(1, 17, 33, 49, 65, 81, 97, 129),
                                    seed=71126)
        moves = np.linspace(-128, n - 1, 2000).astype(np.int64)
        qt, qp = packed_cartesian(tools, moves)
        native = ts.scan_queries(h, tools, qt, qp, valid=v, threads=0)
        scalar = ts.reference_scalar(h, tools, qt, qp, valid=v)
        numpy_ref = ts.reference_numpy(h, tools, qt, qp, valid=v)
        assert_results_equal(self, native, scalar)
        assert_results_equal(self, native, numpy_ref)
        # The scale generator really does produce ties and empties.
        self.assertGreater(int(native.tie.sum()), 0)
        self.assertGreater(int(native.empty_mask.sum()), 0)

    def test_thread_counts_identical(self):
        rng = np.random.default_rng(99)
        h, v, tools, moves, qt, qp = random_case(rng, n=4000, k=8, max_w=129)
        base = ts.scan_queries(h, tools, qt, qp, valid=v, threads=1)
        for th in (2, 4, 8, 0):
            got = ts.scan_queries(h, tools, qt, qp, valid=v, threads=th)
            assert_results_equal(self, base, got)


class TestSingleBatchConsistency(unittest.TestCase):
    def test_every_row_matches_its_single_call(self):
        rng = np.random.default_rng(555)
        # Force the three interesting regimes explicitly.
        h = np.array([0, 7, 7, 7, 7, 0, 0, 3, -5, 9], dtype=np.int32)
        v = np.array([1, 1, 1, 1, 1, 1, 0, 1, 0, 1], dtype=np.uint8)
        tools = [np.array([0, 0, 0, 0], dtype=np.int32),
                 np.array([5, -5, 5, -5, 0], dtype=np.int32)]
        moves = np.array([1, 3, 6, 9, -2, 100], dtype=np.int64)
        batch = ts.scan(h, tools, moves, valid=v, threads=1)
        # Rows are tool-major: tool t rows occupy [t*P, (t+1)*P).
        p = len(moves)
        for t, tool in enumerate(tools):
            for j, mv in enumerate(moves):
                one = ts.scan_one(h, tool, int(mv), valid=v, threads=1)
                batch_row = batch.column_signature(t * p + j)
                self.assertEqual(
                    one.column_signature(0), batch_row,
                    msg=f"tool={t} move={mv}")

    def test_scan_equals_explicit_queries(self):
        rng = np.random.default_rng(7)
        h, v, tools, moves, qt, qp = random_case(rng)
        via_scan = ts.scan(h, tools, moves, valid=v, threads=2)
        via_queries = ts.scan_queries(h, tools, qt, qp, valid=v, threads=2)
        assert_results_equal(self, via_scan, via_queries)

    def test_query_order_permutation_invariant_per_query(self):
        rng = np.random.default_rng(8)
        h, v, tools, moves, qt, qp = random_case(rng)
        res = ts.scan_queries(h, tools, qt, qp, valid=v, threads=2)
        perm = rng.permutation(len(qp))
        res_p = ts.scan_queries(h, tools, qt[perm], qp[perm], valid=v,
                                threads=2)
        # Build a lookup keyed by (tool, move); every permuted row must agree
        # with the original row carrying the same query identity.
        key_to_row = {}
        for i in range(len(res)):
            key_to_row[(int(res.tool_id[i]), int(res.move[i]))] = \
                res.column_signature(i)
        for j in range(len(res_p)):
            key = (int(res_p.tool_id[j]), int(res_p.move[j]))
            self.assertEqual(res_p.column_signature(j), key_to_row[key])


class TestChunkAlignment(unittest.TestCase):
    def test_chunked_queries_reproduce_monolithic(self):
        rng = np.random.default_rng(31337)
        n = 3000
        h = rng.integers(-500, 500, size=n, dtype=np.int32)
        v = (rng.random(n) > 0.12).astype(np.uint8)
        tools = ts.synth.make_tools(widths=(1, 17, 33, 49, 65, 81, 97, 129),
                                    seed=31337)
        moves = rng.integers(-130, n + 5, size=1200).astype(np.int64)
        qt, qp = packed_cartesian(tools, moves)
        mono = ts.scan_queries(h, tools, qt, qp, valid=v, threads=0)
        for chunk in (1, 2, 7, 64, 1000, 4096):
            pieces = []
            for s in range(0, len(qp), chunk):
                pieces.append(ts.scan_queries(
                    h, tools, qt[s:s + chunk], qp[s:s + chunk], valid=v,
                    threads=1))
            # Concatenate column arrays in query order and compare.
            merged = ts.ScanResult(
                tool_id=np.concatenate([p.tool_id for p in pieces]),
                move=np.concatenate([p.move for p in pieces]),
                status=np.concatenate([p.status for p in pieces]),
                safety=np.concatenate([p.safety for p in pieces]),
                point_index=np.concatenate([p.point_index for p in pieces]),
                point_grid=np.concatenate([p.point_grid for p in pieces]),
                offset=np.concatenate([p.offset for p in pieces]),
                tie_count=np.concatenate([p.tie_count for p in pieces]),
                tie=np.concatenate([p.tie for p in pieces]),
                origin=0, spacing=1, orientation="forward")
            assert_results_equal(self, mono, merged)


if __name__ == "__main__":
    unittest.main(verbosity=2)
