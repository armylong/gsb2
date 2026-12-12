"""Concurrency and determinism tests."""

from __future__ import annotations

import os
import sys
import threading
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from chainopt import Machine, Option, ProblemBuilder, Solver  # noqa: E402


def build_problem(seed=1, ops=300, machines=6):
    import random
    rng = random.Random(seed)
    b = ProblemBuilder()
    ids = [b.add_machine(period=1440, intervals=[(0, 460), (510, 940),
                                                 (990, 1400)])
           for _ in range(machines)]
    for _ in range(ops):
        d = rng.randint(5, 40)
        chosen = rng.sample(range(machines), 3)
        b.add_op([Option(ids[m], d, (3 + m % 4) * d) for m in chosen])
    return b.to_bytes()


class TestConcurrency(unittest.TestCase):
    def test_parallel_batches_agree_with_serial(self):
        blob = build_problem()
        serial = Solver(blob, threads=1)
        starts = list(range(0, 1440, 37))
        deadlines = [s + 60_000 for s in starts]
        want = serial.query_batch(starts, deadlines)

        results = {}
        errors = []

        def worker(k):
            try:
                solver = Solver(blob, threads=4)
                results[k] = solver.query_batch(starts, deadlines)
            except Exception as exc:  # pragma: no cover
                errors.append(exc)

        threads = [threading.Thread(target=worker, args=(k,)) for k in range(6)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(errors, [])
        for k in results:
            self.assertEqual(results[k], want)

    def test_shared_solver_parallel_calls(self):
        # One immutable Solver used from several Python threads at once.  Each
        # call uses its own output buffers, so results must be identical.
        blob = build_problem(ops=200)
        solver = Solver(blob, threads=1)
        starts = list(range(0, 1440, 91))
        deadlines = [s + 30_000 for s in starts]
        want = solver.query_batch(starts, deadlines)
        results = []
        lock = threading.Lock()

        def worker():
            out = solver.query_batch(starts, deadlines)
            with lock:
                results.append(out)

        threads = [threading.Thread(target=worker) for _ in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(len(results), 8)
        for out in results:
            self.assertEqual(out, want)

    def test_worker_count_does_not_change_answers(self):
        blob = build_problem(seed=2, ops=400)
        starts = list(range(0, 1440, 23))
        deadlines = [s + 40_000 for s in starts]
        base = Solver(blob, threads=1).query_batch(starts, deadlines)
        for threads in (2, 3, 8, 16):
            got = Solver(blob, threads=threads).query_batch(starts, deadlines)
            self.assertEqual(got, base)

    def test_repeated_calls_are_stable(self):
        blob = build_problem(seed=3)
        solver = Solver(blob, threads=4)
        starts = list(range(0, 1440, 53))
        deadlines = [s + 50_000 for s in starts]
        first = solver.query_batch(starts, deadlines)
        for _ in range(10):
            self.assertEqual(solver.query_batch(starts, deadlines), first)

    def test_query_batches_partition_correctly(self):
        # Splitting a batch must not change any answer.
        blob = build_problem(seed=4)
        solver = Solver(blob, threads=2)
        starts = list(range(0, 1440, 11))
        deadlines = [s + 45_000 for s in starts]
        whole = solver.query_batch(starts, deadlines)
        for cut in (1, 17, 64, len(starts) - 1):
            left = solver.query_batch(starts[:cut], deadlines[:cut])
            right = solver.query_batch(starts[cut:], deadlines[cut:])
            self.assertEqual(left + right, whole)


if __name__ == "__main__":
    unittest.main(verbosity=2)
