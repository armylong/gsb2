#!/usr/bin/env python3
"""
bench.py — spatial3d 性能与加速比基准。

默认 workload(题面目标口径):
  * 100,000 个均匀分布三维点([0,1)^3, 固定随机种子);
  * 10,000 个随机查询;
  * 三类查询各跑一遍: 半径 r=0.05(平均约 50+ 邻居)、AABB 半宽 0.05、kNN k=10;
  * 原生端到端耗时包含索引构建 + 整批查询 + Python 结果解码;
  * 对照端是 spatial3d.reference 的纯 Python 暴力批量实现(同样内联算术)。

脚本同时断言两端结果完全一致(编号序列/距离位级一致), 因此本脚本既是性能
证据也是正确性证据。

用法:
    python3 -u bench.py                 # 全量: 三类查询参考都跑满 10k(knn 参考较慢)
    python3 -u bench.py --only radius   # 只跑题面主口径: 10万点 x 1万 radius 真实全对比
    python3 -u bench.py --quick         # 快速自检 (n=20000, nq=500)
    python3 -u bench.py --ref-nq 1000   # 参考只实跑前 1000 查询, 按均速外推到 10k
    python3 -u bench.py --n 100000 --nq 10000 --only radius
"""

from __future__ import annotations

import argparse
import platform
import random
import resource
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from spatial3d import PointIndex, native_info  # noqa: E402
from spatial3d import reference as ref  # noqa: E402


def gen_points(n, seed=49701):
    rng = random.Random(seed)
    return [(rng.random(), rng.random(), rng.random()) for _ in range(n)]


def gen_queries(nq, seed=49702):
    rng = random.Random(seed)
    return [(rng.random(), rng.random(), rng.random()) for _ in range(nq)]


def rss_mb():
    raw = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    # macOS ru_maxrss 单位为字节; Linux 为 KB
    if platform.system() == "Darwin":
        return raw / (1024 * 1024)
    return raw / 1024.0


