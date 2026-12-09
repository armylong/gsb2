#!/usr/bin/env python3
"""端到端性能与内存基准 + 30x 加速门控。

用法:
  python3 scripts/benchmark.py compare [--n 1000000] [--trials 5] [--min-speedup 30]
  python3 scripts/benchmark.py memory  [--n 1000000]

设计:
* 每个实现(naive 纯 Python 原型 / reference 精简 oracle / fast C++ 行式 /
  col C++ 列式零拷贝)在**独立子进程**中运行, 避免相互污染 RSS 与计时;
* 数据由 sensor_window.data 以固定种子生成, 各进程逻辑数据完全一致;
* 计时边界 = 一次性调用 `Engine(**cfg).run(events)`(含配置归一化、
  事件送入、统计/告警计算、结果对象取回), 数据生成在计时之外;
* 加速门的正式纯 Python 对照是 ``NaivePrototypeEngine`` —— 题述线上原型的
  忠实重建(逐事件 bisect 维护有序分位结构, 口径与结果完全相同);
  同时透明报告精简 oracle ``ReferenceWindowEngine`` 的比值;
* 内存同时给出子进程峰值 RSS(ru_maxrss) 与全量保留场景下的引擎状态字节数。
结果写入 reports/benchmark.json。
"""

from __future__ import annotations

import argparse
import ctypes
import json
import os
import resource
import subprocess
import sys
import time
from statistics import median

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

REPORTS = os.path.join(ROOT, "reports")
SEED = 20261210
LABELS = {
    "naive": "pure-Python prototype (bisect quantile)",
    "reference": "pure-Python canonical oracle (lazy quantile)",
    "fast": "C++ core, row tuples",
    "col": "C++ core, columnar zero-copy",
}


# ---------------------------------------------------------------------------
# 内存工具
# ---------------------------------------------------------------------------

def peak_rss_bytes() -> int:
    rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    if sys.platform == "darwin":
        return int(rss)          # macOS 上 ru_maxrss 单位为字节
    return int(rss) * 1024       # Linux 上为 KB


def current_rss_bytes() -> int:
    if sys.platform == "darwin":
        try:
            class TaskBasicInfo(ctypes.Structure):
                _fields_ = [
                    ("virtual_size", ctypes.c_ulonglong),
                    ("resident_size", ctypes.c_ulonglong),
                    ("user_time", ctypes.c_ulonglong),
                    ("system_time", ctypes.c_ulonglong),
                    ("policy", ctypes.c_int),
                    ("faults", ctypes.c_int),
                ]
            libc = ctypes.CDLL("/usr/lib/libSystem.B.dylib")
            info = TaskBasicInfo()
            count = ctypes.c_uint(6)
            ret = libc.task_info(
                libc.mach_task_self(), 4,  # TASK_BASIC_INFO
                ctypes.byref(info), ctypes.byref(count))
            if ret == 0:
                return int(info.resident_size)
        except Exception:
            pass
    try:
        with open("/proc/self/status", "r", encoding="utf-8") as fh:
            for line in fh:
                if line.startswith("VmRSS:"):
                    return int(line.split()[1]) * 1024
    except Exception:
        pass
    return peak_rss_bytes()


def py_engine_state_bytes(engine) -> int:
    """统计纯 Python 引擎窗口容器与每条 (ts,v) 元组的实际字节。"""
    total = 0
    for g in engine._groups.values():
        total += sys.getsizeof(g.win)
        for item in g.win:
            total += sys.getsizeof(item)          # 每个 (ts, v) 二元组
        if hasattr(g, "ordered"):
            total += sys.getsizeof(g.ordered)     # 有序值指针数组
    return total


def fingerprint(result) -> dict:
    means = sorted(g.mean for g in result.groups if g.mean is not None)
    q99 = sorted(g.quantiles[-1] for g in result.groups if g.quantiles and g.quantiles[-1] is not None)
    return {
        "groups": len(result.groups),
        "alerts": len(result.alerts),
        "mean_sum": round(sum(means), 6),
        "q99_sum": round(sum(q99), 6),
    }


