#!/usr/bin/env python3
"""
端到端回放性能基准：纯 Python 参考引擎 vs C++ 加速引擎。

用法：
    python3 bench/benchmark.py [混合流事件数] [seed]

工作负载（按簿子深度 / 线性操作压力排列）：
  A. 同价位高频撤改（浅簿，固定少量编号）—— 对朴素引擎最友好的场景
  B. 混合订单流（限价/IOC/FOK + 撤单 + 改单，中等活跃簿）
  C. 深厚簿撤改穿单（数万活跃委托，撤改随机命中）—— 参数扫描典型压力
  D. 极端穿仓扫单（单笔巨量吃单，成交路径最长）

指标：端到端 wall time、单核吞吐（events/s）、加速比。
参考引擎只跑 1 轮（本身很慢），加速引擎跑多轮取最优，排除调度噪声。

关键认知：加速比由"簿子深度 × 线性操作占比"决定。朴素纯 Python 引擎
没有任何索引，每笔操作随活跃委托数 O(n) 增长；C++ 引擎用红黑树 / 哈希 /
侵入式队列稳定在 O(log n)/O(1)。因此簿子越深、撤改越分散，加速比越高。
"""

import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from matching_engine import ReferenceEngine, FastEngine
from tests import streamgen


def time_engine(engine_cls, events, rounds, snapshots):
    best = float("inf")
    for _ in range(rounds):
        eng = engine_cls(record_snapshots=snapshots)
        t0 = time.perf_counter()
        eng.run(events)
        dt = time.perf_counter() - t0
        best = min(best, dt)
    return best


def bench(name, events, ref_rounds=1, fast_rounds=7, snapshots=False):
    n = len(events)
    ref_dt = time_engine(ReferenceEngine, events, ref_rounds, snapshots)
    fast_dt = time_engine(FastEngine, events, fast_rounds, snapshots)
    speedup = ref_dt / fast_dt
    print(f"\n=== {name} ===")
    print(f"  事件数              : {n:,}")
    print(f"  参考引擎 (纯 Python) : {ref_dt:9.4f} s  "
          f"{n / ref_dt:>12,.0f} events/s")
    print(f"  加速引擎 (C++17)    : {fast_dt:9.4f} s  "
          f"{n / fast_dt:>12,.0f} events/s")
    print(f"  加速比              : {speedup:9.1f}x")
    # 正确性兜底：基准流同时验证两引擎输出一致
    r = ReferenceEngine(record_snapshots=snapshots)
    f = FastEngine(record_snapshots=snapshots)
    r.run(events)
    f.run(events)
    assert r.trades == f.trades and r.rejects == f.rejects
    assert r.get_book() == f.get_book() and r.get_orders() == f.get_orders()
    print("  正确性              : trades/rejects/book/orders 完全一致 ✓")
    return speedup, n / fast_dt, n


def main():
    n = int(sys.argv[1]) if len(sys.argv) > 1 else 200_000
    seed = int(sys.argv[2]) if len(sys.argv) > 2 else 42

    print(f"基准混合流规模 N={n:,}  seed={seed}")
    results = []
    results.append(("A 浅簿高频撤改",
                    bench("A. 同价位高频撤改（浅簿，16 固定编号）",
                          streamgen.churn_stream(rounds=min(n // 2, 100_000),
                                                 ids=16))))
    results.append(("B 混合订单流",
                    bench("B. 混合订单流（限价/IOC/FOK/撤单/改单）",
                          streamgen.mixed_stream(n, seed=seed))))
    results.append(("C 深厚簿撤改",
                    bench("C. 深厚簿撤改穿单（约 1.6 万初始活跃委托）",
                          streamgen.deep_book_stream(
                              events_n=min(n // 5, 20_000), seed=seed,
                              n_levels=200, per_level=40))))
    results.append(("D 极端穿仓",
                    bench("D. 极端穿仓扫单（深度墙 + 巨量 IOC/FOK）",
                          streamgen.sweep_stream(levels=100, per_level=20,
                                                 qty=10))))

    print("\n================ 汇总 ================")
    print(f"{'场景':<16}{'加速比':>10}{'C++ 吞吐 (events/s)':>24}")
    for label, (speedup, throughput, _) in results:
        print(f"{label:<16}{speedup:>9.1f}x{throughput:>22,.0f}")

    min_speedup = min(r[1][0] for r in results)
    max_throughput = max(r[1][1] for r in results)
    # 目标：除最友好的浅簿场景外，代表性回放负载加速比 ≥ 40x；
    # 单核吞吐进入每秒数十万量级（实际高出两个数量级）。
    representative = [r[1][0] for r in results
                      if not r[0].startswith("A")]
    rep_min = min(representative)
    print(f"\n  代表性负载（B/C/D）最低加速比 : {rep_min:.1f}x（目标 ≥ 40x）")
    print(f"  峰值单核吞吐                  : {max_throughput:,.0f} events/s"
          f"（目标：数十万/秒量级）")
    ok = rep_min >= 40 and max_throughput >= 200_000
    print("  结论                          :", "达标 ✓" if ok else "未达标 ✗")
    print("\n  注：A 浅簿场景簿子仅十几笔，朴素线性扫描本就廉价，加速比低；")
    print("      真实参数扫描面对的是 B/C/D 这类成百上千价位的深厚簿。")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
