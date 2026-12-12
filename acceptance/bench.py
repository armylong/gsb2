"""Acceptance benchmark for chainopt.

Improvement ratio
-----------------
Requirement 4 asks for "12x faster than the per-query Python reference,
including I/O".  The reference here is the straightforward Python
implementation in ``tests/ref.py``: it re-runs the whole DP for every query,
with no grouping, caching or native code (the "逐条重新比较" baseline).

To keep the comparison honest at the acceptance scale, the reference is
measured on a *subset* of the same queries: 300,000 operations x 2,000
queries in pure Python would take many hours, so the reference is timed on N
representative queries and the per-query cost is scaled to the full batch.
Both sides process the identical blob and the identical query list; only the
elapsed time differs.

The README records the wall-clock numbers, the scaling method, the memory
ceiling and the correctness checks.
"""

from __future__ import annotations

import argparse
import json
import os
import resource
import struct
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "python"))
sys.path.insert(0, os.path.join(ROOT, "tools"))
sys.path.insert(0, os.path.join(ROOT, "tests"))

import ref  # noqa: E402
from chainopt import Solver  # noqa: E402
import workload  # noqa: E402


def parse_blob_for_ref(blob: bytes):
    """Minimal blob parser returning the reference's compact representation."""
    off = 24
    (nm,) = struct.unpack_from("<I", blob, off)
    off += 4
    machines = []
    for _ in range(nm):
        period = struct.unpack_from("<q", blob, off)[0]
        nw = struct.unpack_from("<I", blob, off + 8)[0]
        off += 12
        windows = []
        for _ in range(nw):
            a, b = struct.unpack_from("<qq", blob, off)
            off += 16
            windows.append((a, b))
        machines.append((period, windows))
    (nops,) = struct.unpack_from("<I", blob, off)
    off += 4
    ops = []
    for _ in range(nops):
        (no,) = struct.unpack_from("<I", blob, off)
        off += 4
        row = []
        for _ in range(no):
            m, d, c = struct.unpack_from("<IIq", blob, off)
            off += 16
            row.append((m, d, c))
        ops.append(row)
    (flag,) = struct.unpack_from("<I", blob, off)
    off += 4
    (nt,) = struct.unpack_from("<I", blob, off)
    off += 4
    transitions = []
    for _ in range(nt):
        a, b, g = struct.unpack_from("<IIq", blob, off)
        off += 16
        transitions.append((a, b, g))
    return machines, ops, transitions, bool(flag)


def peak_rss_mb() -> float:
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (1024.0 * 1024.0)