# ---------------------------------------------------------------------------
# worker(子进程内执行单个实现)
# ---------------------------------------------------------------------------

def run_worker_impl(impl: str, n: int, trials: int) -> dict:
    from sensor_window.data import (
        build_dataset, build_columnar, default_limits,
        DEFAULT_WINDOW_SEC, DEFAULT_QUANTILES, DEFAULT_CONSECUTIVE,
    )
    from sensor_window.baseline import NaivePrototypeEngine
    from sensor_window.reference import ReferenceWindowEngine
    from sensor_window.fast import FastWindowEngine, run_columnar

    cfg = dict(window_sec=DEFAULT_WINDOW_SEC, quantiles=DEFAULT_QUANTILES,
               consecutive=DEFAULT_CONSECUTIVE, limits=default_limits())

    gen_t0 = time.perf_counter()
    if impl == "col":
        ts, gids, vals, table, limits = build_columnar(n, SEED)
        gen_s = time.perf_counter() - gen_t0
        call = lambda: run_columnar(ts, gids, vals, table, **cfg)  # noqa: E731
        state_bytes = None
    else:
        events = build_dataset(n, SEED)
        gen_s = time.perf_counter() - gen_t0
        if impl == "naive":
            cls = NaivePrototypeEngine
        elif impl == "reference":
            cls = ReferenceWindowEngine
        elif impl == "fast":
            cls = FastWindowEngine
        else:
            raise ValueError(impl)
        call = lambda: cls(**cfg).run(events)  # noqa: E731
        state_bytes = None

    # 预热一次(不计入)
    warm = call()
    fp = fingerprint(warm)

    times = []
    result = warm
    for _ in range(trials):
        t0 = time.perf_counter()
        result = call()
        times.append((time.perf_counter() - t0) * 1000.0)

    state_bytes = None
    if impl == "fast":
        # 最后一次调用内部引擎已随 run 销毁; 单独建一个引擎量状态。
        e = FastWindowEngine(**cfg)
        e.process(events)
        state_bytes = int(e._core.state_bytes())
        del e
    elif impl in ("naive", "reference"):
        e = cls(**cfg)
        e.process(events)
        state_bytes = py_engine_state_bytes(e)
        del e
    elif impl == "col":
        # 列式状态字节: 重新跑一次并通过内部引擎取
        e = FastWindowEngine(**cfg)
        e._core.process_columns(ts, gids, vals, table)
        state_bytes = int(e._core.state_bytes())
        del e

    return {
        "impl": impl,
        "label": LABELS[impl],
        "n": n,
        "gen_sec": round(gen_s, 3),
        "trials": trials,
        "times_ms": [round(t, 3) for t in times],
        "median_ms": round(median(times), 3),
        "min_ms": round(min(times), 3),
        "peak_rss_mb": round(peak_rss_bytes() / 1048576.0, 1),
        "current_rss_mb": round(current_rss_bytes() / 1048576.0, 1),
        "engine_state_mb": round((state_bytes or 0) / 1048576.0, 2),
        "fingerprint": fp,
    }


def worker_main(argv) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--impl", required=True, choices=list(LABELS))
    ap.add_argument("--n", type=int, default=1_000_000)
    ap.add_argument("--trials", type=int, default=5)
    ap.add_argument("--out", required=True)
    args = ap.parse_args(argv)
    info = run_worker_impl(args.impl, args.n, args.trials)
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(info, fh, ensure_ascii=False, indent=2)
    print(json.dumps(info, ensure_ascii=False))
    return 0


# ---------------------------------------------------------------------------
# compare(父进程: 顺序拉起子进程, 汇总门控)
# ---------------------------------------------------------------------------

