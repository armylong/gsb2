"""5 万根轴一轮的规模 / 内存 / 分组对齐 benchmark。

内存口径严格对应任务要求: tracemalloc 在调用方数据集与初始模型建好之后
才开始计数, 所以测得的峰值只包含本框架分块打包、GRU 缓存、梯度累加等
"额外" 工作内存 (调用方原始数组与最终模型均不计入预算判定)。
"""

from __future__ import annotations

import os
import resource
import time
import tracemalloc
from pathlib import Path

import numpy as np

from .config import ModelConfig, TrainConfig, MEMORY_BUDGET_BYTES, ALIGN_TOL
from .data import generate_round_dataset, length_histogram
from .trainer import CycleTrainer
from .infer import predict_rollers
from .metrics import max_abs_param_diff, max_abs_map_diff, params_sha256, dump_json


def _caller_bytes(rollers) -> int:
    total = 0
    for r in rollers:
        for a in r.arrays():
            total += int(a.nbytes)
    return total


def measure_cycle_memory(rollers, model_cfg: ModelConfig, train_cfg: TrainConfig):
    """跑一个完整周期并在 tracemalloc 下记录额外峰值。

    栈深取 1: 只需要分配站点文件名做归属, 全量 25 帧栈追踪会把
    数百万次小数组分配的耗时放大数倍而不改变峰值结论。
    """
    tracemalloc.start(1)
    trainer = CycleTrainer(model_cfg, train_cfg, params=None)
    t0 = time.perf_counter()
    report = trainer.add_rollers(rollers)
    t_ingest = time.perf_counter()
    result = trainer.finish_cycle()
    t_end = time.perf_counter()
    cur_bytes, peak_bytes = tracemalloc.get_traced_memory()

    # 按分配栈文件名做归属统计 (快照是当前存活分配)。
    snap = tracemalloc.take_snapshot()
    by_file = snap.statistics("filename")
    pkg_live = 0
    numpy_live = 0
    other_live = 0
    for st in by_file:
        fn = st.traceback[0].filename if len(st.traceback) else ""
        if "dryer_batch" in fn:
            pkg_live += st.size
        elif "numpy" in fn or fn.startswith("<"):
            numpy_live += st.size
        else:
            other_live += st.size
    tracemalloc.stop()

    max_packed = max((e["packed_buffer_bytes"] for e in report.groups), default=0)
    rss_bytes = int(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
    # macOS ru_maxrss 单位为字节; Linux 为 KiB。
    if os.uname().sysname == "Linux":
        rss_bytes *= 1024

    metrics = {
        "tracemalloc_frames": 1,
        "tracemalloc_current_bytes": int(cur_bytes),
        "tracemalloc_peak_bytes": int(peak_bytes),
        "tracemalloc_peak_mib": round(peak_bytes / (1024 * 1024), 3),
        "snapshot_pkg_live_bytes": int(pkg_live),
        "snapshot_numpy_like_live_bytes": int(numpy_live),
        "snapshot_other_live_bytes": int(other_live),
        "ru_maxrss_bytes": rss_bytes,
        "ru_maxrss_mib": round(rss_bytes / (1024 * 1024), 2),
        "max_single_packed_buffer_bytes": int(max_packed),
        "max_single_packed_buffer_mib": round(max_packed / (1024 * 1024), 3),
        "budget_bytes": MEMORY_BUDGET_BYTES,
        "budget_mib": 160.0,
        "memory_pass": bool(peak_bytes <= MEMORY_BUDGET_BYTES),
        "elapsed_ingest_sec": round(t_ingest - t0, 3),
        "elapsed_finish_sec": round(t_end - t_ingest, 3),
        "elapsed_total_sec": round(t_end - t0, 3),
        "num_groups": len(report.groups),
        "received": report.received,
        "accepted": report.accepted,
        "duplicate_skipped": report.duplicate_skipped,
        "point_count": result.point_count,
        "updated": result.updated,
        "final_params_sha256": params_sha256(result.params),
    }
    return metrics, result, trainer


def _stratified_probe(rollers, k: int = 300, seed: int = 11) -> list:
    """按长度桶抽 k 根做输出对齐探针 (含恰好 512 的长轴与空段)。"""
    rng = np.random.default_rng(seed)
    buckets = {"empty": [], "short": [], "medium": [], "long512": [], "longother": []}
    for r in rollers:
        L = r.length
        if L == 0:
            buckets["empty"].append(r)
        elif L == 512:
            buckets["long512"].append(r)
        elif L > 128:
            buckets["longother"].append(r)
        elif L > 16:
            buckets["medium"].append(r)
        else:
            buckets["short"].append(r)
    picks: list = []
    quotas = {"long512": min(12, len(buckets["long512"])), "empty": 20,
              "longother": 40, "medium": 100, "short": k - 172}
    for name, quota in quotas.items():
        pool = buckets[name]
        if not pool:
            continue
        idx = rng.choice(len(pool), size=min(quota, len(pool)), replace=False)
        picks.extend(pool[i] for i in idx)
    return picks


def run_scale_suite(record_dir: str | Path = "records") -> dict:
    record_dir = Path(record_dir)
    record_dir.mkdir(parents=True, exist_ok=True)
    n = 50_000
    seed = 71337

    t_gen0 = time.perf_counter()
    rollers = generate_round_dataset(n=n, seed=seed)
    gen_sec = round(time.perf_counter() - t_gen0, 2)
    hist = length_histogram(rollers)
    caller_bytes = _caller_bytes(rollers)

    model_cfg = ModelConfig(seed=seed)
    train_cfg_a = TrainConfig(lr=0.1, chunk_rollers=64, dense_slot_cap=65536,
                              pad_value=0.0, cycle_id="scale-50k-A")
    metrics_a, result_a, trainer_a = measure_cycle_memory(rollers, model_cfg, train_cfg_a)

    # 第二种到达口径: 独立种子重新打乱, 分块预算与 A 相同 -> 验证到达顺序
    # 与分块边界变化不改变周期参数 (分组尺寸差异已由 selftest 的 1/2/3/5 覆盖)。
    rng = np.random.default_rng(9901)
    reordered = list(rollers)
    rng.shuffle(reordered)
    train_cfg_b = TrainConfig(lr=0.1, chunk_rollers=64, dense_slot_cap=65536,
                              pad_value=0.0, cycle_id="scale-50k-B")
    t_b0 = time.perf_counter()
    trainer_b = CycleTrainer(model_cfg, train_cfg_b, params=init_params_same(model_cfg))
    rep_b = trainer_b.add_rollers(reordered)
    result_b = trainer_b.finish_cycle()
    sec_b = round(time.perf_counter() - t_b0, 2)

    d_params = max_abs_param_diff(result_a.params, result_b.params)

    probe = _stratified_probe(rollers, k=300)
    pred_a = predict_rollers(result_a.params, probe, config=train_cfg_a)
    pred_b = predict_rollers(result_b.params, probe, config=train_cfg_b)
    d_out = max_abs_map_diff(pred_a, pred_b)

    payload = {
        "scenario": "一轮5万根轴 (含长轴512与空段)",
        "generated_at_note": "全部为 CPU 确定性 NumPy 模拟记录",
        "n_rollers": n,
        "seed": seed,
        "dataset_generation_sec": gen_sec,
        "length_histogram": hist,
        "caller_original_arrays_bytes": caller_bytes,
        "caller_original_arrays_mib": round(caller_bytes / (1024 * 1024), 2),
        "caller_arrays_excluded_from_budget": True,
        "model_param_count": int(sum(v.size for v in result_a.params.values())),
        "model_bytes": int(sum(v.nbytes for v in result_a.params.values())),
        "model_excluded_from_budget": True,
        "grouping_A": {"chunk_rollers": train_cfg_a.chunk_rollers,
                       "dense_slot_cap": train_cfg_a.dense_slot_cap,
                       "arrival": "生成器确定性到达顺序",
                       **metrics_a},
        "grouping_B": {"chunk_rollers": train_cfg_b.chunk_rollers,
                       "dense_slot_cap": train_cfg_b.dense_slot_cap,
                       "arrival": "独立种子重新打乱",
                       "elapsed_total_sec": sec_b,
                       "num_groups": len(rep_b.groups),
                       "final_params_sha256": params_sha256(result_b.params)},
        "cross_grouping_alignment": {
            "param_max_abs_diff_A_vs_B": d_params,
            "probe_count": len(probe),
            "probe_output_max_abs_diff": d_out,
            "tol": ALIGN_TOL,
            "pass": bool(d_params <= ALIGN_TOL and d_out <= ALIGN_TOL),
        },
        "budget_verdict": {
            "limit_mib": 160,
            "extra_peak_mib_tracemalloc": metrics_a["tracemalloc_peak_mib"],
            "headroom_mib": round(160.0 - metrics_a["tracemalloc_peak_mib"], 2),
            "pass": metrics_a["memory_pass"],
            "measurement": "tracemalloc 于调用方数据集与初始模型创建后启动; "
                           "ru_maxrss 为进程总 RSS 仅作旁证",
        },
        "overall_pass": bool(
            metrics_a["memory_pass"]
            and d_params <= ALIGN_TOL
            and d_out <= ALIGN_TOL
            and hist["exact_512"] > 0
            and hist["empty"] > 0
            and hist["max_len"] == 512
        ),
    }
    dump_json(record_dir / "05_scale_50k_memory.json", payload)
    return payload


def init_params_same(cfg: ModelConfig):
    from .model import init_params
    return init_params(cfg)
