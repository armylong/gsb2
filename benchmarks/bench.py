#!/usr/bin/env python3
"""Benchmark: native fast path against the pure Python reference.

Measures wall-clock time of the whole Python-facing workflow exactly as a
caller would use it::

    build index  +  prepare query columns  +  align  +  read results back

The reported speedup is ``reference_total / native_total`` for the same
dataset and same queries; result columns are compared before a timing is
trusted (a fast but wrong answer must never score).  Peak additional memory
is the process resident-set increase sampled by :mod:`memstats`, which covers
the native index as well as Python-side arrays.

Usage::

    python benchmarks/bench.py                     # 1M records / 500k queries
    python benchmarks/bench.py --records 200000 --queries 100000
    python benchmarks/bench.py --json              # machine readable summary
    python benchmarks/bench.py --mode linear
"""

from __future__ import annotations

import argparse
import json
import platform
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(HERE))

from alignfast import AlignIndex, Mode, native_available  # noqa: E402
from alignfast.reference import ReferenceIndex  # noqa: E402
from memstats import PeakSampler  # noqa: E402
from tests.datasets import build_large_dataset, build_queries  # noqa: E402

DEFAULT_RECORDS = 1_000_000
DEFAULT_QUERIES = 500_000
SPEED_TARGET = 10.0
MEMORY_TARGET_MB = 160.0


def _check_equal(a, b, label):
    if len(a) != len(b):
        raise AssertionError(f"{label}: length {len(a)} != {len(b)}")
    if a.values.tobytes() != b.values.tobytes():
        raise AssertionError(f"{label}: values differ")
    for column in ("positions", "right_positions", "kinds", "reasons",
                   "missing"):
        if getattr(a, column).tobytes() != getattr(b, column).tobytes():
            raise AssertionError(f"{label}: {column} differ")


def measure_reference(dataset, q_times, q_series, mode):
    sampler = PeakSampler()
    started = time.perf_counter()
    with sampler:
        index = ReferenceIndex(dataset.timestamps, dataset.values,
                               dataset.series, dataset.gaps, dataset.max_gap)
        result = index.query(q_times, q_series, mode)
        sampler.touch = len(index._series) + len(result)  # noqa: SLF001
    elapsed = time.perf_counter() - started
    return elapsed, sampler.extra, result


def measure_native(dataset, q_times, q_series, mode):
    sampler = PeakSampler()
    started = time.perf_counter()
    # The index must outlive the sampled section (a dropped index would free
    # its memory during the measurement), hence the local name + explicit use.
    with sampler:
        index = AlignIndex(dataset.timestamps, dataset.values, dataset.series,
                           dataset.gaps, dataset.max_gap)
        result = index.query(q_times, q_series, mode)
        sampler.touch = index.n_distinct + len(result)
    elapsed = time.perf_counter() - started
    return elapsed, sampler.extra, result


def run(records, queries, series_count, seed, modes=(Mode.LINEAR, Mode.HOLD),
        verbose=True):
    if not native_available():
        raise SystemExit("native fast path is not built; run `python build.py "
                         "--install` first")
    if verbose:
        print(f"records={records} queries={queries} series={series_count} "
              f"python={platform.python_version()} cpu={platform.machine()}")
    dataset = build_large_dataset(records, series_count, seed)
    q_times, q_series = build_queries(dataset, queries, seed=seed + 1)
    if verbose:
        print(f"actual records={len(dataset)} queries={len(q_times)} "
              f"gaps={len(dataset.gaps)} max_gap={dataset.max_gap}")
    summary = {"records": len(dataset), "queries": len(q_times), "modes": {}}
    for mode in modes:
        ref_time, ref_peak, ref_result = measure_reference(
            dataset, q_times, q_series, mode)
        fast_time, fast_peak, fast_result = measure_native(
            dataset, q_times, q_series, mode)
        _check_equal(ref_result, fast_result, f"{mode.value} speedup run")
        speedup = ref_time / fast_time if fast_time else float("inf")
        memory_mb = max(ref_peak, fast_peak) / (1024 * 1024)
        entry = {
            "mode": mode.value,
            "reference_seconds": round(ref_time, 4),
            "native_seconds": round(fast_time, 4),
            "speedup": round(speedup, 2),
            "peak_extra_mb": round(memory_mb, 1),
        }
        summary["modes"][mode.value] = entry
        if verbose:
            print(f"[{mode.value}] reference={ref_time:.3f}s "
                  f"native={fast_time:.4f}s speedup={speedup:.1f}x "
                  f"peak_extra={memory_mb:.1f}MB")
        if verbose and speedup < SPEED_TARGET:
            print(f"  ! speedup below target {SPEED_TARGET:.0f}x")
        if verbose and memory_mb > MEMORY_TARGET_MB:
            print(f"  ! peak memory above target {MEMORY_TARGET_MB:.0f}MB")

    # The reuse path: a warm index answering a second batch, which is what a
    # repeated caller sees.
    warm_rows = []
    for mode in modes:
        index = AlignIndex(dataset.timestamps, dataset.values, dataset.series,
                           dataset.gaps, dataset.max_gap)
        started = time.perf_counter()
        index.query(q_times, q_series, mode)
        split = time.perf_counter()
        index.query(q_times, q_series, mode)
        ended = time.perf_counter()
        warm_rows.append((mode.value, split - started, ended - split))
    summary["warm"] = {
        mode: {"cold_seconds": round(cold, 4), "warm_seconds": round(warm, 4)}
        for mode, cold, warm in warm_rows
    }
    if verbose:
        for mode, cold, warm in warm_rows:
            print(f"[{mode}] warm path: cold={cold:.3f}s repeat={warm:.4f}s")
    return summary


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--records", type=int, default=DEFAULT_RECORDS)
    parser.add_argument("--queries", type=int, default=DEFAULT_QUERIES)
    parser.add_argument("--series", type=int, default=8)
    parser.add_argument("--seed", type=int, default=7)
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--mode", choices=("hold", "linear", "both"),
                        default="both")
    args = parser.parse_args(argv)
    modes = {"hold": (Mode.HOLD,), "linear": (Mode.LINEAR,),
             "both": (Mode.LINEAR, Mode.HOLD)}[args.mode]
    summary = run(args.records, args.queries, args.series, args.seed,
                  modes, verbose=not args.json)
    print(json.dumps(summary, indent=2))
    worst = min(entry["speedup"] for entry in summary["modes"].values())
    peak = max(entry["peak_extra_mb"] for entry in summary["modes"].values())
    ok = worst >= SPEED_TARGET and peak <= MEMORY_TARGET_MB
    print(f"RESULT: {'PASS' if ok else 'FAIL'} "
          f"(min speedup={worst:.1f}x, peak extra={peak:.1f}MB)")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
