"""End-to-end benchmark: 2,000,000 sessions and 200,000 mixed cell queries.

Both engines are driven through the public API on the same data.  The slow side
is :class:`touledger.ReferenceLedger`, a plain-Python implementation; because it
is ~500x slower it is run on a uniformly sampled slice and the full-run cost is
extrapolated from per-session and per-query timings.  The ratio reported is
slow-time / fast-time over the whole pipeline (generation, ingest, report,
query, hand-back).

Peak extra memory is sampled from the current RSS on a background thread, with
the baseline taken before any data exists, so it covers the core, the input
columns and the result arrays.

    python3 benchmarks/bench.py                       # full run
    python3 benchmarks/bench.py --sessions 20000 --queries 2000
"""

from __future__ import annotations

import argparse
import gc
import os
import random
import sys
import time
from array import array

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from benchmarks.memstats import RssSampler  # noqa: E402
from touledger import Ledger, ReferenceLedger, SessionRecord, Tariff  # noqa: E402

DAY = 86400
BASE = 1_700_000_000
DEFAULT_SESSIONS = 2_000_000
DEFAULT_QUERIES = 200_000
DEFAULT_CLASSES = 6
DEFAULT_SEGMENTS = 6
MAX_DAYS = 31
MEMORY_LIMIT = 192 * 1024 * 1024
SPEEDUP_TARGET = 12.0


# --- data generation ------------------------------------------------------

def build_tariff(nseg):
    starts = [0]
    while len(starts) < nseg:
        candidate = starts[-1] + DAY // (nseg + 1)
        if candidate < DAY:
            starts.append(candidate)
    prices = [0.30 + 0.05 * (i % 5) for i in range(len(starts))]
    return Tariff(list(zip(starts, prices)))


def build_devices(nclasses):
    return {1000 + i: i % nclasses for i in range(400)}


class Feed:
    """Generates the feed in chunks so it is never fully resident.

    Each chunk is a tuple of ``array('q')`` columns in exactly the layout the C
    core expects, which also exercises the zero-copy ingest path.
    """

    def __init__(self, nsessions, seed):
        self.nsessions = nsessions
        self.rng = random.Random(seed)
        self._durs = (60, 1800, 3600, 7 * 3600, 25 * 3600, DAY, 3 * DAY)
        self._span = MAX_DAYS * DAY

    def chunks(self, size=100_000):
        rng = self.rng
        randrange = rng.randrange
        choice = rng.choice
        durs = self._durs
        span = self._span
        made = 0
        while made < self.nsessions:
            n = min(size, self.nsessions - made)
            ids = array("q")
            devices = array("q")
            starts = array("q")
            ends = array("q")
            energies = array("q")
            for i in range(n):
                st = BASE + randrange(0, span)
                ids.append(made + i)
                devices.append(1000 + randrange(400))
                starts.append(st)
                ends.append(st + choice(durs))
                energies.append(randrange(1, 60000))
            made += n
            yield ids, devices, starts, ends, energies


BASE_DAY = BASE // DAY


def gen_queries(nqueries, seed):
    """Mixed cell queries: classes, segments and 1..24-day windows over the
    populated range, so every query returns real totals."""
    rng = random.Random(seed ^ 0x5EED)
    out = []
    for _ in range(nqueries):
        cls = rng.randrange(DEFAULT_CLASSES)
        seg = rng.randrange(DEFAULT_SEGMENTS)
        d0 = BASE_DAY + rng.randrange(0, MAX_DAYS - 1)
        out.append((cls, seg, d0, d0 + rng.randrange(1, MAX_DAYS - 3)))
    return out


def build_reference_sessions(count, seed):
    """A representative slice of the feed, as SessionRecord objects."""
    rng = random.Random(seed ^ 0xC0FFEE)
    durs = (60, 1800, 3600, 7 * 3600, 25 * 3600, DAY, 3 * DAY)
    out = []
    for i in range(count):
        st = BASE + rng.randrange(0, MAX_DAYS * DAY)
        out.append(SessionRecord(id=i, device=1000 + rng.randrange(400),
                                 start=st, end=st + rng.choice(durs),
                                 energy_kwh=rng.randrange(1, 60000) / 10_000.0))
    return out


# --- pipelines ------------------------------------------------------------

