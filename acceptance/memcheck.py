"""Measure peak RSS for the full acceptance workload in a fresh process.

Run standalone so the number is not polluted by other tests' allocations.
"""

from __future__ import annotations

import json
import os
import resource
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "python"))
sys.path.insert(0, os.path.join(ROOT, "tools"))

from chainopt import Solver  # noqa: E402
import workload  # noqa: E402


def peak_rss_mb() -> float:
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (1024.0 * 1024.0)


def run() -> dict:
    baseline = peak_rss_mb()
    t0 = time.perf_counter()
    w = workload.make_workload(ops=300000, queries=2000, seed=71149)
    solver = Solver(w.blob, threads=os.cpu_count() or 4)
    solver.query_batch(w.starts[:8], w.deadlines[:8])
    results, stats = solver.query_batch(w.starts, w.deadlines, stats=True)
    elapsed = time.perf_counter() - t0
    peak = peak_rss_mb()
    return {
        "queries": len(results),
        "ok_answers": sum(1 for r in results if r.ok),
        "no_path_answers": sum(1 for r in results if r.status == 3),
        "peak_rss_mb": round(peak, 1),
        "baseline_rss_mb": round(baseline, 1),
        "incremental_mb": round(peak - baseline, 1),
        "dp_table_bytes": stats.table_bytes,
        "limit_mb": 192.0,
        "elapsed_seconds": round(elapsed, 1),
        "pass": peak - baseline <= 192.0,
    }


if __name__ == "__main__":
    print(json.dumps(run()))