def _spawn_worker(impl: str, n: int, trials: int, out_path: str) -> dict:
    cmd = [sys.executable, os.path.join(ROOT, "scripts", "benchmark.py"),
           "worker", "--impl", impl, "--n", str(n), "--trials", str(trials),
           "--out", out_path]
    proc = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True)
    if proc.returncode != 0:
        sys.stderr.write(proc.stdout + "\n" + proc.stderr + "\n")
        raise RuntimeError(f"worker {impl} failed with exit {proc.returncode}")
    with open(out_path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def compare_main(args) -> int:
    os.makedirs(REPORTS, exist_ok=True)
    impls = ["naive", "reference", "fast", "col"]
    trials = {"naive": max(1, min(args.trials, 3)),
              "reference": args.trials, "fast": args.trials, "col": args.trials}
    results = []
    for impl in impls:
        out = os.path.join(REPORTS, f"bench_worker_{impl}.json")
        print(f"\n>>> 基准子进程: {impl} ({LABELS[impl]}) n={args.n}")
        info = _spawn_worker(impl, args.n, trials[impl], out)
        results.append(info)
        print(f"    median={info['median_ms']:.1f} ms  min={info['min_ms']:.1f} ms  "
              f"peakRSS={info['peak_rss_mb']:.0f} MB  state={info['engine_state_mb']:.1f} MB  "
              f"alerts={info['fingerprint']['alerts']}")

    by = {r["impl"]: r for r in results}
    base_ms = by["naive"]["median_ms"]
    ref_ms = by["reference"]["median_ms"]
    fast_ms = by["fast"]["median_ms"]
    col_ms = by["col"]["median_ms"]

    print("\n" + "=" * 96)
    print(f"百万事件端到端基准 (n={args.n}, 固定种子 {SEED}, 计时含结果取回, 单位 ms)")
    print("=" * 96)
    header = f"{'实现':<42}{'median':>10}{'min':>10}{'vs原型':>10}{'峰值RSS':>10}{'窗口状态':>10}"
    print(header)
    print("-" * 96)
    for r in results:
        ratio = base_ms / r["median_ms"]
        print(f"{r['label']:<42}{r['median_ms']:>10.1f}{r['min_ms']:>10.1f}"
              f"{ratio:>9.1f}x{r['peak_rss_mb']:>9.0f}MB{r['engine_state_mb']:>9.1f}MB")
    print("-" * 96)
    print(f"参考 oracle (精简口径实现) 相对原型: {base_ms/ref_ms:.1f}x "
          f"(它用末端排序取分位, 仅作差分 oracle, 不是性能基线)")
    speedup_row = base_ms / fast_ms
    speedup_col = base_ms / col_ms
    print(f"\n正式门控: C++ 行式 vs 纯Python线上原型 = {speedup_row:.1f}x "
          f"(目标 >= {args.min_speedup}x)")
    print(f"          C++ 列式 vs 纯Python线上原型 = {speedup_col:.1f}x")
    mem_row_ratio = by["naive"]["peak_rss_mb"] / by["fast"]["peak_rss_mb"]
    mem_col_ratio = by["naive"]["peak_rss_mb"] / by["col"]["peak_rss_mb"]
    state_ratio = by["naive"]["engine_state_mb"] / max(by["fast"]["engine_state_mb"], 1e-9)
    print(f"内存: 峰值RSS 原型/行式C++ = {mem_row_ratio:.2f}x; 原型/列式C++ = {mem_col_ratio:.2f}x; "
          f"窗口状态字节 原型/行式C++ = {state_ratio:.1f}x")

    # 结果一致性指纹
    fps = {r["impl"]: r["fingerprint"] for r in results}
    fp_ok = len({json.dumps(v, sort_keys=True) for v in fps.values()}) == 1
    print(f"各实现结果指纹一致 (分组/告警数/统计和): {'YES' if fp_ok else 'NO'} -> {fps}")

    gate_pass = speedup_row >= args.min_speedup and fp_ok
    print("\n" + ("=" * 96))
    if gate_pass:
        print(f"BENCHMARK GATE PASS: 行式加速 {speedup_row:.1f}x >= {args.min_speedup}x, 结果指纹一致")
    else:
        print(f"BENCHMARK GATE FAIL: row speedup={speedup_row:.1f}x, fp_ok={fp_ok}")
    print("=" * 96)

    summary = {
        "n": args.n, "seed": SEED, "min_speedup_required": args.min_speedup,
        "gate_pass": gate_pass,
        "speedup_row_vs_naive": round(speedup_row, 2),
        "speedup_col_vs_naive": round(speedup_col, 2),
        "speedup_fast_vs_reference_oracle": round(ref_ms / fast_ms, 2),
        "memory_peak_rss_ratio_naive_over_fast_row": round(mem_row_ratio, 3),
        "memory_peak_rss_ratio_naive_over_col": round(mem_col_ratio, 3),
        "window_state_ratio_naive_over_fast": round(state_ratio, 2),
        "fingerprint_consistent": fp_ok,
        "workers": results,
    }
    with open(os.path.join(REPORTS, "benchmark.json"), "w", encoding="utf-8") as fh:
        json.dump(summary, fh, ensure_ascii=False, indent=2)
    print(f"[benchmark] 结果已写入 reports/benchmark.json")
    return 0 if gate_pass else 1


def memory_main(args) -> int:
    """全量保留(window 极大)下的内存探针: 每个实现独立子进程。"""
    os.makedirs(REPORTS, exist_ok=True)
    out_all = os.path.join(REPORTS, "bench_memory.json")
    probes = []
    for impl in ("naive", "reference", "fast", "col"):
        out = os.path.join(REPORTS, f"bench_mem_{impl}.json")
        cmd = [sys.executable, os.path.join(ROOT, "scripts", "benchmark.py"),
               "worker-mem", "--impl", impl, "--n", str(args.n), "--out", out]
        proc = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True)
        if proc.returncode != 0:
            sys.stderr.write(proc.stdout + "\n" + proc.stderr + "\n")
            raise RuntimeError(f"memory worker {impl} failed")
        with open(out, encoding="utf-8") as fh:
            probes.append(json.load(fh))

    print("\n" + "=" * 88)
    print(f"全量保留内存探针 (n={args.n}, window_sec=1e18, 事件不淘汰)")
    print("=" * 88)
    print(f"{'实现':<42}{'引擎状态MB':>12}{'当前RSS MB':>12}{'峰值RSS MB':>12}")
    print("-" * 88)
    for p in probes:
        print(f"{LABELS[p['impl']]:<42}{p['engine_state_mb']:>12.1f}"
              f"{p['current_rss_mb']:>12.1f}{p['peak_rss_mb']:>12.1f}")
    by = {p["impl"]: p for p in probes}
    state_ratio = by["naive"]["engine_state_mb"] / max(by["fast"]["engine_state_mb"], 1e-9)
    rss_ratio = by["naive"]["current_rss_mb"] / max(by["fast"]["current_rss_mb"], 1e-9)
    col_rss_ratio = by["naive"]["current_rss_mb"] / max(by["col"]["current_rss_mb"], 1e-9)
    print("-" * 88)
    print(f"引擎窗口状态: 纯Python原型 / C++行式 = {state_ratio:.1f}x; "
          f"当前RSS: 原型/行式C++ = {rss_ratio:.2f}x, 原型/列式C++ = {col_rss_ratio:.2f}x")
    with open(out_all, "w", encoding="utf-8") as fh:
        json.dump({"n": args.n, "probes": probes,
                   "state_ratio_naive_over_fast": round(state_ratio, 2),
                   "rss_ratio_naive_over_fast": round(rss_ratio, 3),
                   "rss_ratio_naive_over_col": round(col_rss_ratio, 3)},
                  fh, ensure_ascii=False, indent=2)
    print(f"[benchmark] 内存结果写入 reports/bench_memory.json")
    return 0


