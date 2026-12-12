"""Benchmark: C++ batch core vs per-item pure-Python reference (same spec).

Defaults match the target workload: 5e6 marks per roll, 1e5 queries. Reports
end-to-end wall time (building the roll, sending the arrays in, running the
queries, getting the results back), the speed ratio, and the extra peak RSS
of the C++ phase. Exits non-zero if the ratio < 12 or the extra peak memory
exceeds 160 MiB.

    python bench/benchmark.py [--marks N] [--queries N] [--length L]
                              [--disabled K] [--max-range R] [--seed S]
"""

import argparse
import resource
import sys
import time

import numpy as np

from gapcheck import Roll
from gapcheck.reference import RefRoll, query_one

MIB = 1 << 20
# ru_maxrss is bytes on macOS, KiB on Linux
RSS_UNIT = 1 if sys.platform == "darwin" else 1024


def rss_bytes():
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * RSS_UNIT


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--marks", type=int, default=5_000_000)
    ap.add_argument("--queries", type=int, default=100_000)
    ap.add_argument("--length", type=int, default=200_000_000)
    ap.add_argument("--disabled", type=int, default=1_000_000)
    ap.add_argument("--max-range", type=int, default=10_000)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--no-check", action="store_true", help="skip C++ vs reference comparison")
    args = ap.parse_args()

    rng = np.random.default_rng(args.seed)
    L = args.length
    print(f"roll: L={L:,}  marks={args.marks:,}  disabled={args.disabled:,}  "
          f"queries={args.queries:,}  max_range={args.max_range:,}")

    # ---- caller-owned inputs (excluded from the extra-memory budget) ----
    marks = rng.integers(0, L, size=args.marks).astype(np.int32)
    a = rng.integers(0, L, size=args.disabled)
    b = np.minimum(a + rng.integers(1, 80, size=args.disabled), L - 1)
    dis = np.stack([a, b], axis=1).astype(np.int32)
    ref_point = int(rng.integers(0, L))
    direction = int(rng.choice([-1, 1]))
    q_ids = np.arange(args.queries, dtype=np.int32)
    q_starts = rng.integers(0, L, size=args.queries).astype(np.int32)
    q_ranges = rng.integers(0, args.max_range + 1, size=args.queries).astype(np.int32)
    q_minlens = rng.integers(0, 3 * (L // max(args.marks, 1)), size=args.queries).astype(np.int32)

    rss_before = rss_bytes()

    # ---- C++ batch path: build + send arrays + query + retrieve results ----
    t0 = time.perf_counter()
    roll = Roll(L, marks, dis, ref_point=ref_point, direction=direction)
    t1 = time.perf_counter()
    res = roll.query(q_ids, q_starts, q_ranges, q_minlens)
    t2 = time.perf_counter()
    n_rows = int(res["counts"].sum())
    rss_cpp_peak = rss_bytes()

    cpp_build = t1 - t0
    cpp_total = t2 - t0
    extra_mib = (rss_cpp_peak - rss_before) / MIB
    print(f"C++:   build {cpp_build:7.3f}s  build+query {cpp_total:7.3f}s  "
          f"gaps={roll.num_gaps:,}  rows={n_rows:,}")
    print(f"C++ extra peak RSS: {extra_mib:.1f} MiB (budget 160 MiB)")

    # ---- pure-Python per-item baseline, same spec, same queries ----
    t3 = time.perf_counter()
    ref = RefRoll(L, marks, dis, ref_point=ref_point, direction=direction)
    t4 = time.perf_counter()
    py_rows = 0
    mismatches = 0
    if args.no_check:
        for i in range(args.queries):
            py_rows += len(query_one(ref, int(q_starts[i]), int(q_ranges[i]), int(q_minlens[i])))
    else:
        # verify every query while timing the baseline
        counts = res["counts"]
        idx = 0
        for i in range(args.queries):
            want_rows = query_one(ref, int(q_starts[i]), int(q_ranges[i]), int(q_minlens[i]))
            py_rows += len(want_rows)
            c = int(counts[i])
            got = [
                (int(res["end1"][idx + j]), int(res["end2"][idx + j]), int(res["length"][idx + j]))
                for j in range(c)
            ]
            idx += c
            if got != want_rows:
                mismatches += 1
                if mismatches <= 3:
                    print(f"MISMATCH query {i}: cpp={got[:4]} ref={want_rows[:4]}")
    t5 = time.perf_counter()

    py_build = t4 - t3
    py_total = t5 - t3
    ratio = py_total / cpp_total
    print(f"PyRef: build {py_build:7.3f}s  build+query {py_total:7.3f}s  rows={py_rows:,}")
    print(f"speed ratio (end-to-end): {ratio:.1f}x  (required >= 12x)")

    ok = True
    if mismatches:
        print(f"FAILED: {mismatches} queries disagree with the reference")
        ok = False
    if ratio < 12:
        print("FAILED: speed ratio below 12x")
        ok = False
    if extra_mib > 160:
        print("FAILED: extra peak memory above 160 MiB")
        ok = False
    print("PASS" if ok else "FAIL")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
