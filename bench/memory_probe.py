#!/usr/bin/env python3
"""Full-scale extra-memory and chunk-alignment probe for toolscan.

Runs the mandated workload shape (20,000,000-point map, eight tools with
widths <= 129, ten repeated rounds) through the PUBLIC Python entry, then
streams the complete edge-to-edge sweep in small move chunks and checks chunk
results against the monolithic batch.

Memory accounting (the 120 MiB cap in requirement 5 applies to memory added
beyond the caller-owned height map / mask):

* caller-owned inputs (int32 H ~ 80 MiB + uint8 valid ~ 20 MiB) are built
  first; RSS is sampled after generation + GC as the baseline;
* the probe itself is frugal: it never materialises the full ~160M-row sweep
  or keeps more than the monolithic reference result plus one chunk result;
* ``rss_extra_peak_mib`` is the peak current-RSS growth after the input
  checkpoint (includes result/query buffers the wrapper allocates);
* ``highwater_growth_mib`` is the growth of ``ru_maxrss`` after that
  checkpoint (macOS reports ru_maxrss in bytes, Linux in KiB);
* ``max_coresident_result_mib`` estimates the result+query buffers live at
  the worst moment, so ``after_deduct_outputs_mib`` is the engine/scratch
  footprint after deducting required result buffers.  The C++ core allocates
  nothing on the hot path (outputs are caller buffers).

Run directly in a fresh process::

    python3 bench/memory_probe.py [--n 20000000] [--p 100000] [--rounds 10]
"""
from __future__ import annotations

import argparse
import gc
import json
import os
import resource
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import numpy as np  # noqa: E402

import toolscan as ts  # noqa: E402
from toolscan.synth import N_FULL, WIDTH_MAX  # noqa: E402

LIMIT_MIB = 120.0
MI = 1024 * 1024

# Bytes per query row held in a ScanResult: seven output columns plus the two
# echoed query columns.
ROW_BYTES = 8 + 8 + 8 + 4 + 4 + 1 + 1 + 4 + 8


def current_rss_mib() -> float:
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


def ru_maxrss_mib() -> float:
    raw = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return raw / MI if sys.platform == "darwin" else raw / 1024.0


def _columns(res: ts.ScanResult):
    return (res.status, res.safety, res.point_index, res.point_grid,
            res.offset, res.tie_count, res.tie.astype(np.uint8))


def _rows_equal_slice(mono: ts.ScanResult, sl: slice, chunk: ts.ScanResult
                      ) -> bool:
    m = _columns(mono)
    c = _columns(chunk)
    if len(chunk) != (sl.stop - sl.start):
        return False
    return all(np.array_equal(a[sl], b) for a, b in zip(m, c))


