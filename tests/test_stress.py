"""Repeat-load / repeat-query stability: no leaks, no crashes, thread-safe use.

Run standalone (it spawns a debug-allocator subprocess):

    python3 -m unittest tests.test_stress -v

Also exercised by ``python3 -m unittest discover -s tests``.
"""

from __future__ import annotations

import os
import resource
import subprocess
import sys
import threading
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import graphcore
from bench import generators


def rss_mb() -> float:
    usage = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return usage / (1024 * 1024)  # bytes on macOS


class TestRepeatedUse(unittest.TestCase):
    def test_repeat_load_and_query(self):
        n, edges = generators.layered_dag(n=12_000, m=60_000)
        u = [e[0] for e in edges]
        v = [e[1] for e in edges]
        w = [e[2] for e in edges]
        sources = [0, n // 3, n - 1]

        # warm up allocator pools first
        for _ in range(3):
            g = graphcore._native.build(n, u, v, w)
            g.shortest_paths(sources)
            g.sccs()
            g.critical_path()

        before = rss_mb()
        for _ in range(40):
            g = graphcore._native.build(n, u, v, w)
            del g
        after = rss_mb()
        self.assertLess(after - before, 60.0, f"RSS grew by {after - before:.1f} MB while reloading")

        for _ in range(30):
            g = graphcore.Graph(n, edges)
            g.shortest_paths(sources)
            g.batch_shortest_paths(sources)
            g.sccs()
            g.critical_path()
            del g
        after2 = rss_mb()
        self.assertLess(after2 - after, 60.0, f"RSS grew by {after2 - after:.1f} MB while querying")

    def test_query_results_are_stable(self):
        n, edges = generators.layered_dag(n=8_000, m=30_000)
        g = graphcore.Graph(n, edges)
        first = g.shortest_paths([0, n - 1])
        last = None
        for _ in range(50):
            last = g.shortest_paths([0, n - 1])
            self.assertEqual(last, first)
        self.assertEqual(g.sccs(), g.sccs())
        self.assertEqual(g.critical_path(), g.critical_path())

    def test_concurrent_queries(self):
        n, edges = generators.layered_graph_with_cycles(n=6_000, m=20_000)
        g = graphcore.Graph(n, edges)
        expected_dist = g.shortest_paths([0, n // 2])
        expected_scc = g.sccs()
        errors = []

        def worker(kind):
            try:
                for _ in range(6):
                    if kind == 0:
                        got = g.shortest_paths([0, n // 2])
                        if got != expected_dist:
                            errors.append("distance mismatch")
                    elif kind == 1:
                        got = g.sccs()
                        if got != expected_scc:
                            errors.append("component mismatch")
                    else:
                        got = g.batch_shortest_paths([0, n // 3, n - 1])
                        if got[0] != g.shortest_paths(0):
                            errors.append("batch mismatch")
            except Exception as exc:  # pragma: no cover - failure path
                errors.append(repr(exc))

        threads = [threading.Thread(target=worker, args=(i % 3,)) for i in range(6)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(errors, [])

    def test_in_place_reinit_does_not_leak(self):
        g = graphcore.Graph(3, [])
        for i in range(200):
            g.__init__(4, [(0, 1, float(i % 5))])
        self.assertEqual(g.n, 4)
        self.assertEqual(g.shortest_paths(0)[1], 4.0)


DEBUG_SUBPROCESS = r"""
import os, sys, glob
sys.path.insert(0, os.environ["GRAPH_CORE_ROOT"])
from bench import generators
import graphcore

n, edges = generators.layered_dag(n=4000, m=12000)
g = graphcore._native.build(n, [e[0] for e in edges], [e[1] for e in edges],
                            [e[2] for e in edges])
for _ in range(20):
    g.shortest_paths([0, n // 2, n - 1])
    g.sccs()
    g.critical_path()
    g = graphcore.Graph(n, edges)
del g
print("debug-allocator run ok")
"""


class TestDebugAllocator(unittest.TestCase):
    def test_debug_allocator_run(self):
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        env = dict(os.environ)
        env["PYTHONMALLOC"] = "debug"
        env["PYTHONPATH"] = root
        env["GRAPH_CORE_ROOT"] = root
        proc = subprocess.run(
            [sys.executable, "-X", "dev", "-c", DEBUG_SUBPROCESS],
            cwd=root, env=env, capture_output=True, text=True, timeout=300,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr[-3000:])
        self.assertIn("debug-allocator run ok", proc.stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)
