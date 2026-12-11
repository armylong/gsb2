#!/usr/bin/env python3
"""Acceptance benchmark for toolscan (task requirements 4 and 5).

Mandated shape:
    20,000,000 integer height points, eight tools with widths in
    (1, 17, 33, 49, 65, 81, 97, 129) (max 129), ten repeated rounds.

Speed gate (requirement 4):
    Each timed side is the PUBLIC Python call on the identical mixed batch
    (8 tools x P shared move positions, tool-major):
      * native : ``toolscan.scan`` (ctypes -> one C++ call for all tools);
      * reference: ``toolscan.reference_scalar`` — the direct
        position-by-position / material-point-by-material-point Python loop.
    Timing includes argument normalization, pointer pass, output allocation
    and result read-back.  The literal reference is run on the FULL gate
    workload every round — no subsample extrapolation.  Gate: median/best
    paired total speed-up >= 15x.

Completeness (requirement 5 "核对结果完整一致"):
    Every gate round is compared field-by-field against the scalar oracle;
    round-to-round native results must be identical.  In addition the complete
    edge-to-edge sweep (all 8 tools, every placement reaching the map,
    including out-of-edge moves and irregular missing stations, ~160M rows)
    is streamed in chunks and reconciled against the independent NumPy
    vectorized checker.

Memory (requirement 5, <= 120 MiB extra):
    ``bench/memory_probe.py`` runs as a fresh subprocess and reports RSS /
    high-water deltas plus chunk alignment; the benchmark fails if its gate
    fails.

Exit code is non-zero on any gate / correctness / memory failure.
"""
from __future__ import annotations

import argparse
import json
import os
import platform
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import numpy as np  # noqa: E402

import toolscan as ts  # noqa: E402
from toolscan.synth import BENCH_WIDTHS, N_FULL  # noqa: E402

GATE_SPEEDUP = 15.0
LIMIT_MIB = 120.0
MI = 1024 * 1024
COMPARE_COLUMNS = ("status", "safety", "point_index", "point_grid",
                   "offset", "tie_count", "tie")


def _fmt(x: float) -> str:
    return f"{x:.3f}s"


def compare_results(a: ts.ScanResult, b: ts.ScanResult) -> tuple[bool, str]:
    if len(a) != len(b):
        return False, f"length {len(a)} != {len(b)}"
    for c in COMPARE_COLUMNS:
        x = np.asarray(getattr(a, c))
        y = np.asarray(getattr(b, c))
        if c == "tie":
            x, y = x.astype(bool), y.astype(bool)
        if not np.array_equal(x, y):
            diff = np.flatnonzero(x != y)
            i = int(diff[0])
            return False, (f"column {c} first mismatch at row {i}: "
                           f"native={x[i]} oracle={y[i]}")
    return True, ""


def run_full_sweep_verification(wl: ts.Workload, chunk_moves: int,
                                threads: int) -> dict:
    """Reconcile every edge-to-edge placement against the NumPy checker."""
    sweep = wl.full_sweep_moves()
    k = len(wl.tools)
    checked = 0
    chunks = 0
    t0 = time.perf_counter()
    for s in range(0, sweep.shape[0], chunk_moves):
        mc = sweep[s:s + chunk_moves]
        qt = np.repeat(np.arange(k, dtype=np.int32), mc.shape[0])
        qp = np.tile(mc, k)
        native = ts.scan_queries(wl.heights, wl.tools, qt, qp,
                                 valid=wl.valid, threads=threads)
        oracle = ts.reference_numpy(wl.heights, wl.tools, qt, qp,
                                    valid=wl.valid)
        ok, why = compare_results(native, oracle)
        if not ok:
            raise AssertionError(f"full sweep chunk {chunks} (move start "
                                 f"{s}) mismatch: {why}")
        checked += len(native)
        chunks += 1
        if chunks % 25 == 0:
            print(f"  full-sweep verify {checked:,} rows / chunk {chunks} ...",
                  flush=True)
    elapsed = time.perf_counter() - t0
    return {"rows_checked": checked, "chunks": chunks,
            "chunk_moves": chunk_moves, "seconds": round(elapsed, 2),
            "agreement": True}


