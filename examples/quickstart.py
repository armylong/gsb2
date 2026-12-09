#!/usr/bin/env python3
"""quickstart: 30 秒看懂 sensor_window 的用法与对齐保证。

运行: python3 examples/quickstart.py
"""

import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from sensor_window import (  # noqa: E402
    FastWindowEngine,
    ReferenceWindowEngine,
    NaivePrototypeEngine,
    compare_results,
)
from sensor_window.data import build_dataset, default_limits  # noqa: E402


def demo_handcrafted():
    print("=" * 70)
    print("1) 手工小例子: 多分组键 + 滑动窗口 + 连续越限告警")
    print("=" * 70)
    events = [
        (0.0, ("pump-01", "vibration"), 0.42),
        (1.0, ("pump-01", "vibration"), 0.90),   # 越限 high=0.75, 连 1
        (2.0, ("pump-01", "vibration"), 0.92),   # 连 2
        (3.0, ("pump-01", "vibration"), 0.95),   # 连 3 -> 告警
        (4.0, ("pump-01", "vibration"), 0.40),  # 恢复, 计数清零
        (5.0, ("pump-02", "temperature"), 24.1),
        (6.0, ("pump-02", "temperature"), 31.0),
        (7.0, ("pump-02", "temperature"), 31.2),
        (8.0, ("pump-02", "temperature"), 31.5),  # 温度越限 -> 告警
    ]
    cfg = dict(window_sec=60.0, quantiles=(0.5, 0.9, 0.99),
               consecutive=3,
               limits={
                   ("pump-01", "vibration"): (0.10, 0.75),
                   ("pump-02", "temperature"): (18.0, 30.0),
               })

    result = FastWindowEngine(**cfg).run(events)
    for g in result.groups:
        print(f"  group={g.group} count={g.count} mean={g.mean:.4f} "
              f"var={g.variance:.6f} q50/q90/q99={[round(q, 4) if q is not None else None for q in g.quantiles]}")
    for a in result.alerts:
        print(f"  ALERT #{a.index} group={a.group} ts={a.ts} value={a.value} "
              f"side={a.side} threshold={a.threshold} streak={a.streak}")

    ref = ReferenceWindowEngine(**cfg).run(events)
    rep = compare_results(ref, result)
    print(f"  与纯 Python 参考口径对齐: ok={rep.ok} 最大统计误差={rep.max_abs_err:.2e} "
          f"告警不一致={len(rep.alert_mismatches)}")


def demo_million():
    print()
    print("=" * 70)
    print("2) 百万级混合事件集: 三套实现同口径对齐 + 性能")
    print("=" * 70)
    import time
    events = build_dataset(1_000_000)
    cfg = dict(window_sec=60.0, quantiles=(0.5, 0.9, 0.95, 0.99),
               consecutive=3, limits=default_limits())

    t0 = time.perf_counter()
    naive = NaivePrototypeEngine(**cfg).run(events)
    t_naive = time.perf_counter() - t0

    t0 = time.perf_counter()
    fast = FastWindowEngine(**cfg).run(events)
    t_fast = time.perf_counter() - t0

    rep = compare_results(naive, fast)
    print(f"  事件数={len(events)} 分组={len(fast.groups)} 告警={len(fast.alerts)}")
    print(f"  纯Python原型(逐事件维护有序分位): {t_naive*1000:8.1f} ms")
    print(f"  C++ 高性能模块(行式 API):        {t_fast*1000:8.1f} ms")
    print(f"  加速比: {t_naive/t_fast:5.1f}x | 对齐 ok={rep.ok} "
          f"max_err={rep.max_abs_err:.2e}")
    print()
    print("  完整基准/内存/边界验证请运行:")
    print("    bash scripts/build.sh && python3 scripts/verify.py")
    print("    python3 scripts/benchmark.py compare")
    print("    python3 scripts/benchmark.py stream-mem")


if __name__ == "__main__":
    demo_handcrafted()
    demo_million()
