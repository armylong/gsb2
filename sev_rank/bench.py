"""稳态吞吐基准：同一台机器上 workers=1 与 workers=P 的训练轮次吞吐对比。

计时口径（“稳态”）：
* 数据 / 特征生成不计入；
* 进程池在计时前创建并完成 warmup，池创建与首次 fork 开销不计入；
* 每个配置重复若干个计时窗口（每窗口 ``timed_rounds`` 轮），报告窗口耗时的
  中位数，避免机器调度抖动让加速比卡在阈值边缘；
* 计时区间包含每轮的逐组计算、跨进程回传、规范归约与参数更新，与真实
  train 循环的每轮成本一致；
* 两种配置使用相同 seed / 相同轮负载，结束后参数哈希应一致（顺带验证
  大规模下的对齐）。

吞吐指标 = 单窗口内处理的有效比较对数 / 中位窗口秒数（同时报告轮/秒）。
"""

from __future__ import annotations

import platform
import statistics
import time
from typing import Any

import numpy as np

from .engine import run_round_once
from .model import LinearRankModel
from .parallel import GroupPool
from .synthesize import prepared_bench_round


def _time_config(photos, prepared, workers: int, timed_rounds: int,
                 warmup_rounds: int, repeats: int, seed: int,
                 lr: float, l2: float) -> dict[str, Any]:
    X = photos.X
    model = LinearRankModel.seeded(photos.dim, seed=seed)
    pool = GroupPool(workers, X, packs=[prepared]) if workers > 1 else None
    try:
        # warmup：触发池启动 / 惰性初始化 / 缓存预热，不计入稳态。
        for k in range(warmup_rounds):
            run_round_once(prepared, model, X, workers, pool, round_index=k,
                           fault=None, lr=lr, l2=l2)

        window_seconds: list[float] = []
        last_out = None
        for rep in range(repeats):
            t0 = time.perf_counter()
            total_pairs = 0
            for k in range(timed_rounds):
                last_out = run_round_once(
                    prepared, model, X, workers, pool,
                    round_index=warmup_rounds + rep * timed_rounds + k,
                    fault=None, lr=lr, l2=l2,
                )
                total_pairs += last_out.n_pairs
            window_seconds.append(time.perf_counter() - t0)
    finally:
        if pool is not None:
            pool.shutdown()

    median_elapsed = float(statistics.median(window_seconds))
    pairs_per_window = int(prepared.n_pairs * timed_rounds)
    return {
        "workers": workers,
        "window_seconds": [float(x) for x in window_seconds],
        "elapsed_sec_median": median_elapsed,
        "elapsed_sec_min": float(min(window_seconds)),
        "timed_rounds_per_window": timed_rounds,
        "repeats": repeats,
        "pairs_per_window": pairs_per_window,
        "pairs_per_sec": pairs_per_window / median_elapsed if median_elapsed else 0.0,
        "rounds_per_sec": timed_rounds / median_elapsed if median_elapsed else 0.0,
        "pairs_per_round": int(prepared.n_pairs),
        "params_hash": model.params_hash(),
        "last_update_norm": last_out.update_norm if last_out is not None else 0.0,
    }


