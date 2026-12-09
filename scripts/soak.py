#!/usr/bin/env python3
"""高负载长稳 / 内存泄漏浸泡测试。

在单个进程内反复创建引擎、分块喂入百万级事件规模的若干批次、取回结果并销毁,
每轮采样当前 RSS; 若后段 RSS 相对前段出现持续单调增长(原生/Python 泄漏),
以非零码退出。另可配合 ASan 构建做精确泄漏/越界检测:

    bash scripts/build.sh asan
    SENSOR_WINDOW_CORE=_core_asan ASAN_OPTIONS=detect_leaks=1 \\
        python3 scripts/soak.py --cycles 20 --events-per-cycle 100000
"""

from __future__ import annotations

import argparse
import gc
import os
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from sensor_window.data import iter_record_chunks, key_table, default_limits  # noqa: E402
from sensor_window.spec import Event  # noqa: E402
from sensor_window.fast import FastWindowEngine, core_available  # noqa: E402


def current_rss_mb() -> float:
    sys.path.insert(0, os.path.join(ROOT, "scripts"))
    try:
        from benchmark import current_rss_bytes  # type: ignore
        return current_rss_bytes() / 1048576.0
    except Exception:
        import resource
        rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        if sys.platform == "darwin":
            return rss / 1048576.0
        return rss / 1024.0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cycles", type=int, default=30)
    ap.add_argument("--events-per-cycle", type=int, default=100_000)
    ap.add_argument("--chunk", type=int, default=20_000)
    ap.add_argument("--max-growth-mb", type=float, default=25.0)
    args = ap.parse_args()

    if not core_available():
        print("FATAL: 内核不可用, 先运行 bash scripts/build.sh")
        return 2

    table = key_table()
    cfg = dict(window_sec=60.0, quantiles=(0.5, 0.9, 0.99), consecutive=3,
               limits=default_limits())
    rss_samples = []
    t_start = time.perf_counter()

    for cyc in range(args.cycles):
        eng = FastWindowEngine(**cfg)
        fed = 0
        # 每个 cycle 用独立种子的分块流
        for chunk in iter_record_chunks(args.events_per_cycle, seed=1000 + cyc,
                                       chunk_size=args.chunk):
            events = [Event(t, table[g], v) for (t, g, v) in chunk]
            eng.process(events)
            fed += len(events)
            del events, chunk
        res = eng.snapshot()
        assert res.event_count == fed
        assert len(res.groups) == len(table)
        n_alerts = len(res.alerts)
        # 把结果也消费掉, 防止编译器/分配器把整轮优化掉
        _ = sum(g.mean or 0.0 for g in res.groups)
        del eng, res
        gc.collect()
        rss = current_rss_mb()
        rss_samples.append(rss)
        if cyc % 5 == 0 or cyc == args.cycles - 1:
            print(f"cycle {cyc:3d}: fed={fed} alerts={n_alerts:4d} "
                  f"RSS={rss:7.1f} MB  elapsed={time.perf_counter()-t_start:6.1f}s")

    # 泄漏趋势: 后 1/3 均值 - 前 1/3 均值
    k = max(1, args.cycles // 3)
    early = sum(rss_samples[:k]) / k
    late = sum(rss_samples[-k:]) / k
    growth = late - early
    print(f"\nRSS early-mean={early:.1f}MB late-mean={late:.1f}MB growth={growth:+.1f}MB "
          f"threshold={args.max_growth_mb}MB")
    if growth > args.max_growth_mb:
        print("SOAK FAIL: 检测到疑似内存持续增长(泄漏)")
        return 1
    print("SOAK PASS: 多轮创建/处理/销毁稳定, 无显著内存增长, 无崩溃")
    return 0


if __name__ == "__main__":
    sys.exit(main())
