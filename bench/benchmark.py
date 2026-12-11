"""性能基准: 百万小段、上千在途工位下的常驻内存与吞吐。

真实系统里上传段是分块流式到达的, 引擎处理完一块就回收, 不应把百万段
同时留在内存。本基准据此组织:

* **参考路径** —— 逐工位、逐小段纯 Python 滤波(需求基线);
* **列式流式引擎** —— :class:`ColumnarBatchEngine.ingest_arrays`, 每块直接
  接收 numpy 数组, 连续段整段批量滤波, 处理完即 compact 回收。

指标
----
* 峰值额外内存: :mod:`tracemalloc` 度量 Python 侧分配峰值(引擎常驻 + 当前
  块), 不含一次性的全量原始数据(那是输入侧, 不属于引擎额外内存);
* 吞吐: 段/毫秒, 并给列式引擎相对参考路径的加速比(要求 >= 1.5x)。

用法::

    python3 -I bench/benchmark.py
    python3 -I bench/benchmark.py --segments 1000000 --stations 1000 --chunk 20000
"""

from __future__ import annotations

import argparse
import gc
import os
import sys
import time
import tracemalloc

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import numpy as np

from thermal import (
    ColumnarBatchEngine,
    Kind,
    ProcessModel,
    ReferenceEngine,
    SegmentRecord,
)


def build_model_and_data(n_segments, n_stations, K, F, seed=0):
    rng = np.random.default_rng(seed)
    model = ProcessModel.random(seed=seed, K=K, F=F)
    per = n_segments // n_stations
    # 每工位一段连续特征矩阵(输入侧数据, 不计入引擎额外内存)
    data = [rng.normal(size=(per, F)) for _ in range(n_stations)]
    return model, data, per


def run_reference(model, data, per):
    """逐工位逐段纯 Python 滤波, 返回总产出段数与耗时。"""
    n_out = 0
    for s, X in enumerate(data):
        eng = ReferenceEngine(model)
        for i in range(per):
            rec = SegmentRecord(
                station=s, seq_no=i, generation=0,
                kind=Kind.NORMAL, features=X[i],
            )
            res = eng.step(rec)
            if res is not None and res.probs.size:
                n_out += 1
    return n_out


def run_columnar_streaming(model, data, per, chunk):
    """分块流式: 每块只保留当前 numpy 数组, 引擎处理完即回收。"""
    eng = ColumnarBatchEngine(model)
    n_out = 0
    n_stations = len(data)
    # 轮转各工位, 每次给每个工位喂一个 chunk, 模拟多路并发上传
    for start in range(0, per, chunk):
        end = min(start + chunk, per)
        for s in range(n_stations):
            block = data[s][start:end]
            seq = np.arange(start, end, dtype=np.int64)
            out = eng.ingest_arrays(s, 0, seq, block)
            n_out += len(out)
    return n_out, eng


def measure(fn, *args, **kwargs):
    gc.collect()
    tracemalloc.start()
    t0 = time.perf_counter()
    result = fn(*args, **kwargs)
    elapsed = time.perf_counter() - t0
    _, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    return result, elapsed, peak


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--segments", type=int, default=1_000_000)
    ap.add_argument("--stations", type=int, default=1000)
    ap.add_argument("--chunk", type=int, default=20_000)
    ap.add_argument("--K", type=int, default=6)
    ap.add_argument("--F", type=int, default=6)
    ap.add_argument("--memory-budget-mb", type=float, default=80.0)
    args = ap.parse_args()

    print(
        f"工作负载: {args.segments:,} 小段 / {args.stations:,} 在途工位"
        f" / 流式块 {args.chunk:,} (K={args.K}, F={args.F})\n"
    )

    model, data, per = build_model_and_data(
        args.segments, args.stations, args.K, args.F
    )

    ref_n, ref_t, ref_peak = measure(run_reference, model, data, per)
    ref_rate = ref_n / ref_t

    (col_n, col_eng), col_t, col_peak = measure(
        run_columnar_streaming, model, data, per, args.chunk
    )
    col_rate = col_n / col_t

    def mb(x):
        return x / (1024 * 1024)

    rows = [
        ("参考(逐工位)", ref_n, ref_t, ref_rate / 1000, mb(ref_peak)),
        ("列式流式引擎", col_n, col_t, col_rate / 1000, mb(col_peak)),
    ]
    print(f"{'实现':<14}{'产出段数':>12}{'耗时(s)':>12}{'段/ms':>12}{'峰值内存MB':>14}")
    for name, n, t, rate, peak in rows:
        print(f"{name:<14}{n:>12,}{t:>12.3f}{rate:>12.1f}{peak:>14.2f}")

    speedup = col_rate / ref_rate
    print(f"\n列式引擎吞吐 / 参考吞吐 = {speedup:.2f}x  (要求 >= 1.5x)")
    print(
        f"列式引擎峰值额外内存 = {mb(col_peak):.2f} MB"
        f"  (要求 <= {args.memory_budget_mb:.0f} MB)"
    )
    print(f"活跃工位数 = {col_eng.active_stations}")

    ok_speed = speedup >= 1.5
    ok_mem = mb(col_peak) <= args.memory_budget_mb
    print(
        f"\n结论: 吞吐{'达标' if ok_speed else '不达标'},"
        f" 内存{'达标' if ok_mem else '不达标'}"
    )
    return ok_speed and ok_mem


if __name__ == "__main__":
    raise SystemExit(0 if main() else 1)
