#!/usr/bin/env python3
"""Full-scale resident-memory and shard-alignment probe.

Runs the mandated 50,000,000-reading workload through the native component:
  * one monolithic call (the production path per calibration round),
  * position-sharded calls at several chunk sizes with exact merged results,
and asserts every shard configuration reproduces the monolithic tie order while
the engine's own tracked extra heap stays under 160 MiB.

Memory accounting is deliberately split:
  * caller-owned input arrays (raw + valid, ~240 MiB) are NOT component memory;
  * ``engine_tracked_peak`` counts bytes allocated inside the C++ engine's
    result/tie buffers through its tracking allocator;
  * ``rss_extra_after_inputs`` is the process current-RSS growth after the
    input arrays exist, covering native scratch, thread stacks, ctypes views
    and Python result objects.

Run directly in a fresh process for the cleanest RSS number:
    python3 bench/memory_probe.py [--n 50000000] [--chunk 1000000]
"""
from __future__ import annotations

import argparse
import os
import resource
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from scalefast import (  # noqa: E402
    analyze_batch,
    analyze_position_sharded,
    engine,
    generate_workload,
)

LIMIT_BYTES = 160 * 1024 * 1024
MI = 1024 * 1024


def current_rss_mib() -> float:
    """Current resident set size in MiB (macOS via ps, Linux via /proc)."""
    try:
        if sys.platform == "darwin":
            out = subprocess.run(["ps", "-o", "rss=", "-p", str(os.getpid())],
                                 capture_output=True, text=True, check=True)
            return int(out.stdout.strip()) / 1024.0  # ps rss is KiB
        with open("/proc/self/status", "r", encoding="utf-8") as fh:
            for line in fh:
                if line.startswith("VmRSS:"):
                    return int(line.split()[1]) / 1024.0
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (
        MI if sys.platform == "darwin" else 1024.0)


def run_checks(n: int = 50_000_000, chunk_sizes=(250_000, 1_000_000, 5_000_000),
               seed: int = 71134, verbose: bool = True, workload=None) -> dict:
    def log(msg: str) -> None:
        if verbose:
            print(msg, flush=True)

    rss_base = current_rss_mib()
    eng = engine()
    log(f"[memory-probe] interpreter+native lib baseline RSS {rss_base:.1f} MiB")

    if workload is None:
        log(f"[memory-probe] generating workload n={n:,} ...")
        t0 = time.perf_counter()
        workload = generate_workload(n=n, seed=seed)
        log(f"[memory-probe] generated in {time.perf_counter() - t0:.2f}s "
            f"(raw {workload.raw.nbytes / MI:.0f} MiB + "
            f"valid {workload.valid.nbytes / MI:.0f} MiB, "
            f"{len(workload.rounds[0])} segments x {len(workload.spans)} spans)")
    wl = workload
    n = wl.n
    input_mib = (wl.raw.nbytes + wl.valid.nbytes) / MI
    rss_after_inputs = current_rss_mib()
    log(f"[memory-probe] after caller-owned inputs: RSS {rss_after_inputs:.1f} MiB "
        f"(input arrays {input_mib:.0f} MiB)")

    eng.tracked_reset()
    t0 = time.perf_counter()
    mono = analyze_batch(wl.raw, wl.valid, wl.rounds[0], wl.spans,
                         threads=0, eng=eng)
    mono_time = time.perf_counter() - t0
    mono_peak = eng.tracked_peak_bytes()
    mono_sig = mono.tie_order_signature()
    rss_after_mono = current_rss_mib()
    log(f"[memory-probe] monolithic: {mono_time:.3f}s, engine tracked peak "
        f"{mono_peak / MI:.2f} MiB, RSS now {rss_after_mono:.1f} MiB")

    results = {
        "n": n, "input_bytes_mib": input_mib,
        "rss_baseline_mib": rss_base,
        "rss_after_inputs_mib": rss_after_inputs,
        "monolithic_seconds": mono_time,
        "monolithic_tracked_peak_mib": mono_peak / MI,
        "chunk_runs": [], "aligned": True,
        "engine_memory_ok": mono_peak < LIMIT_BYTES,
        "rss_extra_after_inputs_mib": max(0.0, rss_after_mono - rss_after_inputs),
    }

    max_rss_extra = results["rss_extra_after_inputs_mib"]
    for chunk in chunk_sizes:
        eng.tracked_reset()
        t0 = time.perf_counter()
        sharded = analyze_position_sharded(
            wl.raw, wl.valid, wl.rounds[0], wl.spans,
            chunk_size=chunk, threads=0, eng=eng)
        elapsed = time.perf_counter() - t0
        peak = eng.tracked_peak_bytes()
        aligned = sharded.tie_order_signature() == mono_sig
        rss_now = current_rss_mib()
        extra = max(0.0, rss_now - rss_after_inputs)
        max_rss_extra = max(max_rss_extra, extra)
        results["chunk_runs"].append({
            "chunk_size": chunk, "seconds": elapsed,
            "tracked_peak_mib": peak / MI, "aligned": aligned,
            "rss_extra_mib": extra,
        })
        results["aligned"] &= aligned
        results["engine_memory_ok"] &= peak < LIMIT_BYTES
        log(f"[memory-probe] chunk={chunk:>9,}: {elapsed:.3f}s, "
            f"tracked peak {peak / MI:6.2f} MiB, RSS-extra {extra:6.1f} MiB, "
            f"aligned={aligned}")

    results["rss_extra_peak_mib"] = max_rss_extra
    rss_max = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    results["process_peak_rss_mib"] = (rss_max / MI if sys.platform == "darwin"
                                       else rss_max / 1024.0)
    # The 160 MiB cap applies to the component's extra resident footprint;
    # both the precise engine allocator counter and the RSS-delta proxy must
    # stay under it.
    results["rss_memory_ok"] = max_rss_extra < LIMIT_BYTES / MI
    log(f"[memory-probe] process peak RSS {results['process_peak_rss_mib']:.0f} MiB "
        f"(host+interpreter+caller inputs)")
    log(f"[memory-probe] extra after inputs peak {max_rss_extra:.1f} MiB "
        f"(cap 160 MiB); engine tracked peak max "
        f"{max([c['tracked_peak_mib'] for c in results['chunk_runs']] + [mono_peak / MI]):.2f} MiB")
    log(f"[memory-probe] budget: engine {'PASS' if results['engine_memory_ok'] else 'FAIL'}; "
        f"RSS-extra {'PASS' if results['rss_memory_ok'] else 'FAIL'}; "
        f"shard alignment {'PASS' if results['aligned'] else 'FAIL'}")
    return results


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=50_000_000)
    ap.add_argument("--chunk", type=int, default=1_000_000)
    args = ap.parse_args()
    res = run_checks(n=args.n, chunk_sizes=(args.chunk,))
    if not res["aligned"] or not res["engine_memory_ok"] or not res["rss_memory_ok"]:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