def run_checks(n: int = N_FULL, p: int = 100_000, rounds: int = 10,
               chunk_sizes=(50_000,), sweep_chunk_moves: int = 50_000,
               verbose: bool = True, workload: ts.Workload | None = None
               ) -> dict:
    def log(msg: str) -> None:
        if verbose:
            print(msg, flush=True)

    eng = ts.engine()
    rss_base = current_rss_mib()
    log(f"[memory] interpreter+numpy+native RSS baseline: {rss_base:.1f} MiB "
        f"(native {eng.version()})")

    if workload is None:
        t0 = time.perf_counter()
        wl = ts.make_workload(n=n, p=p, rounds=rounds)
        log(f"[memory] workload generated in {time.perf_counter() - t0:.1f}s: "
            f"H {wl.heights.nbytes / MI:.0f} MiB + valid "
            f"{wl.valid.nbytes / MI:.0f} MiB, K={len(wl.tools)} tools, "
            f"P={wl.moves.shape[0]} moves/tool, rounds={rounds}")
    else:
        wl = workload
        n, p, rounds = wl.n, wl.moves.shape[0], wl.rounds
    gc.collect()
    rss_inputs = current_rss_mib()
    hw_inputs = ru_maxrss_mib()
    input_mib = (wl.heights.nbytes + wl.valid.nbytes) / MI
    log(f"[memory] after caller-owned inputs: RSS {rss_inputs:.1f} MiB "
        f"(inputs {input_mib:.1f} MiB; ru_maxrss {hw_inputs:.1f} MiB)")

    rss_peak_extra = 0.0
    max_coresident_bytes = 0

    def sample() -> float:
        nonlocal rss_peak_extra
        extra = current_rss_mib() - rss_inputs
        rss_peak_extra = max(rss_peak_extra, extra)
        return extra

    # --- Ten repeated public calls; keep only the round-0 reference --------
    mono = None
    gate_times = []
    q_gate = len(wl.moves) * len(wl.tools)
    for r in range(rounds):
        t0 = time.perf_counter()
        res = ts.scan(wl.heights, wl.tools, wl.moves, valid=wl.valid,
                      threads=0, eng=eng)
        gate_times.append(time.perf_counter() - t0)
        if r == 0:
            mono = res
            max_coresident_bytes = max(
                max_coresident_bytes, 2 * q_gate * ROW_BYTES)  # mono + res
        else:
            # Determinism: every repeated round must equal the first.
            for col in ("status", "safety", "point_index", "point_grid",
                        "offset", "tie_count", "tie"):
                if not np.array_equal(getattr(mono, col), getattr(res, col)):
                    raise AssertionError(f"round {r} column {col} differs")
            del res
        sample()
        log(f"[memory] gate round {r + 1:2d}/{rounds}: "
            f"{gate_times[-1]:.3f}s Q={q_gate:,}, RSS extra "
            f"{sample():6.1f} MiB")
    assert mono is not None
    max_coresident_bytes = max(max_coresident_bytes, q_gate * ROW_BYTES)
    mono_bytes = q_gate * ROW_BYTES

    # --- Chunk alignment against the monolithic gate result ----------------
    qt, qp = mono.tool_id, mono.move
    chunk_reports = []
    aligned = True
    for cs in chunk_sizes:
        cs_aligned = True
        for s in range(0, len(qp), cs):
            sl = slice(s, min(s + cs, len(qp)))
            ch = ts.scan_queries(wl.heights, wl.tools, qt[sl], qp[sl],
                                 valid=wl.valid, threads=1, eng=eng)
            max_coresident_bytes = max(
                max_coresident_bytes,
                mono_bytes + len(ch) * ROW_BYTES)
            if not _rows_equal_slice(mono, sl, ch):
                cs_aligned = False
                aligned = False
                break
            del ch
            sample()
        chunk_reports.append({"chunk_query_rows": cs, "aligned": cs_aligned,
                              "rss_extra_peak_mib": round(rss_peak_extra, 2)})
        log(f"[memory] query chunk={cs:>9,}: aligned={cs_aligned}, "
            f"RSS extra peak {rss_peak_extra:.1f} MiB")

    # --- Complete edge-to-edge sweep, streamed in move chunks --------------
    # Logical move range is p in [-(WIDTH_MAX-1), n) (half-open arange),
    # length n + WIDTH_MAX - 1.  Build each chunk directly (no giant array).
    sweep_len = n + WIDTH_MAX - 1
    k_tools = len(wl.tools)
    total_rows = 0
    n_chunks = 0
    t0 = time.perf_counter()
    for j0 in range(0, sweep_len, sweep_chunk_moves):
        j1 = min(j0 + sweep_chunk_moves, sweep_len)
        p0 = -(WIDTH_MAX - 1) + j0
        p1 = -(WIDTH_MAX - 1) + j1
        mc = np.arange(p0, p1, dtype=np.int64)
        qt_c = np.repeat(np.arange(k_tools, dtype=np.int32), mc.shape[0])
        qp_c = np.tile(mc, k_tools)
        ch = ts.scan_queries(wl.heights, wl.tools, qt_c, qp_c,
                             valid=wl.valid, threads=0, eng=eng)
        total_rows += len(ch)
        n_chunks += 1
        max_coresident_bytes = max(
            max_coresident_bytes, mono_bytes + len(ch) * ROW_BYTES)
        del ch, qt_c, qp_c, mc
        if n_chunks % 50 == 0:
            gc.collect()
        sample()
    sweep_s = time.perf_counter() - t0
    gc.collect()
    rss_extra_peak = max(rss_peak_extra, current_rss_mib() - rss_inputs)
    hw_peak = ru_maxrss_mib()
    highwater_growth = max(0.0, hw_peak - hw_inputs)
    max_coresident_mib = max_coresident_bytes / MI
    after_deduct_mib = max(0.0, rss_extra_peak - max_coresident_mib)

    rss_ok = rss_extra_peak < LIMIT_MIB
    hw_ok = highwater_growth < LIMIT_MIB
    report = {
        "n": n, "p_per_tool": p, "rounds": rounds,
        "tools": len(wl.tools), "widths": list(wl.widths),
        "input_bytes_mib": round(input_mib, 2),
        "rss_baseline_mib": round(rss_base, 2),
        "rss_after_inputs_mib": round(rss_inputs, 2),
        "rss_extra_peak_mib": round(rss_extra_peak, 2),
        "ru_maxrss_after_inputs_mib": round(hw_inputs, 2),
        "ru_maxrss_peak_mib": round(hw_peak, 2),
        "highwater_growth_mib": round(highwater_growth, 2),
        "max_coresident_result_mib": round(max_coresident_mib, 2),
        "after_deduct_outputs_mib": round(after_deduct_mib, 2),
        "limit_mib": LIMIT_MIB,
        "rss_memory_ok": rss_ok,
        "highwater_memory_ok": hw_ok,
        "chunk_alignment_ok": aligned,
        "chunk_reports": chunk_reports,
        "full_sweep_rows": total_rows,
        "full_sweep_chunks": n_chunks,
        "full_sweep_seconds": round(sweep_s, 3),
        "gate_round_seconds": [round(x, 4) for x in gate_times],
        "verdict": "PASS" if (rss_ok and hw_ok and aligned) else "FAIL",
    }
    log(f"[memory] verdict={report['verdict']} "
        f"(RSS extra {rss_extra_peak:.1f}/{LIMIT_MIB:.0f} MiB; "
        f"high-water growth {highwater_growth:.1f}/{LIMIT_MIB:.0f} MiB; "
        f"co-resident results {max_coresident_mib:.1f} MiB; "
        f"after deduct {after_deduct_mib:.1f} MiB; aligned={aligned})")
    return report


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--n", type=int, default=N_FULL)
    ap.add_argument("--p", type=int, default=100_000)
    ap.add_argument("--rounds", type=int, default=10)
    ap.add_argument("--chunk", type=int, default=50_000,
                    help="query-row chunk size for the alignment check")
    ap.add_argument("--sweep-chunk", type=int, default=50_000,
                    help="move positions per full-sweep chunk")
    ap.add_argument("--json", type=str, default=None)
    args = ap.parse_args()
    rep = run_checks(n=args.n, p=args.p, rounds=args.rounds,
                     chunk_sizes=(args.chunk,),
                     sweep_chunk_moves=args.sweep_chunk)
    if args.json:
        Path(args.json).write_text(json.dumps(rep, indent=2, ensure_ascii=False),
                                   encoding="utf-8")
        print(f"wrote {args.json}")
    return 0 if rep["verdict"] == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