def clean_process_memory() -> dict:
    """Peak RSS of the 300k workload in a fresh interpreter (see memcheck.py).

    The benchmark process also runs the pure-Python reference, whose problem
    graph dominates RSS; measuring memory there would report the harness, not
    the library.
    """
    import subprocess

    script = os.path.join(HERE, "memcheck.py")
    env = dict(os.environ)
    env["PYTHONPATH"] = os.pathsep.join(
        [os.path.join(ROOT, "python"), os.path.join(ROOT, "tools")]
        + [p for p in env.get("PYTHONPATH", "").split(os.pathsep) if p])
    out = subprocess.run([sys.executable, "-I", script], env=env,
                         capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


def run(native_samples: int, headroom: float) -> dict:
    t_start = time.perf_counter()
    w = workload.make_workload(ops=300000, queries=2000, seed=71149)
    t_generated = time.perf_counter()

    solver = Solver(w.blob, threads=os.cpu_count() or 4)
    t_built = time.perf_counter()

    # Warm the engine so the comparison measures steady-state query work.
    solver.query_batch(w.starts[:8], w.deadlines[:8])

    t0 = time.perf_counter()
    results, stats = solver.query_batch(w.starts, w.deadlines, stats=True)
    t1 = time.perf_counter()
    # End-to-end native time: generate the input, build the engine, warm up
    # and answer every query.  This is the denominator requirement 4 asks for
    # ("including input and output").  The reference run below is measured
    # after this point and is not part of it.
    native_end_to_end = t1 - t_start
    native_seconds = t1 - t0

    # Reference timing on a representative subset (spread across the batch).
    n = len(w.starts)
    sample = [round(i * (n - 1) / max(1, native_samples - 1))
              for i in range(native_samples)]
    sample = sorted(set(sample))
    mach, ops, trans, flag = parse_blob_for_ref(w.blob)
    ref_start = time.perf_counter()
    ref_results = []
    for i in sample:
        ref_results.append(ref.solve(mach, ops, trans, flag,
                                     w.starts[i], w.deadlines[i]))
    ref_elapsed = time.perf_counter() - ref_start
    per_query_ref = ref_elapsed / len(sample)
    projected_ref = per_query_ref * n

    # Correctness: every sampled reference result must agree with the engine.
    mismatches = []
    for slot, i in enumerate(sample):
        want = ref_results[slot]
        got = results[i]
        ok = (got.status_name == want["status"]
              and (want["status"] != "ok"
                   or (got.cost == want["cost"] and got.finish == want["finish"])))
        if not ok:
            mismatches.append({
                "query": i,
                "engine": got.as_dict(),
                "reference": want,
            })

    # Batch vs. single-query equivalence on a spread of the batch.
    single_mismatches = 0
    for i in sample:
        one = solver.query(w.starts[i], w.deadlines[i])
        if one != results[i]:
            single_mismatches += 1

    # Thread-count independence on a spread of the batch.
    thread_mismatches = 0
    if (os.cpu_count() or 1) > 1:
        alt = Solver(w.blob, threads=1)
        alt_results = alt.query_batch([w.starts[i] for i in sample],
                                      [w.deadlines[i] for i in sample])
        for slot, i in enumerate(sample):
            if alt_results[slot] != results[i]:
                thread_mismatches += 1

    mem = clean_process_memory()
    elapsed_total = time.perf_counter() - t_start
    ratio = (projected_ref / native_end_to_end
             if native_end_to_end > 0 else 0.0)

    return {
        "schema": 1,
        "seed": w.seed,
        "ops": w.ops,
        "machines": w.machines,
        "queries": len(w.starts),
        "workload_digest": w.digest(),
        "blob_bytes": len(w.blob),
        "load_seconds": round(t_generated - t_start, 3),
        "build_seconds": round(t_built - t_generated, 3),
        "native_batch_seconds": round(native_seconds, 3),
        "native_total_incl_io_seconds": round(native_end_to_end, 3),
        "ref_sample_queries": len(sample),
        "ref_seconds_per_query": round(per_query_ref, 6),
        "ref_projected_seconds": round(projected_ref, 1),
        "ratio_projected": round(ratio, 2),
        "ratio_denominator": "native_total_incl_io_seconds",
        "ratio_required": 12.0,
        "ratio_pass": ratio >= 12.0 and not mismatches,
        "stats": {
            "groups": stats.groups,
            "layers": stats.layers,
            "labels_kept": stats.labels_kept,
            "max_frontier": stats.max_frontier,
            "table_bytes": stats.table_bytes,
        },
        "answers": {
            "ok": sum(1 for r in results if r.ok),
            "empty": sum(1 for r in results if r.empty),
            "no_path": sum(1 for r in results if r.status == 3),
            "no_feasible": sum(1 for r in results if r.status == 2),
        },
        "memory": {
            "measurement": "fresh interpreter, build + 2000 queries",
            "peak_rss_mb": mem["peak_rss_mb"],
            "baseline_rss_mb": mem["baseline_rss_mb"],
            "incremental_mb": mem["incremental_mb"],
            "blob_mb": round(len(w.blob) / (1024.0 * 1024.0), 1),
            "dp_table_bytes": stats.table_bytes,
            "limit_mb": 192.0,
            "pass": mem["incremental_mb"] <= 192.0,
        },
        "correctness": {
            "reference_mismatches": len(mismatches),
            "batch_vs_single_mismatches": single_mismatches,
            "thread_count_mismatches": thread_mismatches,
            "sample_details": mismatches[:3],
            "pass": not mismatches and single_mismatches == 0
                    and thread_mismatches == 0,
        },
        "harness_total_seconds": round(elapsed_total, 1),
    }


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--native-samples", type=int, default=12,
                    help="queries timed with the Python reference")
    ap.add_argument("--headroom", type=float, default=0.0,
                    help="unused; kept for CLI compatibility")
    ap.add_argument("--out", default=os.path.join(HERE, "results",
                                                  "bench-result.json"))
    args = ap.parse_args(argv)
    result = run(args.native_samples, args.headroom)
    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, "w") as fh:
        json.dump(result, fh, indent=2)
        fh.write("\n")
    print(json.dumps(result, indent=2))
    return 0 if result["ratio_pass"] and result["correctness"]["pass"] else 1


if __name__ == "__main__":
    sys.exit(main())