def run_memory_probe_impl(impl: str, n: int) -> dict:
    """单个实现的全量保留内存测量(在独立子进程中调用)。"""
    from sensor_window.data import build_dataset, build_columnar, default_limits
    from sensor_window.baseline import NaivePrototypeEngine
    from sensor_window.reference import ReferenceWindowEngine
    from sensor_window.fast import FastWindowEngine

    cfg = dict(window_sec=1e18, quantiles=(0.5, 0.99), consecutive=3,
               limits=default_limits())
    if impl == "col":
        ts, gids, vals, table, limits = build_columnar(n, SEED)
        eng = FastWindowEngine(**{**cfg, "limits": limits})
        eng._core.process_columns(ts, gids, vals, table)
        res = eng.snapshot()
        state = int(eng._core.state_bytes())
    else:
        events = build_dataset(n, SEED)
        cls = {"naive": NaivePrototypeEngine, "reference": ReferenceWindowEngine,
               "fast": FastWindowEngine}[impl]
        eng = cls(**cfg)
        eng.process(events)
        res = eng.snapshot()
        state = (int(eng._core.state_bytes()) if impl == "fast"
                 else py_engine_state_bytes(eng))
    return {
        "impl": impl, "n": n, "alerts": len(res.alerts), "groups": len(res.groups),
        "engine_state_mb": round(state / 1048576.0, 1),
        "current_rss_mb": round(current_rss_bytes() / 1048576.0, 1),
        "peak_rss_mb": round(peak_rss_bytes() / 1048576.0, 1),
    }


