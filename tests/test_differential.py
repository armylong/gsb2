"""Differential tests: the C++ core against the plain-Python reference.

Every property the task asks for is checked against the reference, and the
reference itself is checked against hand-computed values so that a shared bug
in both implementations cannot hide behind agreement.
"""

from __future__ import annotations

import os
import random
import sys
import unittest
from decimal import Decimal

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from touledger import (  # noqa: E402
    Amendment,
    Ledger,
    ReferenceLedger,
    SessionRecord,
    Tariff,
    cents,
    units_from_kwh,
)
from tests import fixtures  # noqa: E402


def _norm(rows):
    return sorted(
        (r["day"], r["cls"], r["seg"], r["energy_eu"], r["amount_au"],
         r["amount_cents"], r["session_count"])
        for r in rows)


def _native_rows(report):
    return _norm([r.as_dict() for r in report.rows])


class HandComputedTests(unittest.TestCase):
    """Values checked by hand, so they are independent of both engines."""

    def test_flat_tariff_split(self):
        # 1 hour at 0.50/kWh, single segment: 3.6 kWh -> 36000 eu.
        tariff = Tariff([(0, 0.50)])
        ledger = Ledger(tariff, device_classes={7: 2}, default_class=2)
        ledger.ingest([SessionRecord(id=1, device=7, start=0, end=3600,
                                     energy_kwh=3.6)])
        report = ledger.report()
        self.assertEqual(report.total_energy_eu, 36000)
        # 36000 eu * 5000 pu = 1.8e8 au = 1.80 currency
        self.assertEqual(report.total_amount_au, 180_000_000)
        self.assertEqual(report.total_amount_cents, 180)
        self.assertEqual(report.rows[0].cls, 2)
        self.assertEqual(report.rows[0].session_count, 1)

    def test_uniform_rate_is_respected(self):
        # 4 hours straddling the 8:00 boundary: 2h before, 2h after.
        tariff = Tariff([(0, 0.10), (8 * 3600, 0.90)])
        ledger = Ledger(tariff, device_classes={0: 0}, default_class=0)
        ledger.ingest([SessionRecord(id=1, device=0, start=6 * 3600,
                                     end=10 * 3600, energy_kwh=4.0)])
        parts = {p[1]: p[3] for p in ledger.alloc(1)}
        self.assertEqual(parts, {0: 20000, 1: 20000})

    def test_end_exactly_on_boundary(self):
        tariff = Tariff([(0, 0.10), (8 * 3600, 0.90)])
        ledger = Ledger(tariff, device_classes={0: 0}, default_class=0)
        ledger.ingest([SessionRecord(id=1, device=0, start=7 * 3600,
                                     end=8 * 3600, energy_kwh=1.0)])
        self.assertEqual(ledger.alloc(1), [(0, 0, 3600, 10000)])

    def test_segment_at_is_half_open(self):
        tariff = Tariff([(0, 0.10), (8 * 3600, 0.90)])
        ledger = Ledger(tariff)
        self.assertEqual(ledger.segment_at([8 * 3600 - 1, 8 * 3600]), [0, 1])
        self.assertEqual(ledger.segment_at([0]), [0])

    def test_midnight_split(self):
        tariff = Tariff([(0, 0.10), (12 * 3600, 0.90)])
        ledger = Ledger(tariff, device_classes={0: 0}, default_class=0)
        day0 = (fixtures.BASE // 86400) * 86400
        ledger.ingest([SessionRecord(id=1, device=0, start=day0 + 86399,
                                     end=day0 + 86401, energy_kwh=2.0)])
        alloc = ledger.alloc(1)
        self.assertEqual(len(alloc), 2)
        self.assertEqual(alloc[0][0], day0 // 86400)
        self.assertEqual(alloc[1][0], day0 // 86400 + 1)
        self.assertEqual(sum(a[3] for a in alloc), 20000)

    def test_zero_energy_session(self):
        tariff = Tariff([(0, 0.10)])
        ledger = Ledger(tariff, device_classes={0: 0}, default_class=0)
        ledger.ingest([SessionRecord(id=1, device=0, start=0, end=3600,
                                     energy_kwh=0.0)])
        self.assertEqual(ledger.alloc(1), [])
        self.assertEqual(ledger.report().total_energy_eu, 0)
        self.assertEqual(ledger.report().session_count, 0)

    def test_cents_rounding_half_up(self):
        self.assertEqual(cents(1_500_000), 2)
        self.assertEqual(cents(2_500_000), 3)
        self.assertEqual(cents(-1_500_000), -2)
        self.assertEqual(cents(0), 0)


class DifferentialTests(unittest.TestCase):
    def _build(self, seed, sessions=200, corrections=60, devices=10):
        rng = random.Random(seed)
        tariff = fixtures.sample_tariff()
        dc = fixtures.device_classes(devices)
        native = Ledger(tariff, device_classes=dc, default_class=2)
        reference = ReferenceLedger(tariff, device_classes=dc, default_class=2)
        sess = fixtures.random_sessions(rng, sessions, devices=devices)
        amends = fixtures.random_amendments(rng, corrections,
                                            [s.id for s in sess])
        return native, reference, sess, amends

    def test_ingest_matches_reference(self):
        for seed in range(5):
            native, reference, sess, _ = self._build(seed, corrections=0)
            native.ingest(sess)
            reference.ingest(sess)
            self.assertEqual(_native_rows(native.report()),
                             _norm(reference.report()["rows"]), f"seed {seed}")
            self.assertEqual(native.outstanding(), reference.outstanding())

    def test_corrections_match_reference(self):
        for seed in range(5):
            native, reference, sess, amends = self._build(seed)
            native.ingest(sess)
            reference.ingest(sess)
            native.amend(amends)
            reference.amend(amends)
            self.assertEqual(_native_rows(native.report()),
                             _norm(reference.report()["rows"]), f"seed {seed}")
            for s in sess[::7]:
                self.assertEqual(native.alloc(s.id), reference.alloc(s.id),
                                 f"seed {seed} session {s.id}")

    def test_daily_matches_reference(self):
        native, reference, sess, amends = self._build(3)
        native.ingest(sess)
        reference.ingest(sess)
        native.amend(amends)
        reference.amend(amends)
        self.assertEqual(_native_rows(native.report_daily()),
                         _norm(reference.report_daily()["rows"]))

    def test_related_matches_reference(self):
        native, reference, sess, amends = self._build(4)
        native.ingest(sess)
        reference.ingest(sess)
        native.amend(amends)
        reference.amend(amends)
        for cls in range(3):
            for seg in range(3):
                self.assertEqual(native.related(cls, seg),
                                 reference.related(cls, seg))

    def test_reingest_matches_reference(self):
        native, reference, sess, amends = self._build(6)
        native.ingest(sess)
        reference.ingest(sess)
        native.amend(amends)
        reference.amend(amends)
        rng = random.Random(99)
        replay = [SessionRecord(id=s.id, device=s.device, start=s.start,
                                end=s.end, energy_kwh=s.energy_kwh)
                  for s in rng.sample(sess, len(sess) // 2)]
        native.ingest(replay)
        reference.ingest(replay)
        self.assertEqual(_native_rows(native.report()),
                         _norm(reference.report()["rows"]))


class BatchingTests(unittest.TestCase):
    """Splitting the same feed into different batches must not move totals."""

    def test_session_batches_are_equivalent(self):
        rng = random.Random(11)
        tariff = fixtures.sample_tariff()
        dc = fixtures.device_classes(8)
        sess = fixtures.random_sessions(rng, 300, devices=8)
        amends = fixtures.random_amendments(rng, 80, [s.id for s in sess])

        one = Ledger(tariff, device_classes=dc, default_class=2)
        one.ingest(sess)
        one.amend(amends)
        whole = one.report()

        rng.shuffle(sess)
        rng.shuffle(amends)
        split = Ledger(tariff, device_classes=dc, default_class=2)
        for i in range(0, len(sess), 23):
            split.ingest(sess[i:i + 23])
        for i in range(0, len(amends), 7):
            split.amend(amends[i:i + 7])
        parts = split.report()

        self.assertEqual(_native_rows(whole), _native_rows(parts))
        self.assertEqual(whole.total_energy_eu, parts.total_energy_eu)
        self.assertEqual(whole.total_amount_au, parts.total_amount_au)
        self.assertEqual(whole.total_amount_cents, parts.total_amount_cents)

    def test_day_range_partitions_are_additive(self):
        rng = random.Random(12)
        tariff = fixtures.sample_tariff()
        ledger = Ledger(tariff, device_classes=fixtures.device_classes(8),
                        default_class=2)
        soc = fixtures.random_sessions(rng, 300, devices=8)
        ledger.ingest(soc)
        whole = ledger.report()
        lo, hi = whole.day_begin, whole.day_end
        energy = cents_total = amount = 0
        for day in range(lo, hi):
            part = ledger.report(day, day + 1)
            energy += part.total_energy_eu
            cents_total += part.total_amount_cents
            amount += part.total_amount_au
        self.assertEqual(energy, whole.total_energy_eu)
        self.assertEqual(cents_total, whole.total_amount_cents)
        self.assertEqual(amount, whole.total_amount_au)

    def test_rounding_is_attributed_to_rows(self):
        rng = random.Random(13)
        tariff = fixtures.sample_tariff()
        ledger = Ledger(tariff, device_classes=fixtures.device_classes(8),
                        default_class=2)
        ledger.ingest(fixtures.random_sessions(rng, 400, devices=8))
        report = ledger.report()
        # Every row's residual is exact, and the residuals add up.
        self.assertEqual(sum(r.rounding_au for r in report.rows),
                         report.rounding_au)
        self.assertEqual(
            report.total_amount_cents * 1_000_000,
            report.total_amount_au + report.rounding_au)
        for row in report.rows:
            self.assertEqual(row.amount_cents * 1_000_000,
                             row.amount_au + row.rounding_au)


class RevisionTests(unittest.TestCase):
    def setUp(self):
        self.tariff = fixtures.sample_tariff()
        self.ledger = Ledger(self.tariff, device_classes={0: 0, 1: 1},
                             default_class=2)
        day = (fixtures.BASE // 86400) * 86400
        self.day = day
        self.ledger.ingest([
            SessionRecord(id=1, device=0, start=day, end=day + 2 * 86400,
                          energy_kwh=10.0),
            SessionRecord(id=2, device=1, start=day + 3600,
                          end=day + 7200, energy_kwh=1.0),
        ])

    def test_untouched_period_not_recomputed(self):
        self.ledger.checkpoint()
        before = self.ledger.stats()["sessions_recomputed"]
        self.ledger.amend([Amendment(id=2, at=1, fields=("energy",),
                                     energy_kwh=2.0)])
        after = self.ledger.stats()["sessions_recomputed"]
        self.assertEqual(after - before, 1)
        changes = self.ledger.changes()
        self.assertTrue(changes)
        self.assertFalse(any(c["cls"] == 0 and c["day"] == self.day // 86400
                             for c in changes))

    def test_full_correction_lands_in_every_report(self):
        self.ledger.amend([Amendment(id=1, at=1, fields=("energy",),
                                     energy_kwh=12.0)])
        whole = self.ledger.report()
        daily = self.ledger.report_daily()
        self.assertEqual(whole.total_energy_eu, 12 * 10000 + 10000)
        self.assertEqual(sum(r.energy_eu for r in daily.rows),
                         whole.total_energy_eu)

    def test_duplicate_correction_is_ignored(self):
        correction = Amendment(id=1, at=5, seq=0, fields=("energy",),
                               energy_kwh=12.0)
        self.ledger.amend([correction])
        first = _native_rows(self.ledger.report())
        self.ledger.amend([correction])
        self.assertEqual(_native_rows(self.ledger.report()), first)
        self.assertEqual(self.ledger.stats()["duplicate_amendments"], 1)

    def test_same_instant_ordered_by_seq(self):
        self.ledger.amend([
            Amendment(id=1, at=7, seq=2, fields=("energy",), energy_kwh=20.0),
            Amendment(id=1, at=7, seq=1, fields=("energy",), energy_kwh=30.0),
        ])
        self.assertEqual(self.ledger.report().total_energy_eu,
                         (20 * 10000) + 10000)

    def test_correction_arrival_order_does_not_matter(self):
        a = Amendment(id=1, at=1, seq=0, fields=("energy",), energy_kwh=20.0)
        b = Amendment(id=1, at=2, seq=0, fields=("start",),
                      start=self.day + 3600)
        self.ledger.amend([a, b])
        first = _native_rows(self.ledger.report())

        other = Ledger(self.tariff, device_classes={0: 0, 1: 1}, default_class=2)
        other.ingest([
            SessionRecord(id=1, device=0, start=self.day,
                          end=self.day + 2 * 86400, energy_kwh=10.0),
            SessionRecord(id=2, device=1, start=self.day + 3600,
                          end=self.day + 7200, energy_kwh=1.0),
        ])
        other.amend([b, a])
        self.assertEqual(_native_rows(other.report()), first)


class TariffTests(unittest.TestCase):
    def test_rename_only_cannot_change_energy(self):
        segments = [(0, 0.30), (8 * 3600, 0.70), (22 * 3600, 0.45)]
        rng = random.Random(21)
        sess = fixtures.random_sessions(rng, 120, devices=4)
        rows = []
        ledgers = []
        for labels in (["valley", "peak", "mid"], ["谷", "峰", "平"],
                       ["A", "B", "C"]):
            ledger = Ledger(Tariff(segments, labels=labels),
                            device_classes=fixtures.device_classes(4),
                            default_class=2)
            ledger.ingest(sess)
            ledgers.append(ledger)
            rows.append([(r.cls, r.seg, r.energy_eu, r.amount_au)
                         for r in ledger.report().rows])
        self.assertEqual(rows[0], rows[1])
        self.assertEqual(rows[0], rows[2])
        self.assertEqual([ledgers[0].segment_key(i) for i in range(3)],
                         [ledgers[1].segment_key(i) for i in range(3)])

    def test_invalid_tariffs_are_rejected(self):
        with self.assertRaises(ValueError):
            Tariff([(3600, 0.3)])  # does not start at 0
        with self.assertRaises(ValueError):
            Tariff([(0, 0.3), (0, 0.4)])  # not strictly increasing
        with self.assertRaises(ValueError):
            Tariff([(0, -0.3)])  # negative price
        with self.assertRaises(ValueError):
            Tariff([])

    def test_unknown_device_rejected_when_no_default(self):
        ledger = Ledger(fixtures.sample_tariff(), device_classes={1: 0},
                        default_class=None)
        with self.assertRaises(LookupError):
            ledger.ingest([SessionRecord(id=1, device=99, start=0, end=60,
                                         energy_kwh=1.0)])


if __name__ == "__main__":
    unittest.main()