def run_memory_subprocess(n: int, p: int, rounds: int,
                           json_path: Path) -> dict:
    cmd = [sys.executable, str(Path(__file__).resolve().parent / "memory_probe.py"),
           "--n", str(n), "--p", str(p), "--rounds", str(rounds),
           "--chunk", "50000", "--sweep-chunk", "50000",
           "--json", str(json_path)]
    print("[memory] launching fresh-process memory probe ...", flush=True)
    proc = subprocess.run(cmd, cwd=str(ROOT), capture_output=True, text=True)
    tail = "\n".join(proc.stdout.strip().splitlines()[-12:])
    print(tail)
    if proc.returncode != 0:
        print(proc.stderr[-2000:], file=sys.stderr)
        return {"verdict": "FAIL", "returncode": proc.returncode}
    return json.loads(json_path.read_text(encoding="utf-8"))


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--n", type=int, default=N_FULL)
    ap.add_argument("--p", type=int, default=100_000,
                    help="shared move positions per tool in the gate batch")
    ap.add_argument("--rounds", type=int, default=10)
    ap.add_argument("--blocks", type=int, default=1,
                    help="number of paired 10-round blocks (best/median gate)")
    ap.add_argument("--threads", type=int, default=0,
                    help="native threads (0 = hardware concurrency; 1 serial)")
    ap.add_argument("--quick", action="store_true",
                    help="smoke config: 2M map, 20k moves, 2 rounds")
    ap.add_argument("--json", type=str, default=str(ROOT / "build" /
                                                    "benchmark_result.json"))
    ap.add_argument("--no-full-verify", action="store_true")
    ap.add_argument("--no-memory", action="store_true")
    ap.add_argument("--full-chunk", type=int, default=100_000)
    args = ap.parse_args()

    if args.quick:
        args.n, args.p, args.rounds, args.blocks = 2_000_000, 20_000, 2, 1
        args.full_chunk = 50_000

    json_path = Path(args.json)
    json_path.parent.mkdir(parents=True, exist_ok=True)

    eng = ts.engine()
    print("=" * 84)
    print("toolscan acceptance benchmark — mixed-tool moving-point scan")
    print("=" * 84)
    print(f"component       : toolscan {ts.__version__} / native {eng.version()}")
    print(f"native library  : {eng.path}")
    print(f"host            : {platform.machine()} / {platform.platform()} / "
          f"Python {platform.python_version()} / NumPy {np.__version__}")
    print(f"config          : N={args.n:,} height points; "
          f"{len(BENCH_WIDTHS)} tools widths={BENCH_WIDTHS} "
          f"(sum {sum(BENCH_WIDTHS)}); P={args.p:,} moves/tool; "
          f"rounds={args.rounds}; blocks={args.blocks}; "
          f"threads={args.threads if args.threads != 0 else os.cpu_count()}")
    print("timing boundary : public Python call incl. normalization, ctypes "
          "pass, output alloc/read-back")
    print("reference       : reference_scalar — literal per-position/"
          "per-point Python loop on the full gate workload")
    print("-" * 84)

    t_gen = time.perf_counter()
    wl = ts.make_workload(n=args.n, p=args.p, rounds=args.rounds)
    gen_s = time.perf_counter() - t_gen
    print(f"workload        : generated in {gen_s:.2f}s; caller-owned "
          f"H {wl.heights.nbytes / MI:.0f} MiB + valid "
          f"{wl.valid.nbytes / MI:.0f} MiB; gate Q={wl.q:,} rows/round, "
          f"{wl.pair_evaluations_per_round / 1e6:.1f}M candidate pairs/round")
    print("-" * 84)

    # Untimed warm-up (first ctypes call / thread pools / page faults).
    _ = ts.scan(wl.heights, wl.tools, wl.moves, valid=wl.valid,
                threads=args.threads)

    blocks = []
    all_correct = True
    for b in range(1, args.blocks + 1):
        native_times, ref_times = [], []
        correctness = []
        first_sig = None
        for r in range(args.rounds):
            t0 = time.perf_counter()
            rn = ts.scan(wl.heights, wl.tools, wl.moves, valid=wl.valid,
                         threads=args.threads, eng=eng)
            nt = time.perf_counter() - t0
            if first_sig is None:
                first_sig = rn.signature()
            elif rn.signature() != first_sig:
                raise AssertionError(f"native round {r} not deterministic")

            t0 = time.perf_counter()
            rr = ts.reference_scalar(wl.heights, wl.tools, rn.tool_id,
                                     rn.move, valid=wl.valid)
            rt = time.perf_counter() - t0

            ok, why = compare_results(rn, rr)
            correctness.append(ok)
            all_correct &= ok
            native_times.append(nt)
            ref_times.append(rt)
            print(f"block {b} round {r + 1:2d}: native {_fmt(nt):>9} | "
                  f"py-scalar ref {_fmt(rt):>9} | ratio {rt / nt:7.2f}x | "
                  f"exact agreement={ok}" + ("" if ok else f"  {why}"))

        tn, tr = sum(native_times), sum(ref_times)
        blocks.append({
            "native_round_seconds": native_times,
            "reference_round_seconds": ref_times,
            "native_total_seconds": tn,
            "reference_total_seconds": tr,
            "speedup": tr / tn,
            "correctness": correctness,
        })
        print(f"block {b} totals: native {tn:.3f}s vs reference {tr:.3f}s "
              f"-> {tr / tn:.2f}x")
        print("-" * 84)

    speedups = [b["speedup"] for b in blocks]
    best = max(blocks, key=lambda x: x["speedup"])
    median_speedup = float(np.median(speedups))
    # Strict gate: every measured paired block must clear the threshold.
    gate_speedup = min(speedups)
    gate_ok = gate_speedup >= GATE_SPEEDUP and all_correct
    print(f"speedup summary : per-block {[round(s, 2) for s in speedups]}; "
          f"median {median_speedup:.2f}x; worst-block gate "
          f"{gate_speedup:.2f}x (>= {GATE_SPEEDUP:.0f}x) -> "
          f"{'PASS' if gate_speedup >= GATE_SPEEDUP else 'FAIL'}")
    print(f"correctness     : native == scalar oracle on all "
          f"{args.blocks * args.rounds} gate rounds -> "
          f"{'PASS' if all_correct else 'FAIL'}")

    verification = None
    if not args.no_full_verify:
        print("-" * 84)
        print("complete edge-to-edge sweep reconciliation vs NumPy checker ...")
        verification = run_full_sweep_verification(
            wl, args.full_chunk, args.threads)
        print(f"full sweep      : {verification['rows_checked']:,} rows across "
              f"{verification['chunks']} chunks, "
              f"{verification['seconds']}s, agreement=PASS")
    else:
        print("full sweep verification skipped (--no-full-verify)")

    memory = None
    memory_ok = True
    if not args.no_memory:
        print("-" * 84)
        mem_json = json_path.with_name("memory_probe.json")
        memory = run_memory_subprocess(args.n, args.p, args.rounds, mem_json)
        memory_ok = bool(memory.get("verdict") == "PASS")
        print(f"memory gate     : {memory.get('verdict')} "
              f"(RSS extra peak {memory.get('rss_extra_peak_mib')} MiB, "
              f"high-water growth {memory.get('highwater_growth_mib')} MiB, "
              f"limit {LIMIT_MIB:.0f} MiB, aligned="
              f"{memory.get('chunk_alignment_ok')})")
    else:
        print("memory probe skipped (--no-memory)")

    verdict = "ACCEPTANCE PASS" if (gate_ok and memory_ok and
                                    (verification is None or
                                     verification["agreement"])) \
        else "ACCEPTANCE FAIL"
    print("=" * 84)
    print(verdict)
    print("=" * 84)

    report = {
        "n": args.n, "p_per_tool": args.p, "rounds_per_block": args.rounds,
        "blocks": args.blocks, "widths": list(BENCH_WIDTHS),
        "width_sum": sum(BENCH_WIDTHS), "threads": args.threads or os.cpu_count(),
        "machine": platform.machine(), "platform": platform.platform(),
        "python": platform.python_version(), "numpy": np.__version__,
        "component_version": ts.__version__, "native_version": eng.version(),
        "native_library": eng.path,
        "workload_generation_seconds": round(gen_s, 2),
        "pair_evaluations_per_round": wl.pair_evaluations_per_round,
        "blocks_detail": blocks,
        "best_block_speedup": best["speedup"],
        "median_block_speedup": median_speedup,
        "worst_block_speedup": gate_speedup,
        "gate_speedup_required": GATE_SPEEDUP,
        "gate_pass": gate_speedup >= GATE_SPEEDUP,
        "correctness_pass": all_correct,
        "full_sweep_verification": verification,
        "memory": memory,
        "memory_limit_mib": LIMIT_MIB,
        "verdict": verdict,
    }
    json_path.write_text(json.dumps(report, indent=2, ensure_ascii=False),
                         encoding="utf-8")
    print(f"wrote JSON report: {json_path}")
    return 0 if verdict == "ACCEPTANCE PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