def worker_mem_main(argv) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--impl", required=True, choices=list(LABELS))
    ap.add_argument("--n", type=int, default=1_000_000)
    ap.add_argument("--out", required=True)
    args = ap.parse_args(argv)
    info = run_memory_probe_impl(args.impl, args.n)
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(info, fh, ensure_ascii=False, indent=2)
    print(json.dumps(info, ensure_ascii=False))
    return 0


# ---------------------------------------------------------------------------
# 分块流式内存探针(输入块即用即释, 全量保留窗口 -> 内存只反映引擎状态)
# ---------------------------------------------------------------------------

def run_stream_mem_impl(impl: str, n: int, chunk_size: int = 20_000) -> dict:
    from array import array
    from sensor_window.data import iter_record_chunks, key_table, default_limits
    from sensor_window.spec import Event
    from sensor_window.baseline import NaivePrototypeEngine
    from sensor_window.reference import ReferenceWindowEngine
    from sensor_window.fast import FastWindowEngine

    table = key_table()
    cfg = dict(window_sec=1e18, quantiles=(0.5, 0.99), consecutive=3,
               limits=default_limits())
    total = 0

    if impl == "col":
        ts_a = array("d")
        gid_a = array("i")
        val_a = array("d")
        for chunk in iter_record_chunks(n, SEED, chunk_size):
            ts_a.extend(r[0] for r in chunk)
            gid_a.extend(r[1] for r in chunk)
            val_a.extend(r[2] for r in chunk)
            total += len(chunk)
        eng = FastWindowEngine(**cfg)
        eng._core.process_columns(ts_a, gid_a, val_a, table)
        res = eng.snapshot()
        state = int(eng._core.state_bytes())
        del ts_a, gid_a, val_a
    else:
        cls = {"naive": NaivePrototypeEngine, "reference": ReferenceWindowEngine,
               "fast": FastWindowEngine}[impl]
        eng = cls(**cfg)
        for chunk in iter_record_chunks(n, SEED, chunk_size):
            events = [Event(t, table[g], v) for (t, g, v) in chunk]
            eng.process(events)
            total += len(events)
            del events, chunk
        res = eng.snapshot()
        if impl == "fast":
            state = int(eng._core.state_bytes())
        else:
            # 容器 + 每条 (ts,v) 元组 + 有序 list 指针 + 被窗口保活的两个 float
            state = py_engine_state_bytes(eng)
            state += sum(g.n * 2 * sys.getsizeof(0.0) for g in eng._groups.values())

    return {
        "impl": impl, "n": total, "mode": "stream-chunked, window=inf",
        "alerts": len(res.alerts), "groups": len(res.groups),
        "engine_state_mb": round(state / 1048576.0, 1),
        "current_rss_mb": round(current_rss_bytes() / 1048576.0, 1),
        "peak_rss_mb": round(peak_rss_bytes() / 1048576.0, 1),
    }


