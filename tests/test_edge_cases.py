"""Edge cases and error handling."""

from __future__ import annotations

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from chainopt import (  # noqa: E402
    CO_EMPTY_CHAIN,
    CO_NO_FEASIBLE_CHAIN,
    CO_NO_PATH_IN_WINDOW,
    CO_OK,
    CO_REASON_DEADLINE_CONSTRAINT,
    CO_REASON_DEPENDENCY_CONFLICT,
    CO_REASON_NO_USABLE_OPTION,
    ChainOptError,
    Machine,
    Option,
    ProblemBuilder,
    Solver,
    Transition,
)


def make(machines, ops, transitions=(), explicit=False, threads=1):
    b = ProblemBuilder()
    b.machines = machines
    b.ops = ops
    b.transitions = list(transitions)
    b.transitions_explicit = explicit
    return Solver(b.to_bytes(), threads=threads)


class TestEdgeCases(unittest.TestCase):
    def test_empty_work_order(self):
        s = make([Machine()], [])
        self.assertEqual(s.num_ops, 0)
        r = s.query(42, 1000)
        self.assertEqual(r.status, CO_EMPTY_CHAIN)
        self.assertEqual(r.cost, 0)
        self.assertEqual(r.finish, 42)
        self.assertEqual(s.explain(42, 1000), [])
        r = s.query(42, 0)
        self.assertEqual(r.status, CO_EMPTY_CHAIN)

    def test_single_operation(self):
        s = make([Machine()], [[Option(0, 10, 5), Option(0, 5, 9)]])
        r = s.query(0, 100)
        self.assertEqual(r.cost, 5)
        self.assertEqual(r.finish, 10)
        r = s.query(0, 6)
        self.assertEqual(r.status, CO_OK)
        self.assertEqual(r.cost, 9)
        self.assertEqual(r.finish, 5)
        r = s.query(0, 4)
        self.assertEqual(r.status, CO_NO_PATH_IN_WINDOW)
        self.assertEqual(r.reason, CO_REASON_DEADLINE_CONSTRAINT)

    def test_machine_never_available(self):
        # period > 0 with no windows means "never available".
        s = make([Machine(period=60, intervals=[]),
                  Machine()],
                 [[Option(0, 5, 1), Option(1, 7, 3)]])
        r = s.query(0, 100)
        self.assertEqual(r.status, CO_OK)
        self.assertEqual(r.cost, 3)
        self.assertEqual(r.finish, 7)

    def test_all_options_unusable_is_structural(self):
        s = make([Machine(period=60, intervals=[])],
                 [[Option(0, 5, 1)]])
        r = s.query(0, 100)
        self.assertEqual(r.status, CO_NO_FEASIBLE_CHAIN)
        self.assertEqual(r.reason, CO_REASON_NO_USABLE_OPTION)
        self.assertEqual(r.conflict_op, 0)

    def test_option_longer_than_any_window(self):
        # Window is 10 minutes; a 12-minute operation can never run there.
        s = make([Machine(period=60, intervals=[(0, 10)]), Machine()],
                 [[Option(0, 12, 1), Option(1, 12, 2)]])
        r = s.query(0, 100)
        self.assertEqual(r.cost, 2)

    def test_dependency_conflict_is_structural(self):
        s = make([Machine(), Machine()],
                 [[Option(0, 5, 1)], [Option(1, 5, 1)]],
                 transitions=[Transition(1, 0, 0)], explicit=True)
        r = s.query(0, 100)
        self.assertEqual(r.status, CO_NO_FEASIBLE_CHAIN)
        self.assertEqual(r.reason, CO_REASON_DEPENDENCY_CONFLICT)
        self.assertEqual(r.conflict_op, 1)
        self.assertEqual(s.structural_conflict, 1)

    def test_start_after_every_window(self):
        s = make([Machine(0, [(0, 50)])], [[Option(0, 10, 1)]])
        r = s.query(40, 100)
        self.assertEqual(r.status, CO_OK)
        self.assertEqual(r.finish, 50)
        r = s.query(41, 100)
        self.assertEqual(r.status, CO_NO_PATH_IN_WINDOW)

    def test_exact_window_edge(self):
        # Operation ends exactly when the window closes: allowed (half-open).
        s = make([Machine(0, [(0, 50)])], [[Option(0, 10, 1)]])
        r = s.query(40, 100)
        self.assertEqual(r.finish, 50)
        r = s.query(41, 100)
        self.assertEqual(r.status, CO_NO_PATH_IN_WINDOW)

    def test_zero_gap_explicit_transitions(self):
        s = make([Machine(), Machine()],
                 [[Option(0, 5, 1)], [Option(1, 5, 1)]],
                 transitions=[Transition(0, 1, 0)], explicit=True)
        r = s.query(0, 100)
        self.assertEqual(r.status, CO_OK)
        self.assertEqual(r.finish, 10)

    def test_explicit_transition_gap_creates_wait(self):
        s = make([Machine()], [[Option(0, 5, 1)], [Option(0, 5, 1)]],
                 transitions=[Transition(0, 0, 30)], explicit=True)
        r = s.query(0, 100)
        self.assertEqual(r.finish, 40)

    def test_start_constraint_vs_deadline_constraint(self):
        # Absolute window [100, 120); an operation of 10 minutes can start at
        # 100..110.  Start 500 is too late for any chain: start_constraint.
        s = make([Machine(0, [(100, 120)])], [[Option(0, 10, 1)]])
        late = s.query(500, 10 ** 6)
        self.assertEqual(late.status, CO_NO_PATH_IN_WINDOW)
        self.assertEqual(late.reason_name, "start_constraint")
        # Start 0 is fine, deadline 90 is not: deadline_constraint.
        early = s.query(0, 90)
        self.assertEqual(early.status, CO_NO_PATH_IN_WINDOW)
        self.assertEqual(early.reason, CO_REASON_DEADLINE_CONSTRAINT)
        # best_finish explains how late the chain actually is.
        self.assertEqual(early.best_finish, 110)

    def test_absolute_window_no_repetition(self):
        s = make([Machine(0, [(100, 200)])], [[Option(0, 30, 1)]])
        self.assertEqual(s.query(0, 500).finish, 130)
        self.assertEqual(s.query(150, 500).finish, 180)
        self.assertEqual(s.query(171, 500).status, CO_NO_PATH_IN_WINDOW)

    def test_periodic_boundary(self):
        s = make([Machine(period=60, intervals=[(0, 10)])],
                 [[Option(0, 5, 1)]])
        self.assertEqual(s.query(0, 100).finish, 5)
        self.assertEqual(s.query(7, 100).finish, 65)
        self.assertEqual(s.query(10, 100).finish, 65)

    def test_deadline_before_start(self):
        s = make([Machine()], [[Option(0, 5, 1)]])
        r = s.query(100, 50)
        self.assertEqual(r.status, CO_NO_PATH_IN_WINDOW)

    def test_negative_inputs_rejected(self):
        s = make([Machine()], [[Option(0, 5, 1)]])
        with self.assertRaises(ValueError):
            s.query(-1, 10)
        with self.assertRaises(ValueError):
            s.query(0, -1)

    def test_bad_blob_messages(self):
        with self.assertRaises(ChainOptError):
            Solver(b"not a blob")
        b = ProblemBuilder()
        b.add_machine()
        b.add_op([Option(0, 5, 1)])
        blob = bytearray(b.to_bytes())
        blob[-1] ^= 0xFF
        with self.assertRaises(ChainOptError):
            Solver(bytes(blob))

    def test_builder_rejects_bad_input(self):
        b = ProblemBuilder()
        b.add_machine()
        with self.assertRaises(ValueError):
            b.add_machine(period=60, intervals=[(0, 70)])
        with self.assertRaises(ValueError):
            b.add_machine(period=60, intervals=[(30, 20)])
        with self.assertRaises(ValueError):
            b.add_op([])
        with self.assertRaises(ValueError):
            b.add_op([Option(5, 10, 1)])
        with self.assertRaises(ValueError):
            b.add_op([Option(0, 0, 1)])
        with self.assertRaises(ValueError):
            b.add_op([Option(0, 5, -1)])

    def test_explain_errors(self):
        s = make([Machine()], [[Option(0, 5, 1)]])
        with self.assertRaises(ChainOptError):
            s.explain(0, 4)  # infeasible
        self.assertEqual(s.explain(0, 100), [0])

    def test_memory_budget_reports_resource_limit(self):
        # A tiny DP budget with a Pareto frontier above the label cap must
        # report the resource limit rather than returning a possibly
        # suboptimal chain.
        b = ProblemBuilder()
        b.add_machine()
        # One operation with 2,000 mutually non-dominated options.
        b.add_op([Option(0, 1 + i, 4000 - i) for i in range(2000)])
        s = Solver(b.to_bytes(), memory_budget=50_000)
        r = s.query(0, 1_000_000)
        self.assertEqual(r.status, 4)
        self.assertEqual(r.status_name, "resource_limit")
        # With the default budget the same problem is answered exactly.
        ok = Solver(b.to_bytes()).query(0, 1_000_000)
        self.assertEqual(ok.status, CO_OK)
        self.assertEqual(ok.cost, 2001)

    def test_threads_zero_means_auto(self):
        s = make([Machine()], [[Option(0, 5, 1)]], threads=0)
        self.assertEqual(s.query(0, 10).status, CO_OK)


if __name__ == "__main__":
    unittest.main(verbosity=2)