def timed(label, fn):
    t0 = time.perf_counter()
    result = fn()
    dt = time.perf_counter() - t0
    print(f"  {label:<36} {dt*1000:>12.1f} ms", flush=True)
    return dt, result


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=100_000)
    ap.add_argument("--nq", type=int, default=10_000)
    ap.add_argument("--ref-nq", type=int, default=0,
                    help="参考实现实际跑的查询数; 0 表示与 --nq 相同")
    ap.add_argument("--only", choices=["all", "radius", "box", "knn"],
                    default="all", help="只运行某一类 workload")
    ap.add_argument("--quick", action="store_true")
    args = ap.parse_args()
    if args.quick:
        args.n = 20_000
        args.nq = 500
        args.ref_nq = 500
        args.only = "all"
    ref_nq = args.ref_nq or args.nq
    want = {args.only} if args.only != "all" else {"radius", "box", "knn"}

    print("=" * 80, flush=True)
    print("spatial3d 性能基准", flush=True)
    print(f"平台: {platform.platform()}  Python {platform.python_version()}  "
          f"机器: {platform.machine()}", flush=True)
    print(f"原生核心: {native_info()}", flush=True)
    print(f"点集 n={args.n:,}  查询数 nq={args.nq:,}  参考实跑 {ref_nq:,} 查询  "
          f"workload={','.join(sorted(want))}", flush=True)
    print("=" * 80, flush=True)

    print("\n[1] 生成数据(固定种子, 均匀分布)", flush=True)
    t0 = time.perf_counter()
    points = gen_points(args.n)
    queries = gen_queries(args.nq)
    print(f"  数据生成 {time.perf_counter() - t0:.3f}s", flush=True)

    radius = 0.05
    half = 0.05
    k = 10
    boxes = [((q[0] - half, q[1] - half, q[2] - half),
               (q[0] + half, q[1] + half, q[2] + half)) for q in queries]

    # ---------------- 原生端(含构建, 端到端口径) ----------------
    print("\n[2] 原生 C KD-tree 端到端", flush=True)
    t0 = time.perf_counter()
    idx = PointIndex(points, backend="native")
    build_dt = time.perf_counter() - t0
    print(f"  {'索引构建(含数组封送)':<36} {build_dt*1000:>12.1f} ms  "
          f"backend={idx.backend_name}", flush=True)

    nat_r_dt = nat_r = nat_b_dt = nat_b = nat_k_dt = nat_k = None
    if "radius" in want:
        nat_r_dt, nat_r = timed(f"radius_batch r={radius} ({args.nq}q)",
                                lambda: idx.radius_batch(queries, radius))
    if "box" in want:
        nat_b_dt, nat_b = timed(f"box_batch half={half} ({args.nq}q)",
                                lambda: idx.box_batch(boxes))
    if "knn" in want:
        nat_k_dt, nat_k = timed(f"knn_batch k={k} ({args.nq}q)",
                                lambda: idx.knn_batch(queries, k))

    # 单查询 API 循环(每次独立 ctypes 调用)的开销(radius 最常用)
    single_dt = None
    if "radius" in want:
        t0 = time.perf_counter()
        for q in queries:
            idx.radius(q, radius)
        single_dt = time.perf_counter() - t0
        print(f"  {'radius 单查 API 循环 ('+str(args.nq)+' 次)':<36} "
              f"{single_dt*1000:>12.1f} ms", flush=True)

    nat_query_total = sum(d for d in (nat_r_dt, nat_b_dt, nat_k_dt) if d)
    print(f"\n  原生所选批量查询合计 {nat_query_total*1000:.1f} ms", flush=True)
    if "radius" in want:
        print(f"  radius 端到端(构建+批量查询) {(build_dt+nat_r_dt)*1000:.1f} ms",
              flush=True)
    print(f"  进程峰值 RSS ≈ {rss_mb():.1f} MiB", flush=True)

    # ---------------- 纯 Python 参考端 ----------------
    print(f"\n[3] 纯 Python 精确参考(暴力扫描, 实跑 {ref_nq:,} 查询)", flush=True)
    ref_queries = queries[:ref_nq]
    ref_boxes = boxes[:ref_nq]

    ref_r_dt = ref_r = ref_b_dt = ref_b = ref_k_dt = ref_k = None
    if "radius" in want:
        ref_r_dt, ref_r = timed(f"radius_batch ({ref_nq}q)",
                                lambda: ref.radius_batch_ref(points, ref_queries, radius))
    if "box" in want:
        ref_b_dt, ref_b = timed(f"box_batch ({ref_nq}q)",
                                lambda: ref.box_batch_ref(points, ref_boxes))
    if "knn" in want:
        ref_k_dt, ref_k = timed(f"knn_batch k={k} ({ref_nq}q)",
                                lambda: ref.knn_batch_ref(points, ref_queries, k))

    # ---------------- 结果一致性断言(同口径) ----------------
    print("\n[4] 结果一致性断言(原生 vs 纯 Python 参考)", flush=True)
    full = ref_nq == args.nq
    if "radius" in want:
        assert nat_r == ref_r if full else nat_r[:ref_nq] == ref_r, "radius 结果不一致!"
        print(f"  radius 结果与参考完全一致" + ("(全量)" if full else f"(前 {ref_nq:,})") + " ✓", flush=True)
    if "box" in want:
        assert nat_b == ref_b if full else nat_b[:ref_nq] == ref_b, "box 结果不一致!"
        print(f"  box 结果与参考完全一致" + ("(全量)" if full else f"(前 {ref_nq:,})") + " ✓", flush=True)
    if "knn" in want:
        assert nat_k == ref_k if full else nat_k[:ref_nq] == ref_k, "knn 结果不一致!"
        print(f"  knn 结果与参考完全一致" + ("(全量)" if full else f"(前 {ref_nq:,})") + " ✓", flush=True)

    # ---------------- 加速比 ----------------
    print("\n" + "=" * 80, flush=True)
    print("加速比(参考耗时 / 原生耗时; 参考为抽样时按单查询均速外推到 nq)", flush=True)
    print("-" * 80, flush=True)

    summary = [f"n={args.n}", f"nq={args.nq}", f"ref_nq={ref_nq}",
               f"build_ms={build_dt*1000:.1f}", f"rss_mib={rss_mb():.1f}"]

    def report(name, ref_dt, nat_dt, extra_native=""):
        ref_full = ref_dt * (args.nq / ref_nq)
        q_ratio = ref_full / nat_dt
        print(f"  {name:<8} 查询口径加速比: {q_ratio:8.1f}x  "
              f"(参考{'全量' if full else '外推'} {ref_full*1000:9.0f} ms / "
              f"原生批量 {nat_dt*1000:7.1f} ms{extra_native})", flush=True)
        return q_ratio, ref_full

    headline_ratio = None
    if "radius" in want:
        r_ratio, ref_r_full = report("radius", ref_r_dt, nat_r_dt,
                                     f"  单查循环 {single_dt*1000:.0f}ms" if single_dt else "")
        nat_e2e = build_dt + nat_r_dt
        headline_ratio = ref_r_full / nat_e2e
        print("-" * 80, flush=True)
        print(f"  ★ 题面主口径 radius 端到端(原生含 {build_dt*1000:.0f}ms 构建): "
              f"{headline_ratio:.1f}x", flush=True)
        print(f"    纯 Python 参考({args.nq:,}q) ≈ {ref_r_full:.2f} s; "
              f"原生端到端 ≈ {nat_e2e:.3f} s", flush=True)
        print(f"  50x 目标: {'达成 ✓' if headline_ratio >= 50 else '未达成 ✗'} "
              f"(余量 {headline_ratio/50:.2f} 倍)", flush=True)
        summary += [f"nat_radius_ms={nat_r_dt*1000:.1f}",
                    f"ref_radius_extrap_ms={ref_r_full*1000:.0f}",
                    f"speedup_radius_e2e={headline_ratio:.1f}",
                    f"speedup_radius_q={r_ratio:.1f}"]
        if single_dt is not None:
            summary.append(f"nat_single_radius_ms={single_dt*1000:.1f}")
    if "box" in want:
        b_ratio, ref_b_full = report("box", ref_b_dt, nat_b_dt)
        summary += [f"nat_box_ms={nat_b_dt*1000:.1f}",
                    f"ref_box_extrap_ms={ref_b_full*1000:.0f}",
                    f"speedup_box={b_ratio:.1f}"]
    if "knn" in want:
        k_ratio, ref_k_full = report("knn", ref_k_dt, nat_k_dt)
        summary += [f"nat_knn_ms={nat_k_dt*1000:.1f}",
                    f"ref_knn_extrap_ms={ref_k_full*1000:.0f}",
                    f"speedup_knn={k_ratio:.1f}"]
    print("=" * 80, flush=True)

    if nat_r is not None:
        print(f"  平均命中: radius={sum(len(x) for x in nat_r)/len(nat_r):.1f} 点/查询",
              flush=True)
    if nat_b is not None:
        print(f"  平均命中: box={sum(len(x) for x in nat_b)/len(nat_b):.1f} 点/查询",
              flush=True)
    print(f"  结束时进程峰值 RSS ≈ {rss_mb():.1f} MiB", flush=True)
    print("\nSUMMARY " + " ".join(summary), flush=True)


if __name__ == "__main__":
    main()