def run_benchmark(
    photos_n: int = 100_000,
    dim: int = 32,
    timed_rounds: int = 12,
    warmup_rounds: int = 2,
    repeats: int = 3,
    workers: int = 4,
    seed: int = 71127,
    lr: float = 0.2,
    l2: float = 0.0,
    extra_factor: float = 0.0,
    min_speedup: float = 1.6,
) -> dict[str, Any]:
    photos, prepared = prepared_bench_round(
        n_photos=photos_n, dim=dim, seed=seed, extra_factor=extra_factor
    )
    n_groups = prepared.n_groups
    n_pairs = prepared.n_pairs

    serial = _time_config(photos, prepared, 1, timed_rounds, warmup_rounds,
                          repeats, seed, lr, l2)
    parallel = _time_config(photos, prepared, workers, timed_rounds, warmup_rounds,
                            repeats, seed, lr, l2)

    speedup = serial["elapsed_sec_median"] / parallel["elapsed_sec_median"] \
        if parallel["elapsed_sec_median"] else 0.0
    pps_speedup = parallel["pairs_per_sec"] / serial["pairs_per_sec"] \
        if serial["pairs_per_sec"] else 0.0
    aligned = serial["params_hash"] == parallel["params_hash"]

    return {
        "machine": {
            "platform": platform.platform(),
            "python": platform.python_version(),
            "machine": platform.machine(),
            "cpu_count": __import__("os").cpu_count() or 1,
            "numpy": np.__version__,
            "blas": _blas_name(),
        },
        "scale": {"photos": photos_n, "dim": dim, "groups": n_groups,
                  "comparisons_per_round": n_pairs, "extra_factor": extra_factor},
        "timing": {
            "timed_rounds_per_window": timed_rounds,
            "warmup_rounds": warmup_rounds,
            "repeats": repeats,
            "statistic": "median of window elapsed seconds",
            "note": "稳态计时，池创建与 warmup 不计入；每轮重复同一规模负载",
        },
        "serial": serial,
        f"parallel_w{workers}": parallel,
        "speedup_time": speedup,
        "speedup_throughput": pps_speedup,
        "min_speedup_required": min_speedup,
        "pass": bool(speedup >= min_speedup and pps_speedup >= min_speedup and aligned),
        "alignment_params_hash_equal": aligned,
    }


def _blas_name() -> str:
    try:
        cfg = np.show_config(mode="dicts")
        blas = cfg.get("Build Dependencies", {}).get("blas", {})
        return blas.get("name", "unknown")
    except Exception:
        return "unknown"


def _parallel_workers(result: dict[str, Any]) -> int:
    for key in result:
        if key.startswith("parallel_w"):
            return int(key.replace("parallel_w", ""))
    return 4


def format_bench_report(result: dict[str, Any]) -> str:
    s = result["serial"]
    w = _parallel_workers(result)
    p = result[f"parallel_w{w}"]
    lines = [
        "=" * 72,
        "sev_rank 稳态吞吐基准",
        "=" * 72,
        f"机器: {result['machine']['platform']} / {result['machine']['machine']} / "
        f"{result['machine']['cpu_count']} CPU / numpy {result['machine']['numpy']} "
        f"({result['machine']['blas']})",
        f"规模: {result['scale']['photos']} 张特征 x {result['scale']['dim']} 维, "
        f"{result['scale']['groups']} 个不等长组, "
        f"{result['scale']['comparisons_per_round']} 对比较/轮 "
        f"(组内附加密度 {result['scale']['extra_factor']})",
        f"计时: warmup {result['timing']['warmup_rounds']} 轮 + "
        f"{result['timing']['repeats']} 个窗口 x 每窗口 "
        f"{result['timing']['timed_rounds_per_window']} 轮（取中位）",
        "-" * 72,
        f"单进程(w=1): 中位 {s['elapsed_sec_median']:7.3f}s/窗口 "
        f"(min {s['elapsed_sec_min']:.3f})  "
        f"{s['pairs_per_sec']:>14,.0f} 对/秒  {s['rounds_per_sec']:7.2f} 轮/秒",
        f"并行(w={w}): 中位 {p['elapsed_sec_median']:7.3f}s/窗口 "
        f"(min {p['elapsed_sec_min']:.3f})  "
        f"{p['pairs_per_sec']:>14,.0f} 对/秒  {p['rounds_per_sec']:7.2f} 轮/秒",
        "-" * 72,
        f"加速比(时间): {result['speedup_time']:.3f}x   "
        f"加速比(吞吐): {result['speedup_throughput']:.3f}x   "
        f"要求 >= {result['min_speedup_required']:.2f}x",
        f"大规模 w=1 vs w={w} 最终参数哈希一致: {result['alignment_params_hash_equal']}",
        f"结论: {'PASS ✅' if result['pass'] else 'FAIL ❌'}",
        "=" * 72,
    ]
    return "\n".join(lines)
