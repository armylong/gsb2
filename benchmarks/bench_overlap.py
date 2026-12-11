"""Benchmark: many overlapping local windows over a large board.

Runs the vectorised implementation and a naive Python-per-window reference,
reports the speed-up, and measures the extra memory used by the call.  The
sizes can be overridden from the command line so the benchmark also runs
quickly on a laptop.

    python benchmarks/bench_overlap.py                 # full 60M / 5M run
    python benchmarks/bench_overlap.py --small         # quick sanity run
"""

from __future__ import annotations

import argparse

import resource
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from windowstats import window_stats  # noqa: E402


def build_board(rows: int, cols: int, density: float, seed: int = 12345):
    rng = np.random.default_rng(seed)
    board = rng.integers(-32768, 32768, size=(rows, cols), dtype=np.int16)
    missing = rng.random((rows, cols)) < density
    mask = np.zeros((rows, cols), dtype=bool)
    mask[missing] = True
    return board, mask


def build_queries(rows: int, cols: int, count: int, seed: int = 54321):
    """Most windows overlap their predecessor heavily: a random walk."""
    rng = np.random.default_rng(seed)
    r = rng.integers(0, rows, size=count)
    c = rng.integers(0, cols, size=count)
    # Make 90% of the queries drift from their predecessor by a few cells.
    for i in range(1, count):
        if rng.random() < 0.9:
            r[i] = min(max(r[i - 1] + int(rng.integers(-2, 3)), 0), rows - 1)
            c[i] = min(max(c[i - 1] + int(rng.integers(-2, 3)), 0), cols - 1)
    points = np.stack([r, c], axis=1).astype(np.int64)
    # A handful of distinct window sizes, cycled, small enough that the naive
    # reference is not absurdly slow.
    halves = rng.choice(np.array([2, 3, 4, 5, 6]), size=count).astype(np.int64)
    half_sizes = np.stack([halves, halves], axis=1).astype(np.int64)
    return points, half_sizes


def reference(board, mask, points, half_sizes, quantiles):
    """Straightforward per-window gather + sort, the thing to beat."""
    out = np.empty((len(points), len(quantiles)), dtype=np.float64)
    rows, cols = board.shape
    for i in range(len(points)):
        pr = int(points[i, 0])
        pc = int(points[i, 1])
        hr = int(half_sizes[i, 0])
        hc = int(half_sizes[i, 1])
        r0 = max(0, pr - hr)
        r1 = min(rows, pr + hr + 1)
        c0 = max(0, pc - hc)
        c1 = min(cols, pc + hc + 1)
        block = board[r0:r1, c0:c1]
        bad = mask[r0:r1, c0:c1]
        if block.size == 0 or bad.size == 0:
            out[i, :] = np.nan
            continue
        vals = block[~bad]
        if vals.size == 0:
            out[i, :] = np.nan
        else:
            out[i, :] = np.quantile(vals, quantiles)
    return out


def peak_rss_mb() -> float:
    usage = resource.getrusage(resource.RUSAGE_SELF)
    # ru_maxrss is bytes on macOS, kilobytes on Linux.
    if sys.platform == "darwin":
        return usage.ru_maxrss / (1024 * 1024)
    return usage.ru_maxrss / 1024.0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--rows", type=int, default=6000)
    ap.add_argument("--cols", type=int, default=10000)
    ap.add_argument("--queries", type=int, default=5_000_000)
    ap.add_argument("--ref-queries", type=int, default=200_000,
                    help="how many windows the naive reference processes")
    ap.add_argument("--density", type=float, default=0.02)
    ap.add_argument("--small", action="store_true")
    args = ap.parse_args()

    if args.small:
        args.rows, args.cols, args.queries, args.ref_queries = 400, 500, 4000, 2000

    quantiles = np.array([0.05, 0.25, 0.5, 0.75, 0.95])

    t0 = time.perf_counter()
    board, mask = build_board(args.rows, args.cols, args.density)
    points, half_sizes = build_queries(args.rows, args.cols, args.queries)
    t_prep = time.perf_counter() - t0
    print(f"board {board.shape} ({board.size:,} cells), {args.queries:,} queries, "
          f"prep {t_prep:.2f}s")

    rss_before = peak_rss_mb()

    t0 = time.perf_counter()
    got = window_stats(board, mask=mask, points=points, half_sizes=half_sizes,
                       quantiles=quantiles)
    t_impl = time.perf_counter() - t0
    rss_after = peak_rss_mb()
    print(f"windowstats: {t_impl:.3f}s  "
          f"(peak RSS {rss_after:.0f} MB, delta {rss_after - rss_before:.0f} MB)")

    n_ref = min(args.ref_queries, args.queries)
    t0 = time.perf_counter()
    ref_q = reference(board, mask, points[:n_ref], half_sizes[:n_ref], quantiles)
    t_ref_partial = time.perf_counter() - t0
    per_query = t_ref_partial / max(n_ref, 1)
    t_ref_full = per_query * args.queries
    print(f"reference: {t_ref_partial:.3f}s for {n_ref:,} windows "
          f"-> {t_ref_full:.1f}s extrapolated for {args.queries:,}")

    # Correctness on the measured slice.
    ok = np.allclose(got.quantiles[:n_ref], ref_q, equal_nan=True)
    print(f"results agree on the first {n_ref:,} windows: {ok}")

    speedup = t_ref_full / t_impl
    print(f"speed-up vs per-window Python: {speedup:.1f}x "
          f"(target > 12x) {'PASS' if speedup > 12 else 'FAIL'}")
    return 0 if ok and speedup > 12 else 1


if __name__ == "__main__":
    raise SystemExit(main())
