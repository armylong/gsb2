"""Randomised differential tests: C++ engine vs the Python reference.

Run with::

    PYTHONPATH=python python3 -m pytest tests -q
or
    PYTHONPATH=python python3 tests/test_engine.py
"""

from __future__ import annotations

import os
import random
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                os.pardir, "python"))

import ref  # noqa: E402
from chainopt import (  # noqa: E402
    CO_NO_FEASIBLE_CHAIN,
    CO_NO_PATH_IN_WINDOW,
    CO_OK,
    CO_REASON_DEADLINE_CONSTRAINT,
    CO_REASON_DEPENDENCY_CONFLICT,
    Machine,
    Option,
    ProblemBuilder,
    Solver,
    Transition,
)


def to_ref_problem(machines, ops, transitions, explicit):
    return (
        [(m.period, list(m.intervals)) for m in machines],
        [[(o.machine, o.duration, o.cost) for o in options]
         for options in ops],
        [(t.from_machine, t.to_machine, t.gap) for t in transitions],
        explicit,
    )


def ref_solve(refprob, start, deadline, **kw):
    return ref.solve(*refprob, start, deadline, **kw)


def random_problem(rng, *, n_ops=None, n_machines=None, n_options=None,
                   absolute=False, explicit=False, allow_zero_gap=True):
    n_machines = n_machines or rng.randint(1, 4)
    n_ops = n_ops if n_ops is not None else rng.randint(1, 7)
    machines = []
    for _ in range(n_machines):
        if absolute and rng.random() < 0.3:
            a = rng.randint(0, 200)
            machines.append(Machine(0, [(a, a + rng.randint(5, 400))]))
        elif rng.random() < 0.25:
            machines.append(Machine(0, []))
        else:
            period = rng.choice([60, 120, 240, 1440])
            windows = []
            t = rng.randint(0, 60)
            while t < period - 10:
                length = rng.randint(10, max(11, period // 3))
                end = min(period, t + length)
                if end - t >= 5:
                    windows.append((t, end))
                t = end + rng.randint(5, 60)
            if not windows:
                windows = [(0, period)]
            machines.append(Machine(period, windows))
    ops = []
    for _ in range(n_ops):
        k = n_options or rng.randint(1, 3)
        chosen = rng.sample(range(n_machines), min(k, n_machines))
        options = []
        for m in chosen:
            dur = rng.randint(3, 25)
            cost = rng.randint(0, 40) * dur // 3 + rng.randint(0, 5)
            options.append(Option(m, dur, cost))
        ops.append(options)
    transitions = []
    if explicit:
        for a in range(n_machines):
            for b in range(n_machines):
                if rng.random() < 0.75:
                    gap = 0 if allow_zero_gap and rng.random() < 0.5 \
                        else rng.randint(1, 20)
                    transitions.append(Transition(a, b, gap))
    return machines, ops, transitions, explicit


def build_solver(machines, ops, transitions, explicit, threads=1):
    b = ProblemBuilder()
    b.machines = [Machine(m.period, list(m.intervals)) for m in machines]
    b.ops = [[Option(o.machine, o.duration, o.cost) for o in options]
             for options in ops]
    b.transitions = list(transitions)
    b.transitions_explicit = explicit
    return Solver(b.to_bytes(), threads=threads)


class TestAgainstReference(unittest.TestCase):
    def test_periodic_random(self):
        rng = random.Random(1234)
        checked = 0
        for case in range(120):
            machines, ops, transitions, explicit = random_problem(rng)
            solver = build_solver(machines, ops, transitions, explicit)
            refprob = to_ref_problem(machines, ops, transitions, explicit)
            for _ in range(12):
                start = rng.randint(0, 3000)
                deadline = start + rng.randint(1, 4000)
                got = solver.query(start, deadline)
                want = ref_solve(refprob, start, deadline)
                self.assert_match(got, want, case, start, deadline)
                checked += 1
        self.assertGreater(checked, 1000)

    def test_absolute_windows_random(self):
        rng = random.Random(99)
        for case in range(80):
            machines, ops, transitions, explicit = random_problem(
                rng, absolute=True, n_ops=6)
            solver = build_solver(machines, ops, transitions, explicit)
            refprob = to_ref_problem(machines, ops, transitions, explicit)
            for _ in range(10):
                start = rng.randint(0, 500)
                deadline = start + rng.randint(1, 2000)
                got = solver.query(start, deadline)
                want = ref_solve(refprob, start, deadline)
                self.assert_match(got, want, case, start, deadline)

    def test_explicit_transitions_random(self):
        rng = random.Random(777)
        for case in range(80):
            machines, ops, transitions, explicit = random_problem(
                rng, explicit=True, n_ops=5)
            solver = build_solver(machines, ops, transitions, explicit)
            refprob = to_ref_problem(machines, ops, transitions, explicit)
            for _ in range(10):
                start = rng.randint(0, 800)
                deadline = start + rng.randint(1, 2000)
                got = solver.query(start, deadline)
                want = ref_solve(refprob, start, deadline)
                self.assert_match(got, want, case, start, deadline)

    def assert_match(self, got, want, case, start, deadline):
        ctx = f"case={case} start={start} deadline={deadline}"
        if want["status"] == "ok":
            self.assertEqual(got.status, CO_OK, ctx)
            self.assertEqual(got.cost, want["cost"], ctx)
            self.assertEqual(got.finish, want["finish"], ctx)
            self.assertEqual(got.first, want["first"], ctx)
            self.assertEqual(got.last, want["last"], ctx)
        elif want["status"] == "empty_chain":
            self.assertTrue(got.empty, ctx)
        elif want["status"] == "no_feasible_chain":
            self.assertEqual(got.status, CO_NO_FEASIBLE_CHAIN, ctx)
            self.assertEqual(got.conflict_op, want["conflict_op"], ctx)
        else:
            self.assertEqual(got.status, CO_NO_PATH_IN_WINDOW, ctx)

    def test_explain_matches_query(self):
        rng = random.Random(4242)
        for _ in range(60):
            machines, ops, transitions, explicit = random_problem(rng, n_ops=6)
            solver = build_solver(machines, ops, transitions, explicit)
            refprob = to_ref_problem(machines, ops, transitions, explicit)
            start = rng.randint(0, 1000)
            deadline = start + rng.randint(1, 3000)
            got = solver.query(start, deadline)
            want = ref_solve(refprob, start, deadline, keep_chain=True)
            if want["status"] != "ok":
                continue
            chain = solver.explain(start, deadline)
            self.assertEqual(len(chain), len(ops))
            self.assertEqual(chain, want["chain"])
            self.assertEqual(replay_cost(machines, ops, chain), got.cost)


class TestInvariants(unittest.TestCase):
    def test_batch_equals_single(self):
        rng = random.Random(5)
        machines, ops, transitions, explicit = random_problem(rng, n_ops=8)
        solver = build_solver(machines, ops, transitions, explicit)
        starts = [rng.randint(0, 4000) for _ in range(200)]
        deadlines = [s + rng.randint(1, 3000) for s in starts]
        batch = solver.query_batch(starts, deadlines)
        for s, d, r in zip(starts, deadlines, batch):
            self.assertEqual(solver.query(s, d), r)

    def test_thread_count_does_not_change_results(self):
        rng = random.Random(6)
        machines, ops, transitions, explicit = random_problem(rng, n_ops=9)
        base = build_solver(machines, ops, transitions, explicit, threads=1)
        starts = [rng.randint(0, 5000) for _ in range(300)]
        deadlines = [s + rng.randint(1, 4000) for s in starts]
        want = base.query_batch(starts, deadlines)
        for threads in (2, 4, 8):
            other = build_solver(machines, ops, transitions, explicit,
                                 threads=threads)
            self.assertEqual(other.query_batch(starts, deadlines), want)

    def test_result_order_is_input_order(self):
        rng = random.Random(17)
        machines, ops, transitions, explicit = random_problem(rng, n_ops=5)
        solver = build_solver(machines, ops, transitions, explicit)
        starts = [rng.randint(0, 1000) for _ in range(50)]
        deadlines = [rng.randint(0, 1500) for _ in range(50)]
        results = solver.query_batch(starts, deadlines)
        # Query a shuffled order and compare.
        order = list(range(50))
        rng.shuffle(order)
        shuffled = solver.query_batch([starts[i] for i in order],
                                      [deadlines[i] for i in order])
        for slot, idx in enumerate(order):
            self.assertEqual(shuffled[slot], results[idx])

    def test_best_finish_consistent_single_and_batch(self):
        rng = random.Random(23)
        machines, ops, transitions, explicit = random_problem(rng, n_ops=7)
        solver = build_solver(machines, ops, transitions, explicit, threads=3)
        starts = [rng.randint(0, 3000) for _ in range(150)]
        # Mix feasible and infeasible deadlines.
        deadlines = [s + rng.choice([1, 50, 500, 5000]) for s in starts]
        batch = solver.query_batch(starts, deadlines)
        for s, d, r in zip(starts, deadlines, batch):
            single = solver.query(s, d)
            self.assertEqual(single.best_finish, r.best_finish)
            if r.status_name == "no_path_in_window" and r.best_finish >= 0:
                self.assertGreaterEqual(r.best_finish, s)

    def test_deterministic_repeat(self):
        rng = random.Random(8)
        machines, ops, transitions, explicit = random_problem(rng, n_ops=6)
        solver = build_solver(machines, ops, transitions, explicit)
        starts = [rng.randint(0, 900) for _ in range(100)]
        deadlines = [s + rng.randint(0, 900) for s in starts]
        first = solver.query_batch(starts, deadlines)
        for _ in range(5):
            self.assertEqual(solver.query_batch(starts, deadlines), first)


def replay_cost(machines, ops, chain):
    """Sum of option costs along a chain (option ids are flat and ordered)."""
    offsets = []
    acc = 0
    for options in ops:
        offsets.append(acc)
        acc += len(options)
    total = 0
    for i, opt_id in enumerate(chain):
        total += ops[i][opt_id - offsets[i]].cost
    return total


if __name__ == "__main__":
    unittest.main(verbosity=2)
