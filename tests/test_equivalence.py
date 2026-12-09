"""Cross-check the native core against the pure-Python reference.

Run with::

    python3 -m unittest discover -s tests -v

Every test builds a graph, runs the reference implementation (the oracle) and
the native core on the same input, and requires identical results: distances
compared with exact equality (including +inf), component lists compared as
lists of lists, critical path length compared exactly and path compared as
lists.
"""

from __future__ import annotations

import os
import random
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import graphcore
from graphcore.reference import INF, ReferenceGraph


def _native(n, edges):
    return graphcore.Graph(n, edges)


def _check_graph(testcase, n, edges, sources):
    """Full comparison of native vs reference on one graph."""
    ref = ReferenceGraph(n, edges)
    nat = _native(n, edges)

    testcase.assertEqual(nat.n, ref.n)
    testcase.assertEqual(nat.m, ref.m)
    testcase.assertEqual(nat.has_negative_weights, ref.has_negative_weights)
    testcase.assertEqual(nat.min_weight, ref.min_weight)
    testcase.assertEqual(nat.is_dag(), ref.is_dag())

    # shortest paths
    try:
        ref_dist = ref.shortest_paths(sources)
        ref_err = None
    except ValueError as exc:
        ref_err = str(exc)
        ref_dist = None
    if ref_err is None:
        nat_dist = nat.shortest_paths(sources)
        testcase.assertEqual(len(nat_dist), n)
        for i, (a, b) in enumerate(zip(nat_dist, ref_dist)):
            if b == INF:
                testcase.assertEqual(a, INF, f"vertex {i}: expected inf, got {a}")
            else:
                testcase.assertEqual(a, b, f"vertex {i}: expected {b!r}, got {a!r}")
    else:
        with testcase.assertRaises(ValueError):
            nat.shortest_paths(sources)

    # components
    ref_comps = ref.strongly_connected_components()
    nat_comps = nat.sccs()
    testcase.assertEqual(nat_comps, ref_comps)
    testcase.assertEqual(nat.scc_count(), len(ref_comps))

    # critical path
    if ref.is_dag():
        ref_cp = ref.critical_path()
        nat_cp = nat.critical_path()
        testcase.assertEqual(nat_cp[0], ref_cp[0])
        testcase.assertEqual(nat_cp[1], ref_cp[1])
    else:
        with testcase.assertRaises(ValueError):
            nat.critical_path()


class TestAgainstReference(unittest.TestCase):
    def test_empty_graph(self):
        _check_graph(self, 0, [], [])

    def test_single_vertex_no_edges(self):
        _check_graph(self, 1, [], [0])

    def test_isolated_vertices(self):
        _check_graph(self, 6, [(1, 2, 3.0)], [0, 1])
        _check_graph(self, 6, [(1, 2, 3.0)], [5])

    def test_self_loops_and_parallel_edges(self):
        edges = [
            (0, 0, 5.0),
            (0, 1, 1.0),
            (0, 1, 2.0),
            (1, 1, 0.0),
            (0, 1, 0.5),
            (1, 2, 1.0),
            (1, 2, 3.0),
        ]
        _check_graph(self, 3, edges, [0])

    def test_zero_weight_edges(self):
        _check_graph(self, 4, [(0, 1, 0.0), (1, 2, 0.0), (0, 2, 1.0)], [0])

    def test_negative_weights_without_cycle(self):
        edges = [(0, 1, 5.0), (1, 2, -2.0), (0, 2, 4.0), (2, 3, 1.0)]
        _check_graph(self, 4, edges, [0])
        _check_graph(self, 4, edges, [0, 3])

    def test_negative_cycle_raises(self):
        edges = [(0, 1, 1.0), (1, 2, -3.0), (2, 0, 1.0)]
        _check_graph(self, 3, edges, [0])

    def test_negative_cycle_in_unreachable_component(self):
        # Cycle on {3,4}, sources only reach {0,1}: no error, all inf elsewhere.
        edges = [(0, 1, 2.0), (3, 4, -1.0), (4, 3, -1.0)]
        _check_graph(self, 5, edges, [0])

    def test_multi_source(self):
        edges = [(0, 2, 3.0), (1, 2, 1.0), (2, 3, 1.0), (0, 1, 10.0)]
        _check_graph(self, 4, edges, [0, 1])
        _check_graph(self, 4, edges, [2, 0])

    def test_duplicate_sources(self):
        edges = [(0, 1, 4.0), (1, 2, 1.0)]
        _check_graph(self, 3, edges, [0, 0, 1])

    def test_cycle_scc(self):
        edges = [(0, 1, 1.0), (1, 2, 1.0), (2, 0, 1.0), (2, 3, 1.0), (4, 5, 1.0)]
        _check_graph(self, 6, edges, [0])

    def test_disconnected_components(self):
        edges = [(3, 3, 1.0), (0, 1, 1.0), (1, 0, 1.0)]
        _check_graph(self, 7, edges, [0, 3, 5])

    def test_long_chain(self):
        n = 5000
        edges = [(i, i + 1, 1.0) for i in range(n - 1)]
        _check_graph(self, n, edges, [0])
        _check_graph(self, n, edges, [n - 1])

    def test_long_chain_with_shortcut(self):
        n = 3000
        edges = [(i, i + 1, 1.0) for i in range(n - 1)]
        edges.append((0, n - 1, 10.0))
        _check_graph(self, n, edges, [0])

    def test_all_parallel_edges_no_path(self):
        # Heavy parallel edge set between the same two vertices.
        edges = [(0, 1, float(i % 17)) for i in range(1000)]
        _check_graph(self, 3, edges, [0])

    def test_critical_path_with_zero_weights(self):
        _check_graph(self, 4, [(0, 1, 0.0), (1, 2, 0.0), (0, 2, 0.0)], [0])

    def test_critical_path_empty(self):
        _check_graph(self, 3, [], [])

    def test_dag_with_multiple_sinks(self):
        edges = [(0, 1, 1.0), (0, 2, 1.0), (1, 3, 1.0), (2, 3, 1.0), (0, 4, 1.0)]
        _check_graph(self, 5, edges, [0])

    def test_float_weights(self):
        edges = [
            (0, 1, 0.1), (1, 2, 0.2), (0, 2, 0.30000000000000004),
            (2, 3, 1.0 / 3.0), (1, 3, 0.5000000001),
        ]
        _check_graph(self, 4, edges, [0])

    def test_random_graphs(self):
        rng = random.Random(12345)
        for trial in range(40):
            n = rng.randint(1, 40)
            m = rng.randint(0, 3 * n)
            edges = []
            for _ in range(m):
                u = rng.randrange(n)
                v = rng.randrange(n)
                w = round(rng.uniform(0.0, 10.0), 2)
                edges.append((u, v, w))
            sources = [rng.randrange(n) for _ in range(rng.randint(1, 3))]
            _check_graph(self, n, edges, sources)

    def test_random_dags_with_negative_weights(self):
        rng = random.Random(999)
        for trial in range(20):
            n = rng.randint(2, 40)
            edges = []
            for _ in range(rng.randint(1, 3 * n)):
                u = rng.randrange(n - 1)
                v = rng.randrange(u + 1, n)  # strictly increasing => DAG
                w = round(rng.uniform(-3.0, 6.0), 2)
                edges.append((u, v, w))
            sources = [rng.randrange(n) for _ in range(rng.randint(1, 3))]
            _check_graph(self, n, edges, sources)

    def test_random_cyclic_graphs(self):
        rng = random.Random(777)
        for trial in range(20):
            n = rng.randint(2, 30)
            edges = []
            for _ in range(rng.randint(1, 3 * n)):
                u = rng.randrange(n)
                v = rng.randrange(n)
                w = round(rng.uniform(0.0, 5.0), 2)
                edges.append((u, v, w))
            # guarantee at least one cycle
            edges.append((rng.randrange(n), rng.randrange(n), 1.0))
            _check_graph(self, n, edges, [rng.randrange(n)])