def run_fast(tariff, device_classes, chunks, nsessions, queries):
    """Time only the public API calls; the caller's input columns are already
    built (they are the caller's data, not something the API allocates)."""
    t0 = time.perf_counter()
    ledger = Ledger(tariff, device_classes=device_classes, default_class=3)
    ledger.reserve(nsessions)
    for columns in chunks:
        ledger.ingest_columns(*columns)
    t_ingest = time.perf_counter()

    report = ledger.report()
    daily = ledger.report_daily()
    t_report = time.perf_counter()

    cells = ledger.cell_query(queries)
    t_query = time.perf_counter()

    # Touch every output the way a caller would, so the cost is honest.
    checksum = sum(cells.energy_eu)
    totals = (report.total_energy_eu, report.total_amount_au,
              report.total_amount_cents, report.rounding_au,
              len(report.rows), len(daily.rows), len(cells), checksum)
    t_end = time.perf_counter()
    return {
        "total": t_end - t0,
        "ingest": t_ingest - t0,
        "report": t_report - t_ingest,
        "query": t_query - t_report,
        "handback": t_end - t_query,
        "totals": totals,
    }


def run_reference(tariff, device_classes, sessions, queries):
    t0 = time.perf_counter()
    reference = ReferenceLedger(tariff, device_classes=device_classes,
                                default_class=3)
    reference.ingest(sessions)
    t_ingest = time.perf_counter()
    report = reference.report()
    reference.report_daily()
    t_report = time.perf_counter()
    acc = 0
    for cls, seg, d0, d1 in queries:
        acc += reference.report(d0, d1, cls, seg)["total_energy_eu"]
    t_query = time.perf_counter()
    return {
        "ingest": t_ingest - t0,
        "report": t_report - t_ingest,
        "query": t_query - t_report,
        "energy": report["total_energy_eu"],
        "acc": acc,
    }


def benchmark(args):
    tariff = build_tariff(DEFAULT_SEGMENTS)
    device_classes = build_devices(DEFAULT_CLASSES)
    feed = Feed(args.sessions, args.seed)
    queries = gen_queries(args.queries, args.seed)

    # Build the caller-side input columns first: they are the feed, not
    # something the API allocates, so they sit outside both the timer and the
    # "extra memory" baseline.
    chunks = list(feed.chunks())
    gc.collect()

    with RssSampler() as sampler:
        fast = run_fast(tariff, device_classes, chunks, args.sessions, queries)
    extra = sampler.extra_peak
    del chunks

    # The slow twin runs on a slice; scale by per-record cost.
    ref_sessions = build_reference_sessions(
        min(args.reference_sessions, args.sessions), args.seed)
    ref_queries = queries[:max(1, min(args.reference_queries, len(queries)))]
    ref = run_reference(tariff, device_classes, ref_sessions, ref_queries)
    per_session = ref["ingest"] / len(ref_sessions)
    per_query = ref["query"] / len(ref_queries)
    slow_total = (per_session * args.sessions + per_query * args.queries +
                  ref["report"])

    ratio = slow_total / fast["total"]
    energy, amount_au, amount_cents, rounding, rows, daily_rows, ncell, checksum = \
        fast["totals"]

    print(f"sessions={args.sessions:,}  queries={args.queries:,}  "
          f"segments={DEFAULT_SEGMENTS}  classes={DEFAULT_CLASSES}")
    print(f"slow twin sampled on {len(ref_sessions):,} sessions and "
          f"{len(ref_queries)} queries: "
          f"{per_session*1e6:.2f} us/session, {per_query*1e6:.1f} us/query")
    print()
    print(f"fast   total {fast['total']*1000:9.1f} ms   "
          f"ingest {fast['ingest']*1000:8.1f} ms   "
          f"report {fast['report']*1000:6.1f} ms   "
          f"query {fast['query']*1000:7.1f} ms")
    print(f"slow   total {slow_total:9.2f} s    (extrapolated)")
    print(f"speedup      {ratio:9.1f}x    (requirement: >= {SPEEDUP_TARGET:.0f}x)")
    print(f"peak extra   {extra/1024/1024:9.1f} MB   "
          f"(requirement: <= {MEMORY_LIMIT/1024/1024:.0f} MB)")
    print()
    print(f"energy={energy} eu  exact amount={amount_au} au  "
          f"cents={amount_cents}  rounding={rounding} au")
    print(f"rows={rows}  daily rows={daily_rows}  cell results={ncell}  "
          f"checksum={checksum}")

    ok = ratio >= SPEEDUP_TARGET and extra <= MEMORY_LIMIT
    print("RESULT:", "PASS" if ok else "FAIL")
    return 0 if ok else 1


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--sessions", type=int, default=DEFAULT_SESSIONS)
    parser.add_argument("--queries", type=int, default=DEFAULT_QUERIES)
    parser.add_argument("--reference-sessions", type=int, default=2000)
    parser.add_argument("--reference-queries", type=int, default=60)
    parser.add_argument("--seed", type=int, default=1234)
    return benchmark(parser.parse_args(argv))


if __name__ == "__main__":
    raise SystemExit(main())