def stream_mem_main(args) -> int:
    os.makedirs(REPORTS, exist_ok=True)
    probes = []
    for impl in ("naive", "reference", "fast", "col"):
        out = os.path.join(REPORTS, f"bench_streammem_{impl}.json")
        cmd = [sys.executable, os.path.join(ROOT, "scripts", "benchmark.py"),
               "worker-stream-mem", "--impl", impl, "--n", str(args.n), "--out", out]
        proc = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True)
        if proc.returncode != 0:
            sys.stderr.write(proc.stdout + "\n" + proc.stderr + "\n")
            raise RuntimeError(f"stream-mem worker {impl} failed")
        with open(out, encoding="utf-8") as fh:
            probes.append(json.load(fh))

    print("\n" + "=" * 88)
    print(f"分块流式内存探针 (n={args.n}, chunk=20000, 块即释放, 窗口全量保留)")
    print("=" * 88)
    print(f"{'实现':<42}{'引擎状态MB':>12}{'当前RSS MB':>12}{'峰值RSS MB':>12}")
    print("-" * 88)
    for p in probes:
        print(f"{LABELS[p['impl']]:<42}{p['engine_state_mb']:>12.1f}"
              f"{p['current_rss_mb']:>12.1f}{p['peak_rss_mb']:>12.1f}")
    by = {p["impl"]: p for p in probes}
    print("-" * 88)
    print(f"当前RSS对比: 纯Python原型 / C++行式 = "
          f"{by['naive']['current_rss_mb'] / max(by['fast']['current_rss_mb'], 1e-9):.2f}x; "
          f"原型 / C++列式 = "
          f"{by['naive']['current_rss_mb'] / max(by['col']['current_rss_mb'], 1e-9):.2f}x")
    print(f"引擎状态对比: 原型 {by['naive']['engine_state_mb']}MB vs "
          f"C++行式 {by['fast']['engine_state_mb']}MB "
          f"({by['naive']['engine_state_mb'] / max(by['fast']['engine_state_mb'], 1e-9):.1f}x 压缩)")
    with open(os.path.join(REPORTS, "bench_stream_memory.json"), "w", encoding="utf-8") as fh:
        json.dump({"n": args.n, "probes": probes}, fh, ensure_ascii=False, indent=2)
    print("[benchmark] 写入 reports/bench_stream_memory.json")
    return 0


def worker_stream_mem_main(argv) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--impl", required=True, choices=list(LABELS))
    ap.add_argument("--n", type=int, default=1_000_000)
    ap.add_argument("--out", required=True)
    args = ap.parse_args(argv)
    info = run_stream_mem_impl(args.impl, args.n)
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(info, fh, ensure_ascii=False, indent=2)
    print(json.dumps(info, ensure_ascii=False))
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                  formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p_cmp = sub.add_parser("compare")
    p_cmp.add_argument("--n", type=int, default=1_000_000)
    p_cmp.add_argument("--trials", type=int, default=5)
    p_cmp.add_argument("--min-speedup", type=float, default=30.0)
    p_mem = sub.add_parser("memory")
    p_mem.add_argument("--n", type=int, default=1_000_000)
    p_smem = sub.add_parser("stream-mem")
    p_smem.add_argument("--n", type=int, default=1_000_000)

    # worker 子命令不经过 main 的参数解析(由各自 worker_main 处理)
    if len(sys.argv) > 1 and sys.argv[1] == "worker":
        return worker_main(sys.argv[2:])
    if len(sys.argv) > 1 and sys.argv[1] == "worker-mem":
        return worker_mem_main(sys.argv[2:])
    if len(sys.argv) > 1 and sys.argv[1] == "worker-stream-mem":
        return worker_stream_mem_main(sys.argv[2:])

    args = ap.parse_args()
    if args.cmd == "compare":
        return compare_main(args)
    if args.cmd == "memory":
        return memory_main(args)
    if args.cmd == "stream-mem":
        return stream_mem_main(args)
    return 2


if __name__ == "__main__":
    sys.exit(main())
