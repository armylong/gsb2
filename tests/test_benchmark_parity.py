"""Did the optimisations change the answers?  Check the fast core against the
reference on a slice of the benchmark feed, which is the same data the
benchmark reports totals for."""

from __future__ import annotations

import os
import random
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from benchmarks.bench import (  # noqa: E402
    DEFAULT_CLASSES,
    Feed,
    build_devices,
    build_tariff,
    gen_queries,
)
from touledger import Ledger, ReferenceLedger  # noqa: E402


class BenchmarkParityTests(unittest.TestCase):
    def test_slice_of_benchmark_feed_matches_reference(self):
        tariff = build_tariff(6)
        devices = build_devices(DEFAULT_CLASSES)
        feed = Feed(5000, seed=2024)
        columns = list(feed.chunks(size=2500))

        native = Ledger(tariff, device_classes=devices, default_class=3)
        for chunk in columns:
            native.ingest_columns(*chunk)
        ids, devs, starts, ends, energies = (
            sum((list(c) for c in chunk), []) for chunk in zip(*columns))
        reference = ReferenceLedger(tariff, device_classes=devices,
                                    default_class=3)
        from touledger import SessionRecord
        reference.ingest([
            SessionRecord(id=ids[i], device=devs[i], start=starts[i],
                          end=ends[i], energy_kwh=energies[i] / 10_000.0)
            for i in range(len(ids))
        ])

        def norm(rows):
            return sorted((r.cls, r.seg, r.energy_eu, r.amount_au,
                           r.amount_cents, r.session_count) for r in rows)

        native_rows = norm(native.report().rows)
        ref_rows = sorted((r["cls"], r["seg"], r["energy_eu"], r["amount_au"],
                           r["amount_cents"], r["session_count"])
                          for r in reference.report()["rows"])
        self.assertEqual(native_rows, ref_rows)
        self.assertEqual(native.outstanding(), reference.outstanding())

    def test_benchmark_queries_agree(self):
        tariff = build_tariff(6)
        devices = build_devices(DEFAULT_CLASSES)
        feed = Feed(2000, seed=77)
        columns = list(feed.chunks(size=1000))
        native = Ledger(tariff, device_classes=devices, default_class=3)
        for chunk in columns:
            native.ingest_columns(*chunk)
        reference = ReferenceLedger(tariff, device_classes=devices,
                                    default_class=3)
        from touledger import SessionRecord
        ids, devs, starts, ends, energies = (
            sum((list(c) for c in chunk), []) for chunk in zip(*columns))
        reference.ingest([
            SessionRecord(id=ids[i], device=devs[i], start=starts[i],
                          end=ends[i], energy_kwh=energies[i] / 10_000.0)
            for i in range(len(ids))
        ])
        queries = gen_queries(40, seed=77)
        cols = native.cell_query(queries)
        for i, (cls, seg, d0, d1) in enumerate(queries):
            expected = reference.report(d0, d1, cls, seg)
            self.assertEqual(cols.energy_eu[i], expected["total_energy_eu"],
                             f"query {i}")
            self.assertEqual(cols.amount_cents[i],
                             expected["total_amount_cents"], f"query {i}")


if __name__ == "__main__":
    unittest.main()