class TestInputValidation(unittest.TestCase):
    def test_bad_vertex(self):
        with self.assertRaises(ValueError):
            graphcore.Graph(3, [(0, 3, 1.0)])
        with self.assertRaises(ValueError):
            graphcore.Graph(3, [(-1, 0, 1.0)])

    def test_non_finite_weight(self):
        with self.assertRaises(ValueError):
            graphcore.Graph(3, [(0, 1, float("nan"))])
        with self.assertRaises(ValueError):
            graphcore.Graph(3, [(0, 1, float("inf"))])

    def test_bad_source(self):
        g = graphcore.Graph(3, [])
        with self.assertRaises(ValueError):
            g.shortest_paths(3)
        with self.assertRaises(ValueError):
            g.shortest_paths([0, -1])

    def test_bad_shapes(self):
        with self.assertRaises(TypeError):
            graphcore.Graph(3, [(0, 1)])
        with self.assertRaises(TypeError):
            graphcore.Graph(3, [1, 2, 3])

    def test_negative_n(self):
        with self.assertRaises(ValueError):
            graphcore.Graph(-1, [])


class TestArrayLoader(unittest.TestCase):
    def test_matches_tuple_loader(self):
        edges = [(0, 1, 1.5), (1, 2, 2.0), (0, 2, 4.0), (2, 2, 0.0)]
        a = graphcore.Graph(3, edges)
        b = graphcore._native.build(3, [e[0] for e in edges],
                                    [e[1] for e in edges], [e[2] for e in edges])
        self.assertEqual(a.shortest_paths(0), b.shortest_paths(0))
        self.assertEqual(a.sccs(), b.sccs())

    def test_length_mismatch(self):
        with self.assertRaises(ValueError):
            graphcore._native.build(3, [0, 1], [1, 2, 0], [1.0, 2.0, 3.0])


class TestAnalyze(unittest.TestCase):
    def test_full_analysis(self):
        g = graphcore.Graph(4, [(0, 1, 2.0), (1, 2, 1.0), (0, 2, 5.0)])
        out = graphcore.analyze_graph(g, 0)
        self.assertEqual(out["shortest_paths"], [0.0, 2.0, 3.0, INF])
        self.assertEqual(out["components"], [[0], [1], [2], [3]])
        self.assertEqual(out["critical_path"], (5.0, [0, 2]))


if __name__ == "__main__":
    unittest.main(verbosity=2)
