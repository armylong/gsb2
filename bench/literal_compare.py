#!/usr/bin/env python3
"""Direct literal-Python reference vs the native entry at reduced scales.

This is a development/evidence tool: it runs BOTH implementations to
completion on the SAME workload (never extrapolates a ratio) and prints
candidate-pair throughput.  The acceptance gate (>=15x on the mandated
20M x 8 x 10 workload) lives in ``bench/benchmark.py`` and times the literal
scalar reference on the full gate batch.

Examples:
    python3 bench/literal_compare.py --n 200000 --p 20000 --rounds 3
    python3 bench/literal_compare.py --quick
"""
from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import toolscan as ts  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--n", type=int, default=200_000)
    ap.add_argument("--p", type=int, default=20_000)
    ap.add_argument("--rounds", type=int, default=3)
    ap.add_argument("--threads", type=int, default=0)
    ap.add_argument("--quick", action="store_true")
    args = ap.parse_args()
    if args.quick:
        args.n, args.p, args.rounds = 20_000, 2_000, 1

    wl = ts.make_workload(n=args.n, p=args.p, rounds=args.rounds)
    pairs = wl.pair_evaluations_per_round
    print(f"N={args.n:,} P={args.p:,} K={len(wl.tools)} widths={wl.widths} "
          f"pairs/round={pairs/1e6:.2f}M rounds={args.rounds}")

    native_t, ref_t = [], []
    for r in range(args.rounds):
        t0 = time.perf_counter()
        rn = ts.scan(wl.heights, wl.tools, wl.moves, valid=wl.valid,
                     threads=args.threads)
        nt = time.perf_counter() - t0
        t0 = time.perf_counter()
        rr = ts.reference_scalar(wl.heights, wl.tools, rn.tool_id, rn.move,
                                 valid=wl.valid)
        rt = time.perf_counter() - t0
        ok = all(np.array_equal(getattr(rn, c), getattr(rr, c))
                 for c in ("status", "safety", "point_index", "point_grid",
                           "offset", "tie_count", "tie"))
        native_t.append(nt)
        ref_t.append(rt)
        print(f"round {r+1}: native {nt*1000:8.1f} ms "
              f"({pairs/nt/1e6:7.1f} Mpair/s) | scalar-python {rt:7.3f} s "
              f"({pairs/rt/1e6:6.2f} Mpair/s) | ratio {rt/nt:8.1f}x | "
              f"exact={ok}")
        if not ok:
            print("MISMATCH", file=sys.stderr)
            return 1

    tn, tr = sum(native_t), sum(ref_t)
    print(f"TOTAL  : native {tn:.3f}s vs literal reference {tr:.3f}s -> "
          f"{tr/tn:.1f}x (complete runs, no extrapolation)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
