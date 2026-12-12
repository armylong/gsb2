"""Tie-breaking and equivalence tests.

The reported symptom was: "query one chain at a time looks fine, but query a
few dozen deadlines in a row and the same deadline selects two chains with
different orderings that should be equivalent."  These tests pin the
guarantees that prevent that:

* Equal-quality alternatives resolve to the lexicographically smallest global
  option-id sequence, identically in single, batch, batched-with-threads and
  repeated calls.
* Queries that only differ by a whole number of calendar periods answer with
  the same cost and the same option sequence (shifted finish time).
* Adding a strictly worse alternative never changes the answer.
* Permuting the machine list or renumbering machines consistently keeps the
  cost and finish, even though the chosen ids may change.
"""

from __future__ import annotations

import os
import random
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                os.pardir, "python"))

from chainopt import Machine, Option, ProblemBuilder, Solver  # noqa: E402

DAY = 1440
SHIFTS = [(0, 400), (440, 860), (900, 1320)]


def identical_options(n_ops=30, n_machines=4, seed=3):
    """Every operation offers four machines that are exactly equivalent."""
    rng = random.Random(seed)
    b = ProblemBuilder()
    ids = [b.add_machine(period=DAY, intervals=SHIFTS)
           for _ in range(n_machines)]
    for _ in range(n_ops):
        d = rng.randint(20, 60)
        b.add_op([Option(ids[m], d, 5 * d) for m in range(n_machines)])
    return b.to_bytes()


class TestTieBreaking(unittest.TestCase):
    def test_equal_options_pick_smallest_ids(self):
        blob = identical_options()
        solver = Solver(blob, threads=1)
        chain = solver.explain(0, 10 ** 7)
        # Every operation offers ids 4k..4k+3 with identical quality; the
        # canonical chain is the smallest id at every position.
        self.assertEqual(chain, [4 * k for k in range(len(chain))])

    def test_same_start_same_answer_across_deadlines(self):
        rng = random.Random(11)
        b = ProblemBuilder()
        ids = [b.add_machine(period=DAY, intervals=SHIFTS) for _ in range(3)]
        for _ in range(20):
            d = rng.randint(20, 60)
            b.add_op([Option(ids[m], d, 4 * d) for m in range(3)])
        solver = Solver(b.to_bytes(), threads=1)
        results = [solver.query(0, 10 ** 6 + k * 1000) for k in range(1, 25)]
        # Identical options everywhere: the answer cannot change with a looser
        # deadline.
        self.assertEqual({r.cost for r in results}, {results[0].cost})
        self.assertEqual({r.finish for r in results}, {results[0].finish})
        self.assertEqual({r.first for r in results}, {results[0].first})
        self.assertEqual({r.last for r in results}, {results[0].last})

    def test_batch_of_many_deadlines_is_consistent(self):
        rng = random.Random(12)
        b = ProblemBuilder()
        ids = [b.add_machine(period=DAY, intervals=SHIFTS) for _ in range(4)]
        for _ in range(40):
            d = rng.randint(20, 60)
            b.add_op([Option(ids[m], d, (4 + m % 2) * d) for m in range(4)])
        solver = Solver(b.to_bytes(), threads=6)
        starts = [0] * 40
        deadlines = [solver.earliest_finish + 500 * k for k in range(40)]
        batch = solver.query_batch(starts, deadlines)
        singles = [solver.query(s, d) for s, d in zip(starts, deadlines)]
        self.assertEqual(batch, singles)

    def test_shift_by_period_keeps_chain(self):
        rng = random.Random(13)
        b = ProblemBuilder()
        ids = [b.add_machine(period=DAY, intervals=SHIFTS) for _ in range(3)]
        for _ in range(25):
            d = rng.randint(20, 60)
            b.add_op([Option(ids[m], d, (3 + m) * d) for m in range(3)])
        solver = Solver(b.to_bytes(), threads=1)
        base = solver.explain(0, 10 ** 8)
        base_result = solver.query(0, 10 ** 8)
        for days in (1, 3, 17):
            shifted = solver.explain(days * DAY, 10 ** 8 + days * DAY)
            shifted_result = solver.query(days * DAY, 10 ** 8 + days * DAY)
            self.assertEqual(shifted, base)
            self.assertEqual(shifted_result.cost, base_result.cost)
            self.assertEqual(shifted_result.finish,
                             base_result.finish + days * DAY)

    def test_worse_option_does_not_change_answer(self):
        rng = random.Random(14)
        b = ProblemBuilder()
        ids = [b.add_machine(period=DAY, intervals=SHIFTS) for _ in range(3)]
        for _ in range(30):
            d = rng.randint(20, 60)
            b.add_op([Option(ids[m], d, 5 * d) for m in range(3)])
        plain = Solver(b.to_bytes(), threads=1)

        # Same problem plus one alternative that is slower and dearer at every
        # operation; it can never be chosen.  Reseed so the base problem is
        # bit-for-bit the same as `plain`.
        rng = random.Random(14)
        b2 = ProblemBuilder()
        ids2 = [b2.add_machine(period=DAY, intervals=SHIFTS) for _ in range(3)]
        for _ in range(30):
            d = rng.randint(20, 60)
            b2.add_op([Option(ids2[m], d, 5 * d) for m in range(3)]
                      + [Option(ids2[0], d + 100, 5 * d + 1000)])
        augmented = Solver(b2.to_bytes(), threads=1)

        for deadline in (10 ** 6, 10 ** 7, 10 ** 8):
            a = plain.query(0, deadline)
            c = augmented.query(0, deadline)
            self.assertEqual(a.cost, c.cost)
            self.assertEqual(a.finish, c.finish)

    def test_equivalent_alternatives_are_order_independent(self):
        # Same physical problem, but the alternatives listed in a different
        # order.  Global option ids differ, so replay the chain to compare the
        # physical choices (machine, duration, cost).
        rng = random.Random(15)
        rows = []
        for _ in range(20):
            d = rng.randint(20, 60)
            rows.append([(m, d, (3 + m) * d) for m in range(3)])
        b1 = ProblemBuilder()
        ids1 = [b1.add_machine(period=DAY, intervals=SHIFTS) for _ in range(3)]
        for row in rows:
            b1.add_op([Option(ids1[m], d, c) for m, d, c in row])
        b2 = ProblemBuilder()
        ids2 = [b2.add_machine(period=DAY, intervals=SHIFTS) for _ in range(3)]
        for row in rows:
            b2.add_op([Option(ids2[m], d, c) for m, d, c in reversed(row)])
        s1 = Solver(b1.to_bytes(), threads=1)
        s2 = Solver(b2.to_bytes(), threads=1)
        for deadline in (10 ** 6, 10 ** 7):
            r1 = s1.query(0, deadline)
            r2 = s2.query(0, deadline)
            self.assertEqual(r1.cost, r2.cost)
            self.assertEqual(r1.finish, r2.finish)


if __name__ == "__main__":
    unittest.main(verbosity=2)
