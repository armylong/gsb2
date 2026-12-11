"""End-to-end benchmark: 2M points in mixed batches, C++ vs plain Python.

Checks:
  * C++ and reference produce identical results on the benchmark data.
  * C++ end-to-end (all batches + finalize) is >= 10x faster than the
    pure-Python reference.
  * Extra resident memory of the C++ run stays within 224 MB.

Run:  .venv/bin/python bench/benchmark.py
"""

import gc
import os
import sys
import time

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, REPO)
sys.path.insert(0, os.path.join(REPO, "python"))

import numpy as np                          # noqa: E402
import psutil                               # noqa: E402

import factory_time_matcher as cpp          # noqa: E402
import time_matcher_ref as ref              # noqa: E402

N_LEFT = 1_000_000
N_RIGHT = 1_000_000
TOL = 0.05
N_BATCHES = 8
SPEEDUP_REQUIRED = 10.0
MEMORY_BUDGET_BYTES = 224 * 1024 * 1024


def make_data():
    rng = np.random.default_rng(20261211)
    # Base timeline: average spacing ~1.25 s, jittered.
    n_base = 800_000
    base = np.sort(rng.uniform(0.0, 1.0e6, n_base))
    # Cluster stress: groups of near-simultaneous events (the case that used
    # to diverge between runs).
    n_cluster_groups = 50_000
    anchors = base[rng.choice(n_base, n_cluster_groups, replace=False)]
    cluster = anchors.repeat(4) + rng.uniform(-0.04, 0.04, n_cluster_groups * 4)
    left = np.concatenate([base, cluster])
    assert left.size == N_LEFT

    # Right line: clock offset 30 ms + noise (within tol), 10% of events
    # dropped, 100k spurious records.
    n_main = 900_000
    right_main = left[:n_main] + 0.03 + rng.normal(0.0, 0.005, n_main)
    right_extra = rng.uniform(0.0, 1.0e6, N_RIGHT - n_main)
    right = np.concatenate([right_main, right_extra])

    # Shuffle both sides: input order must not matter.
    rng.shuffle(left)
    rng.shuffle(right)
    return left, right


def feed_and_match(matcher_factory, left, right, as_numpy):
    m = matcher_factory()
    ls = np.array_split(left, N_BATCHES)
    rs = np.array_split(right, N_BATCHES)
    for k in range(N_BATCHES):
        # The C++ API accepts numpy arrays directly; the plain-Python
        # reference is fed plain lists, its natural input form.
        m.add_left(ls[k] if as_numpy else ls[k].tolist())
        m.add_right(rs[k] if as_numpy else rs[k].tolist())
    return m.finalize()


def rss():
    return psutil.Process(os.getpid()).memory_info().rss


def main():
    print(f"data: {N_LEFT + N_RIGHT:,} points "
          f"({N_LEFT:,} left / {N_RIGHT:,} right), tol={TOL}, "
          f"{N_BATCHES} interleaved batches per side")
    left, right = make_data()

    # --- C++ run (memory-measured) ---
    gc.collect()
    rss_before = rss()
    t0 = time.perf_counter()
    cpp_res = feed_and_match(lambda: cpp.TimeMatcher(TOL), left, right,
                             as_numpy=True)
    cpp_time = time.perf_counter() - t0
    rss_after = rss()
    cpp_mem = rss_after - rss_before
    print(f"C++   : {cpp_time:7.3f} s   matched={int(cpp_res['match_count']):,}   "
          f"extra RSS={cpp_mem / 2**20:.1f} MiB")

    # --- Pure-Python reference run ---
    t0 = time.perf_counter()
    ref_res = feed_and_match(lambda: ref.TimeMatcherRef(TOL), left, right,
                             as_numpy=False)
    ref_time = time.perf_counter() - t0
    print(f"Python: {ref_time:7.3f} s   matched={ref_res['match_count']:,}")

    # --- Correctness: identical results on the full 2M-point dataset ---
    status_cpp = np.asarray(cpp_res["status"])
    status_ref = np.asarray(ref_res["status"], dtype=np.int8)
    right_cpp = np.asarray(cpp_res["right_index"])
    right_ref = np.asarray(ref_res["right_index"], dtype=np.int64)
    err_cpp = np.asarray(cpp_res["err"])
    err_ref = np.asarray(ref_res["err"], dtype=np.float64)
    ok = (
        np.array_equal(status_cpp, status_ref)
        and np.array_equal(right_cpp, right_ref)
        and np.array_equal(
            np.nan_to_num(err_cpp, nan=-1.0), np.nan_to_num(err_ref, nan=-1.0))
        and sorted(int(j) for j in cpp_res["unmatched_right"])
        == sorted(ref_res["unmatched_right"])
    )
    print(f"results identical to reference: {ok}")

    speedup = ref_time / cpp_time
    print(f"speedup: {speedup:.1f}x (required >= {SPEEDUP_REQUIRED:.0f}x)")
    print(f"memory : {cpp_mem / 2**20:.1f} MiB extra RSS "
          f"(budget {MEMORY_BUDGET_BYTES / 2**20:.0f} MiB)")

    failures = []
    if not ok:
        failures.append("C++ result differs from reference")
    if speedup < SPEEDUP_REQUIRED:
        failures.append(f"speedup {speedup:.1f}x < {SPEEDUP_REQUIRED:.0f}x")
    if cpp_mem > MEMORY_BUDGET_BYTES:
        failures.append(f"memory {cpp_mem / 2**20:.1f} MiB over budget")
    if failures:
        print("FAIL: " + "; ".join(failures))
        sys.exit(1)
    print("PASS")


if __name__ == "__main__":
    main()
