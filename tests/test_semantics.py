"""Semantics and robustness checks that do not need the reference engine.

These focus on the contract the task pins down: half-open intervals, exact
boundaries, midnight and multi-day spans, deterministic ordering of same-instant
corrections, tariff renaming, and input validation.
"""

from __future__ import annotations

import os
import sys
import unittest
from decimal import Decimal

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from touledger import (  # noqa: E402
    Amendment,
    Ledger,
    SessionRecord,
    Tariff,
    units_from_kwh,
)
from tests import fixtures  # noqa: E402

DAY = 86400
MIDNIGHT = (fixtures.BASE // DAY) * DAY


def simple_ledger(device_classes=None, default_class=0):
    tariff = Tariff([(0, 0.30), (8 * 3600, 0.70), (22 * 3600, 0.45)])
    return Ledger(tariff, device_classes=device_classes or {0: 0},
                  default_class=default_class)


class BoundaryTests(unittest.TestCase):
    def test_session_ending_on_boundary_leaves_nothing_after(self):
        ledger = simple_ledger()
        ledger.ingest([SessionRecord(id=1, device=0, start=7 * 3600,
                                     end=8 * 3600, energy_kwh=1.0)])
        self.assertEqual(ledger.alloc(1), [(0, 0, 3600, 10000)])

    def test_session_starting_on_boundary_uses_new_segment(self):
        ledger = simple_ledger()
        ledger.ingest([SessionRecord(id=1, device=0, start=8 * 3600,
                                     end=9 * 3600, energy_kwh=1.0)])
        self.assertEqual(ledger.alloc(1), [(0, 1, 3600, 10000)])

    def test_midnight_crossing(self):
        ledger = simple_ledger()
        ledger.ingest([SessionRecord(id=1, device=0, start=MIDNIGHT - 1,
                                     end=MIDNIGHT + 1, energy_kwh=2.0)])
        alloc = ledger.alloc(1)
        self.assertEqual([a[0] for a in alloc], [MIDNIGHT // DAY - 1,
                                                 MIDNIGHT // DAY])
        self.assertEqual(sum(a[3] for a in alloc), 20000)

    def test_multi_day_session_splits_per_day(self):
        ledger = simple_ledger()
        ledger.ingest([SessionRecord(id=1, device=0, start=MIDNIGHT,
                                     end=MIDNIGHT + 3 * DAY, energy_kwh=9.0)])
        alloc = ledger.alloc(1)
        self.assertEqual(len(alloc), 9)  # 3 segments x 3 days
        self.assertEqual(sum(a[3] for a in alloc), 90000)
        self.assertEqual(len({a[0] for a in alloc}), 3)

    def test_energy_is_split_by_elapsed_seconds(self):
        ledger = simple_ledger()
        # 7000 s before 22:00, 200 s after: energy must split 7000:200.
        start = 22 * 3600 - 7000
        ledger.ingest([SessionRecord(id=1, device=0, start=start,
                                     end=start + 7200, energy_kwh=72.0)])
        parts = {a[1]: a[3] for a in ledger.alloc(1)}
        self.assertEqual(parts[1], 700000)
        self.assertEqual(parts[2], 20000)

    def test_zero_length_session(self):
        ledger = simple_ledger()
        ledger.ingest([SessionRecord(id=1, device=0, start=500, end=500,
                                     energy_kwh=0.0)])
        self.assertEqual(ledger.alloc(1), [])
        self.assertEqual(ledger.report().total_energy_eu, 0)

    def test_zero_length_with_energy_is_rejected(self):
        ledger = simple_ledger()
        with self.assertRaises(ValueError):
            ledger.ingest([SessionRecord(id=1, device=0, start=500, end=500,
                                         energy_kwh=1.0)])

    def test_bad_batch_applies_nothing(self):
        ledger = simple_ledger()
        good = SessionRecord(id=1, device=0, start=0, end=60, energy_kwh=1.0)
        bad = SessionRecord(id=2, device=0, start=100, end=50, energy_kwh=1.0)
        with self.assertRaises(ValueError):
            ledger.ingest([good, bad])
        self.assertEqual(ledger.outstanding()[1], 0)

    def test_negative_energy_is_rejected(self):
        ledger = simple_ledger()
        with self.assertRaises(ValueError):
            ledger.ingest([SessionRecord(id=1, device=0, start=0, end=60,
                                         energy_kwh=-1.0)])

    def test_finer_than_resolution_is_rejected(self):
        with self.assertRaises(ValueError):
            units_from_kwh(0.00001)  # 1e-5 kWh < 1e-4 resolution


class CorrectionOrderTests(unittest.TestCase):
    def test_same_instant_uses_seq_then_payload(self):
        ledger = simple_ledger()
        ledger.ingest([SessionRecord(id=1, device=0, start=0, end=3600,
                                     energy_kwh=1.0)])
        ledger.amend([
            Amendment(id=1, at=9, seq=5, fields=("energy",), energy_kwh=3.0),
            Amendment(id=1, at=9, seq=5, fields=("energy",), energy_kwh=4.0),
            Amendment(id=1, at=9, seq=2, fields=("energy",), energy_kwh=2.0),
        ])
        # Highest (at, seq, payload) wins: 4.0 kWh.
        self.assertEqual(ledger.outstanding()[0], 40000)

    def test_corrections_are_order_independent(self):
        def build(order):
            ledger = simple_ledger()
            ledger.ingest([SessionRecord(id=1, device=0, start=0, end=3600,
                                         energy_kwh=1.0)])
            ledger.amend(order)
            return ledger.report().total_energy_eu, ledger.alloc(1)

        first = Amendment(id=1, at=1, seq=0, fields=("energy",), energy_kwh=2.0)
        second = Amendment(id=1, at=2, seq=0, fields=("start",), start=3600)
        third = Amendment(id=1, at=3, seq=0, fields=("end",), end=7200)
        self.assertEqual(build([first, second, third]),
                         build([third, first, second]))

    def test_duplicate_is_idempotent(self):
        ledger = simple_ledger()
        ledger.ingest([SessionRecord(id=1, device=0, start=0, end=3600,
                                     energy_kwh=1.0)])
        correction = Amendment(id=1, at=1, fields=("energy",), energy_kwh=2.0)
        ledger.amend([correction, correction, correction])
        self.assertEqual(ledger.outstanding()[0], 20000)
        self.assertEqual(ledger.stats()["duplicate_amendments"], 2)

    def test_unknown_session_correction_rejected(self):
        ledger = simple_ledger()
        ledger.ingest([SessionRecord(id=1, device=0, start=0, end=60,
                                     energy_kwh=1.0)])
        with self.assertRaises(KeyError):
            ledger.amend([Amendment(id=99, at=1, fields=("energy",),
                                    energy_kwh=1.0)])

    def test_invalid_correction_is_rejected_locally(self):
        ledger = simple_ledger()
        ledger.ingest([SessionRecord(id=1, device=0, start=1000, end=2000,
                                     energy_kwh=1.0)])
        ledger.amend([
            Amendment(id=1, at=1, fields=("start", "end"), start=3000, end=2000),
            Amendment(id=1, at=2, fields=("start", "end"), start=0, end=2000),
        ])
        self.assertEqual(ledger.stats()["rejected_amendments"], 1)
        self.assertEqual(ledger.session(1).start, 0)


class TypeAndReprTests(unittest.TestCase):
    def test_report_row_exposes_decimal_views(self):
        ledger = simple_ledger()
        ledger.ingest([SessionRecord(id=1, device=0, start=0, end=3600,
                                     energy_kwh=3.6)])
        row = ledger.report().rows[0]
        self.assertEqual(row.kwh, Decimal("3.6"))
        self.assertEqual(row.amount, Decimal("1.08"))
        payload = row.as_dict()
        self.assertIn("rounding_au", payload)

    def test_report_helpers(self):
        ledger = simple_ledger()
        ledger.ingest([
            SessionRecord(id=1, device=0, start=0, end=3600, energy_kwh=1.0),
            SessionRecord(id=2, device=0, start=9 * 3600, end=10 * 3600,
                          energy_kwh=2.0),
        ])
        report = ledger.report()
        self.assertIsNotNone(report.row(0, 0))
        self.assertIsNone(report.row(5, 5))
        self.assertEqual(len(report), len(report.rows))
        self.assertEqual(list(report), list(report.rows))
        self.assertIn(0, report.by_class())

    def test_cell_query_order_and_shape(self):
        ledger = simple_ledger()
        ledger.ingest([SessionRecord(id=1, device=0, start=MIDNIGHT,
                                     end=MIDNIGHT + 2 * DAY, energy_kwh=4.0)])
        day = MIDNIGHT // DAY
        queries = [(0, 0, day, day + 2), (0, 1, day, day + 2),
                   (0, 2, day, day + 2), (9, 9, day, day + 2)]
        cols = ledger.cell_query(queries)
        self.assertEqual(len(cols), 4)
        self.assertEqual(list(cols.cls), [0, 0, 0, 9])
        self.assertEqual(cols.session_count[3], 0)
        total = sum(cols.energy_eu)
        self.assertEqual(total, 40000)

    def test_context_manager_closes(self):
        with simple_ledger() as ledger:
            ledger.ingest([])
        with self.assertRaises(ValueError):
            ledger.report()

    def test_empty_ledger_reports_nothing(self):
        ledger = simple_ledger()
        report = ledger.report()
        self.assertEqual(report.rows, ())
        self.assertEqual(report.total_energy_eu, 0)
        self.assertEqual(ledger.related(0, 0), [])
        self.assertEqual(ledger.changes(), [])


class ChangeLogTests(unittest.TestCase):
    def test_changes_list_only_touched_cells(self):
        ledger = simple_ledger(device_classes={0: 0, 1: 1}, default_class=2)
        ledger.ingest([
            SessionRecord(id=1, device=0, start=MIDNIGHT, end=MIDNIGHT + DAY,
                          energy_kwh=5.0),
            SessionRecord(id=2, device=1, start=MIDNIGHT + 3600,
                          end=MIDNIGHT + 7200, energy_kwh=1.0),
        ])
        ledger.checkpoint()
        ledger.amend([Amendment(id=2, at=1, fields=("energy",),
                                energy_kwh=2.0)])
        changes = ledger.changes()
        self.assertTrue(changes)
        self.assertTrue(all(c["cls"] == 1 for c in changes))
        self.assertEqual(sum(c["energy_eu"] for c in changes), 10000)

    def test_checkpoint_resets_the_log(self):
        ledger = simple_ledger()
        ledger.ingest([SessionRecord(id=1, device=0, start=0, end=60,
                                     energy_kwh=1.0)])
        self.assertTrue(ledger.changes())
        ledger.checkpoint()
        self.assertEqual(ledger.changes(), [])


if __name__ == "__main__":
    unittest.main()
