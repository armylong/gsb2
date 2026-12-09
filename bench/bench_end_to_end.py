"""End-to-end benchmark: native core vs pure-Python reference.

Generates a 100k-vertex / 1M-edge graph, runs the complete analysis (multi
source shortest paths, SCCs, critical path) with both engines, verifies that
results are identical, and reports wall time, speed-up and peak memory.

    python3 bench/bench_end_to_end.py                  # default 100k / 1M
    python3 bench/bench_end_to_end.py --n 100000 --m 1000000
    python3 bench/bench_end_to_end.py --quick          # small sanity size
"""

from __future__ import annotations

import argparse
import gc
import os
import sys
import time
import tracemalloc

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

import graphcore
from graphcore.reference import ReferenceGraph
from bench import generators


def data_of(edges):
    return ([e[0] for e in edges], [e[1] for e in edges], [e[2] for e in edges])


def analyse_reference(n, edges, sources):
    ref = ReferenceGraph(n, edges)
    dists = ref.shortest_paths(sources)
    comps = ref.strongly_connected_components()
    cp = ref.critical_path() if ref.is_dag() else None
    return dists, comps, cp


def analyse_native(n, u, v, w, sources):
    g = graphcore._native.build(n, u, v, w)
    dists = g.shortest_paths(sources)
    comps = g.sccs()
    cp = g.critical_path() if g.is_dag() else None
    return dists, comps, cp


def timed(fn):
    """Returns (result, elapsed_seconds, peak_mb) while running fn."""
    gc.collect()
    tracemalloc.start()
    t0 = time.perf_counter()
    result = fn()
    elapsed = time.perf_counter() - t0
    _, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    return result, elapsed, peak / 1e6


def verify(nat, ref, label):
    assert len(nat[0]) == len(ref[0]), f"{label}: distance length"
    for i, (a, b) in enumerate(zip(nat[0], ref[0])):
        if a != b:
            raise AssertionError(f"{label}: dist[{i}] {b!r} != {a!r}")
    assert nat[1] == ref[1], f"{label}: components differ"
    assert nat[2] == ref[2], f"{label}: critical path differs"
    print(f"  {label}: results identical")


def compare(label, n, edges, sources):
    u, v, w = data_of(edges)
    ref, ref_s, ref_peak = timed(lambda: analyse_reference(n, edges, sources))
    nat, nat_s, nat_peak = timed(lambda: analyse_native(n, u, v, w, sources))
    verify(nat, ref, label)
    print(f"  reference: {ref_s:.2f}s, peak {ref_peak:.1f} MB")
    print(f"  native:    {nat_s:.3f}s, peak {nat_peak:.1f} MB")
    print(f"  speed-up:  {ref_s / nat_s:.1f}x, memory {ref_peak / nat_peak:.1f}x lower")


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=100_000)
    ap.add_argument("--m", type=int, default=1_000_000)
    ap.add_argument("--layers", type=int, default=500)
    ap.add_argument("--sources", type=int, default=8)
    ap.add_argument("--quick", action="store_true")
    args = ap.parse_args(argv)

    if args.quick:
        n, m = 5_000, 20_000
    else:
        n, m = args.n, args.m
    sources = [0, n // 4, n // 2, 3 * n // 4, n - 2, n - 1, 7, 13][: args.sources]
    sources = [s for s in sources if s < n]

    print(f"generating DAG: n={n} target_m={m}")
    t0 = time.perf_counter()
    n, edges = generators.layered_dag(n=n, m=m, layers=args.layers)
    print(f"  {len(edges)} edges in {time.perf_counter() - t0:.2f}s")

    print("acyclic graph:")
    compare("dag", n, edges, sources)

    print("cyclic graph:")
    n2, edges2 = generators.layered_graph_with_cycles(n=n, m=m, layers=args.layers)
    compare("cyclic", n2, edges2, sources)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
