#!/usr/bin/env python3
"""Compare the C++ component against the *literal* pure-Python per-window
checker (``reference_batch_scalar``: nested Python loops with arbitrary
precision integer arithmetic).

The full 50 M x 30 x 3 scalar run is the "hours-long" old workflow and is not
executed by the default benchmark (the vectorized NumPy reference is the
strong, runnable gate in bench/benchmark.py). This script runs the same
30-span / 3-round structure at a reduced but representative size so the
order-of-magnitude gap to a straightforward Python re-check is measurable
and reproducible.

Usage: python3 bench/literal_compare.py [--n 100000] [--rounds 3]
"""
from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from scalefast import analyze_batch, generate_workload, reference_batch_scalar  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=100_000)
    ap.add_argument("--rounds", type=int, default=3)
    args = ap.parse_args()

    wl = generate_workload(n=args.n)
    print(f"literal scalar-Python vs C++ — N={args.n:,}, "
          f"spans={len(wl.spans)}, rounds={args.rounds}")

    nat_times, lit_times = [], []
    for r in range(args.rounds):
        t0 = time.perf_counter()
        nat = analyze_batch(wl.raw, wl.valid, wl.rounds[r], wl.spans, threads=0)
        nt = time.perf_counter() - t0
        nat_times.append(nt)

        t0 = time.perf_counter()
        lit = reference_batch_scalar(wl.raw, wl.valid, wl.rounds[r], wl.spans)
        lt = time.perf_counter() - t0
        lit_times.append(lt)

        match = nat.tie_order_signature() == lit.tie_order_signature()
        print(f"round {r}: C++ {nt:8.4f}s | literal Python {lt:8.2f}s | "
              f"{lt / nt:8.1f}x | exact agreement={match}")
        if not match:
            print("MISMATCH — see tests/test_equivalence.py", file=sys.stderr)
            return 1

    tn, tl = sum(nat_times), sum(lit_times)
    print("-" * 70)
    print(f"TOTAL: C++ {tn:.3f}s vs literal Python {tl:.2f}s -> "
          f"{tl / tn:.1f}x faster at N={args.n:,}")
    print("Note: the literal checker is O(N*K) Python-level iterations; the "
          "full 50 M run scales the same candidate count by 500x and is the "
          "hours-long legacy path described in the prompt.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
