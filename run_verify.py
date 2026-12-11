#!/usr/bin/env python3
"""50229 任务的端到端验收脚本（只依赖标准库）。

覆盖 prompt 的可验证条款：

* 多种批量大小、最后一批不足、整段完全缺测、空输入 —— 与同一初始值的
  独立逐条参考 ``colorbatch.reference.reference_batch`` 比较；
* 100 轮随机：提交顺序、批次划分、块返回顺序（含真实多进程
  imap_unordered）变化后，各类误差与最终参数相对参考的绝对偏差 < 1e-5，
  且每条样本的逐项结果与规范一次运行完全相等；
* 长短样本混批/拆分/单独的逐项对齐，缺测位置对误差与更新零影响；
* 重复回执/冲突回执的编号保留与重复诊断；
* CLI 真实子进程：分批暂停→换批大小/进程数续跑、故障注入硬退出→恢复、
  运行中 SIGKILL→恢复、重复续跑幂等；产物与参考对齐、reconcile 通过；
* 大规模流式班次的额外峰值 RSS < 128 MiB（子进程 MEMREPORT 实测）。

运行：``python3 -I run_verify.py``
退出码 0 表示全部通过；详细 JSON 写到 ``work/verify_result.json``。
"""

from __future__ import annotations

import json
import multiprocessing as mp
import os
import random
import resource
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Optional

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from colorbatch import (  # noqa: E402
    ACCEPT_TOL,
    Calibration,
    make_shift,
    merge_outcomes,
    read_status,
    reference_batch,
    run_pipeline,
    write_jsonl,
    write_stream_jsonl,
)
from colorbatch.engine import _shard_worker  # noqa: E402
from colorbatch.synthetic import TRUE_GAIN, TRUE_OFFSET  # noqa: E402

WORK = ROOT / "work" / "acceptance"
PY = sys.executable
CBATCH = ROOT / "cbatch.py"
INITIAL = (0.9875, 0.18)
BUDGET = 128 * 1024 * 1024

CHECKS: list[dict[str, Any]] = []
FAILURES: list[str] = []


def check(name: str, ok: bool, detail: Any = None) -> bool:
    CHECKS.append({"name": name, "ok": bool(ok), "detail": detail})
    tag = "PASS" if ok else "FAIL"
    print(f"[{tag}] {name}" + (f" :: {detail}" if detail is not None else ""),
          flush=True)
    if not ok:
        FAILURES.append(name)
    return bool(ok)


def peak_rss_bytes() -> int:
    rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return int(rss) if sys.platform == "darwin" else int(rss) * 1024


# ---------------------------------------------------------------------------
# 与独立参考的偏差度量
# ---------------------------------------------------------------------------

def diff_engine_ref(outcome, ref) -> dict[str, float]:
    w = {"gain": 0.0, "offset": 0.0, "calibrated": 0.0,
         "bias": 0.0, "mae": 0.0, "rmse": 0.0, "max_abs": 0.0,
         "pool_bias": 0.0, "pool_mae": 0.0, "pool_rmse": 0.0,
         "pool_max_abs": 0.0, "n_points": 0.0}
    w["gain"] = abs(outcome.theta_after.gain - ref.updated[0])
    w["offset"] = abs(outcome.theta_after.offset - ref.updated[1])
    w["n_points"] = abs(outcome.fit.n_points - ref.fit["n_points"])
    for sid, rr in ref.per_id.items():
        er = outcome.results_by_id[sid]
        for key, attr in (("bias", "bias"), ("mae", "mae"),
                          ("rmse", "rmse"), ("max_abs", "max_abs")):
            a = getattr(er.metrics, attr)
            b = rr["metrics"][key]
            if a is None or b is None:
                if a != b:
                    w[key] = float("inf")
            else:
                w[key] = max(w[key], abs(a - b))
        for a, b in zip(er.calibrated, rr["calibrated"]):
            if a is None or b is None:
                if (a is None) != (b is None):
                    w["calibrated"] = float("inf")
            else:
                w["calibrated"] = max(w["calibrated"], abs(a - b))
    pl = outcome.reduction.pooled_metrics()
    for key, pk in (("pool_bias", "bias"), ("pool_mae", "mae"),
                    ("pool_rmse", "rmse")):
        w[key] = max(w[key], abs(pl[pk] - ref.pooled[pk]))
    w["pool_max_abs"] = abs(pl["max_abs"] - ref.pooled["max_abs"])
    return w


def diff_report_ref(report: dict, by_id: dict, ref) -> dict[str, float]:
    w = {"gain": abs(report["updated_params"]["gain"] - ref.updated[0]),
         "offset": abs(report["updated_params"]["offset"] - ref.updated[1]),
         "calibrated": 0.0, "bias": 0.0, "mae": 0.0, "rmse": 0.0,
         "max_abs": 0.0}
    for sid, rr in ref.per_id.items():
        got = by_id[sid]
        for key in ("bias", "mae", "rmse", "max_abs"):
            a = got["metrics"][key]
            b = rr["metrics"][key]
            if a is None or b is None:
                if a != b:
                    w[key] = float("inf")
            else:
                w[key] = max(w[key], abs(a - b))
        for a, b in zip(got["calibrated"], rr["calibrated"]):
            if a is None or b is None:
                if (a is None) != (b is None):
                    w["calibrated"] = float("inf")
            else:
                w["calibrated"] = max(w["calibrated"], abs(a - b))
    return w


def all_within(w: dict[str, float], tol: float) -> bool:
    return all(v < tol for k, v in w.items() if k != "n_points") and w["n_points"] == 0


def run_cli(*args: str, timeout: int = 600) -> subprocess.CompletedProcess:
    return subprocess.run(
        [PY, "-I", str(CBATCH), *args], cwd=str(ROOT),
        capture_output=True, text=True, timeout=timeout)


def parse_prefix(stdout: str, prefix: str) -> dict[str, Any]:
    for line in stdout.splitlines():
        if line.startswith(prefix):
            return json.loads(line[len(prefix):])
    raise AssertionError(f"输出中找不到 {prefix}；stdout={stdout[-1500:]} "
                         f"stderr 片段见调用处")


# ---------------------------------------------------------------------------
# 场景 1：批量矩阵（多批大小 / 最后不足 / 全缺测 / 空）
# ---------------------------------------------------------------------------

def section_batch_matrix() -> dict[str, Any]:
    print("\n=== 场景1：批量大小矩阵 + 边界记录 vs 独立逐条参考 ===", flush=True)
    data = make_shift(seed=50229, n_samples=240,
                      n_duplicate_receipts=20, n_conflicts=0,
                      n_all_missing=6)
    ref = reference_batch(data.canonical, *INITIAL)
    canonical_run = run_pipeline(data.canonical, Calibration(*INITIAL),
                                 batch_size=10**9)

    matrix = []
    batch_sizes = [1, 2, 3, 5, 7, 8, 13, 16, 32, 64, 128, 240, 10**9]
    worst_overall: dict[str, float] = {}
    for b in batch_sizes:
        out = run_pipeline(data.canonical, INITIAL, batch_size=b)
        w = diff_engine_ref(out, ref)
        exact_aligned = all(
            out.results_by_id[sid] == canonical_run.results_by_id[sid]
            for sid in ref.per_id)
        last_short = (len(data.canonical) % b != 0) if b < 10**9 else False
        row = {"batch_size": b, "last_batch_short": last_short,
               "max_abs_diff": {k: (None if v == float("inf") else v)
                                for k, v in w.items()},
               "item_results_exact_equal": exact_aligned}
        matrix.append(row)
        for k, v in w.items():
            worst_overall[k] = max(worst_overall.get(k, 0.0), v)
        check(f"批量 B={b} 对参考偏差<1e-5 且逐项精确对齐",
              all_within(w, ACCEPT_TOL) and exact_aligned,
              f"param_dgain={w['gain']:.2e} doff={w['offset']:.2e} "
              f"cal_max={w['calibrated']:.2e} rmse={w['rmse']:.2e}")

    # 最后一批不足的显式断言（N=240, B=7 -> 34 整批 + 末批 2 条）。
    chunks = [data.canonical[i:i + 7] for i in range(0, 240, 7)]
    check("最后一批不足：B=7 时末批长度=2",
          len(chunks) == 35 and len(chunks[-1]) == 2,
          f"块数={len(chunks)} 末块={len(chunks[-1])}")

    # 回执流（含完全重复）在固定批大小下同样对齐，且重复只计一次。
    out_dup = run_pipeline(data.receipts, INITIAL, batch_size=11,
                           rng=random.Random(11))
    w_dup = diff_engine_ref(out_dup, ref)
    check("含重复回执的流与规范参考一致且去重计数正确",
          all_within(w_dup, ACCEPT_TOL)
          and out_dup.dedup.unique_samples == 240
          and out_dup.fit.n_points == ref.fit["n_points"],
          f"dups={out_dup.dedup.duplicate_receipts} "
          f"n_points={out_dup.fit.n_points} vs {ref.fit['n_points']} "
          f"worst={max(v for k,v in w_dup.items() if k!='n_points'):.2e}")

    # 全部记录完全缺测的批次：参数保持初始，误差全空，不崩溃。
    all_miss_records = [
        {"sample_id": f"MISS-{i}", "readings": [1.0, 2.0, 3.0],
         "references": [2.0, 4.0, 6.0], "missing": [True, True, True]}
        for i in range(5)]
    out_miss = run_pipeline(all_miss_records, INITIAL, batch_size=2)
    check("5 条记录全部完全缺测：无更新、指标为空、ID 保留",
          (not out_miss.fit.applied
           and out_miss.theta_after == Calibration(*INITIAL)
           and all(r.status == "no_valid_measurements"
                   and r.metrics.rmse is None
                   and all(v is None for v in r.calibrated)
                   for r in out_miss.results)
           and set(out_miss.results_by_id) == {f"MISS-{i}" for i in range(5)}),
          out_miss.fit.reason)

    # 空批次。
    out_empty = run_pipeline([], INITIAL)
    check("空批次安全返回初始参数与零计数",
          not out_empty.fit.applied and len(out_empty.results_by_id) == 0
          and out_empty.reduction.n_points == 0)

    (WORK / "matrix.json").write_text(
        json.dumps({"rows": matrix, "worst_overall": worst_overall},
                   ensure_ascii=False, indent=2, allow_nan=False),
        encoding="utf-8")
    return {"worst_overall": worst_overall, "matrix": matrix}


# ---------------------------------------------------------------------------
# 场景 2：100 轮随机（顺序/划分/返回顺序/真实进程）
# ---------------------------------------------------------------------------

def section_hundred_rounds() -> dict[str, Any]:
    print("\n=== 场景2：100 轮随机顺序/批次/返回顺序对齐 ===", flush=True)
    data = make_shift(seed=50229, n_samples=420,
                      n_duplicate_receipts=36, n_conflicts=0,
                      n_all_missing=6)
    ref = reference_batch(data.canonical, *INITIAL)
    baseline = run_pipeline(data.canonical, Calibration(*INITIAL),
                            batch_size=10**9)

    rounds = []
    global_worst: dict[str, float] = {}
    exact_hits = 0
    exact_total = 0
    mp_rounds = {0, 20, 40, 60, 80, 99}

    t0 = time.time()
    for r in range(100):
        rng = random.Random(70000 + r)
        stream = list(data.receipts)
        rng.shuffle(stream)
        b = rng.choice([1, 2, 3, 4, 5, 8, 11, 13, 17, 23, 32, 47, 64,
                        rng.randint(1, 80)])
        workers = rng.choice([2, 3]) if r in mp_rounds else 1
        out = run_pipeline(stream, INITIAL, batch_size=b, workers=workers,
                           rng=rng)
        w = diff_engine_ref(out, ref)
        for k, v in w.items():
            global_worst[k] = max(global_worst.get(k, 0.0), v)
        aligned = True
        for sid, base_res in baseline.results_by_id.items():
            exact_total += 1
            if out.results_by_id[sid] == base_res:
                exact_hits += 1
            else:
                aligned = False
        rounds.append({"round": r, "batch_size": b, "workers": workers,
                       "worst_gain_diff": w["gain"],
                       "worst_offset_diff": w["offset"],
                       "worst_metric_diff": max(w["bias"], w["mae"],
                                                w["rmse"], w["max_abs"]),
                       "worst_calibrated_diff": w["calibrated"],
                       "item_exact_equal": aligned})
        if r % 20 == 19 or r == 99:
            print(f"  round {r+1:3d}/100 B={b:3d} w={workers} "
                  f"dGain={w['gain']:.2e} dOff={w['offset']:.2e} "
                  f"dMetric={max(w['bias'],w['mae'],w['rmse'],w['max_abs']):.2e} "
                  f"dCal={w['calibrated']:.2e}", flush=True)

    elapsed = time.time() - t0
    numeric_ok = all(v < ACCEPT_TOL for k, v in global_worst.items()
                     if k != "n_points") and global_worst["n_points"] == 0
    check("100 轮所有误差/参数相对独立参考绝对偏差 < 1e-5", numeric_ok,
          " / ".join(f"{k}={v:.3e}" for k, v in sorted(global_worst.items())
                     if k != "n_points"))
    check("100 轮逐项结果与规范一次运行完全相等（含多进程轮）",
          exact_hits == exact_total, f"{exact_hits}/{exact_total} 项次")
    check("100 轮工作量可在合理时间完成（<180s）", elapsed < 180,
          f"{elapsed:.1f}s")

    (WORK / "rounds_100.json").write_text(
        json.dumps({"global_worst": global_worst, "rounds": rounds,
                    "elapsed_sec": elapsed,
                    "exact_item_hits": exact_hits, "exact_item_total": exact_total},
                   ensure_ascii=False, indent=2, allow_nan=False),
        encoding="utf-8")
    return {"global_worst": global_worst, "elapsed_sec": elapsed,
            "exact_hits": exact_hits, "exact_total": exact_total}


# ---------------------------------------------------------------------------
# 场景 3：长短混合 / 缺测零影响 / 重复与冲突诊断
# ---------------------------------------------------------------------------

def section_invariants_and_diagnostics() -> dict[str, Any]:
    print("\n=== 场景3：长短混合对齐、缺测零影响、重复/冲突诊断 ===", flush=True)
    rng = random.Random(99)

    def make_short(sid: str) -> dict:
        return {"sample_id": sid,
                "readings": [12.10, 12.42, None, 13.01],
                "references": [12.05, 12.38, 12.90, 12.99],
                "missing": [False, False, True, False]}

    def make_long(sid: str, n: int = 60) -> dict:
        import math
        xs, ys, ms = [], [], []
        for j in range(n):
            g = 20.0 + j * 0.6 + 0.3 * math.sin(j / 2.0)
            xs.append((g - TRUE_OFFSET) / TRUE_GAIN + rng.gauss(0, 0.02))
            ys.append(g)
            ms.append(j >= n - 4)
        return {"sample_id": sid, "readings": xs, "references": ys,
                "missing": ms}

    short = make_short("SHORT-X")
    long_a = make_long("LONG-A")
    long_b = make_long("LONG-B", 120)

    solo = run_pipeline([short], INITIAL, batch_size=1)
    mixed1 = run_pipeline([long_a, short, long_b], INITIAL, batch_size=3)
    mixed2 = run_pipeline([short, long_b, long_a], INITIAL, batch_size=2,
                          rng=random.Random(5))
    split_proc = run_pipeline([long_a, short, long_b], INITIAL,
                               batch_size=2, workers=2)
    base_short = solo.results_by_id["SHORT-X"]
    same_item = all(
        mixed.results_by_id["SHORT-X"] == base_short
        for mixed in (mixed1, mixed2, split_proc))
    check("短样本单独算 / 与长短混批 / 乱序 / 多进程：逐项结果完全相同",
          same_item)

    # 缺测位置换成脏填充值（仍标记缺测），误差与更新不得变化。
    short_dirty = {"sample_id": "SHORT-X",
                   "readings": [12.10, 12.42, 99999.0, 13.01],
                   "references": [12.05, 12.38, 99999.0, 12.99],
                   "missing": [False, False, True, False]}
    clean = run_pipeline([long_a, short], INITIAL, batch_size=2)
    dirty = run_pipeline([long_a, short_dirty], INITIAL, batch_size=2)
    check("缺测位置的脏填充不改变任何误差与更新",
          clean.results_by_id["SHORT-X"] == dirty.results_by_id["SHORT-X"]
          and clean.fit.n_points == dirty.fit.n_points
          and clean.theta_after == dirty.theta_after)

    # 重复回执诊断：短样本出现 3 次（额外 2）、长样本出现 2 次（额外 1）。
    receipts = [short, dict(short), dict(short), long_a, dict(long_a)]
    out_dup = run_pipeline(receipts, INITIAL, batch_size=2)
    check("重复回执：编号齐全、重复计数准确、更新只算一次",
          set(out_dup.results_by_id) == {"SHORT-X", "LONG-A"}
          and out_dup.dedup.receipts_total == 5
          and out_dup.dedup.duplicate_receipts == 3
          and out_dup.dedup.exact_duplicate_receipts == 3
          and out_dup.dedup.conflicting_receipts == 0
          and out_dup.fit.n_points
          == run_pipeline([short, long_a], INITIAL).fit.n_points,
          {"duplicate_receipts": out_dup.dedup.duplicate_receipts,
           "exact_extra": out_dup.dedup.exact_duplicate_receipts,
           "events": len(out_dup.dedup.events)})

    # 冲突回执：同编号不同载荷，两种到达顺序下 fingerprint 策略结果一致，
    # 且诊断保留两个指纹变体。
    bad = dict(short)
    bad["readings"] = [12.10, 88.8, None, 13.01]
    bad["conflict_note"] = "late_correction"
    s1 = [short, long_a, bad]
    s2 = [bad, long_a, short]
    o1 = run_pipeline(s1, INITIAL, duplicate_policy="fingerprint")
    o2 = run_pipeline(s2, INITIAL, duplicate_policy="fingerprint")
    rep = o1.dedup
    conflict_detail = next(e for e in rep.events
                           if e.get("type") == "conflicting_duplicate")
    check("冲突回执：保留准确编号/双指纹诊断，且规范选择与到达顺序无关",
          rep.conflicting_sample_ids == ["SHORT-X"]
          and rep.conflicting_receipts == 1
          and len(conflict_detail["variants"]) == 2
          and o1.results_by_id["SHORT-X"] == o2.results_by_id["SHORT-X"]
          and o1.theta_after == o2.theta_after,
          {"variants": [v["fingerprint"][:10]
                        for v in conflict_detail["variants"]]})

    # first 策略如实记录“先到为准”，供需要业务口径切换的场景使用。
    from colorbatch import deduplicate_receipts
    segs_first, rep_first = deduplicate_receipts([short, bad], policy="first")
    chosen = next(s for s in segs_first if s.sample_id == "SHORT-X")
    check("first 去重策略保留最早到达载荷并诊断冲突",
          chosen.readings[1] == 12.42 and rep_first.conflicting_receipts == 1)

    # 把同一批 200 个规范样本切成 4 个互不重叠分片，模拟拆给几个本地
    # 进程/单独做：先在本进程逐分片跑再合并，再用真实 spawn 进程池
    # 每个进程完整跑一个分片，最后 merge_outcomes 汇总对齐。
    shard_data = make_shift(seed=777, n_samples=200,
                            n_duplicate_receipts=0, n_conflicts=0,
                            n_all_missing=4)
    shard_ref = reference_batch(shard_data.canonical, *INITIAL)
    shard_base = run_pipeline(shard_data.canonical, Calibration(*INITIAL),
                              batch_size=10**9)
    canon = shard_data.canonical
    bounds = [0, 50, 100, 150, 200]
    shards = [canon[bounds[i]:bounds[i + 1]] for i in range(4)]
    shard_bs = [5, 13, 7, 20]

    inproc_outcomes = [run_pipeline(sh, INITIAL, batch_size=bs)
                       for sh, bs in zip(shards, shard_bs)]
    merged_inproc = merge_outcomes(inproc_outcomes)
    w_shard = diff_engine_ref(merged_inproc, shard_ref)
    check("4 个分片单独处理后合并：对参考<1e-5 且 200 条逐项精确对齐",
          all_within(w_shard, ACCEPT_TOL)
          and len(merged_inproc.results_by_id) == 200
          and all(merged_inproc.results_by_id[s]
                  == shard_base.results_by_id[s] for s in shard_ref.per_id),
          {k: f"{v:.2e}" for k, v in w_shard.items() if k != "n_points"})

    ctx = mp.get_context("spawn")
    with ctx.Pool(processes=4) as pool:
        tasks = [(sh, INITIAL, bs) for sh, bs in zip(shards, shard_bs)]
        proc_outcomes = pool.map(_shard_worker, tasks)
    merged_proc = merge_outcomes(proc_outcomes)
    w_proc = diff_engine_ref(merged_proc, shard_ref)
    check("4 个独立本地进程分片执行+汇总：对参考<1e-5 且逐项精确对齐",
          all_within(w_proc, ACCEPT_TOL)
          and len(merged_proc.results_by_id) == 200
          and all(merged_proc.results_by_id[s]
                  == shard_base.results_by_id[s] for s in shard_ref.per_id),
          {k: f"{v:.2e}" for k, v in w_proc.items() if k != "n_points"})

    return {"same_item": same_item,
            "shard_inproc_worst": w_shard, "shard_proc_worst": w_proc}


# ---------------------------------------------------------------------------
# 场景 4：CLI 真实子进程 —— 暂停/续跑/崩溃/真 kill/幂等
# ---------------------------------------------------------------------------

def _write_cli_dataset(path: Path, seed: int, n: int,
                       dups: int, all_missing: int):
    data = make_shift(seed=seed, n_samples=n, n_duplicate_receipts=dups,
                      n_conflicts=0, n_all_missing=all_missing)
    write_jsonl(path, data.receipts)
    return data


def section_cli_resume() -> dict[str, Any]:
    print("\n=== 场景4：CLI 停后继续 / 硬崩溃 / SIGKILL / 幂等 ===", flush=True)
    WORK.mkdir(parents=True, exist_ok=True)
    summary: dict[str, Any] = {}

    # 4.1 干净暂停 3 批 -> 换 B=11、workers=2 续跑。
    d1 = _write_cli_dataset(WORK / "resume.jsonl", seed=31337, n=48,
                            dups=12, all_missing=4)
    ref1 = reference_batch(d1.canonical, *INITIAL)
    run1 = WORK / "run_stop"
    p = run_cli("run", "--input", str(WORK / "resume.jsonl"),
                "--run-dir", str(run1), "--batch-size", "7",
                "--workers", "1", "--stop-after-batches", "3")
    if p.returncode != 0:
        check("CLI 暂停运行退出码 0", False, p.stderr[-1000:])
    else:
        r = parse_prefix(p.stdout, "CBATCH_RESULT ")
        check("CLI 提交 3 批后干净暂停（21/48）",
              r["status"] == "paused" and r["samples_done"] == 21, r)

    p = run_cli("resume", "--run-dir", str(run1),
                "--batch-size", "11", "--workers", "2")
    r = parse_prefix(p.stdout, "CBATCH_RESULT ") if p.returncode == 0 else {}
    check("暂停后续跑（换批大小+2 进程）完成且 reconcile 通过",
          p.returncode == 0 and r.get("status") == "completed"
          and r.get("reconcile", {}).get("ok") is True,
          p.stderr[-800:] or r.get("reconcile"))
    report = json.loads((run1 / "report.json").read_text(encoding="utf-8"))
    by_id = json.loads((run1 / "results_by_id.json").read_text(encoding="utf-8"))
    w = diff_report_ref(report, by_id, ref1)
    check("停后续跑产物 vs 同一初始值逐条参考 < 1e-5",
          all(v < ACCEPT_TOL for k, v in w.items()),
          {k: f"{v:.2e}" for k, v in w.items()})
    check("停后续跑计数准确（48 样本/4 全缺/12 重复额外）",
          report["counts"]["unique_samples"] == 48
          and report["counts"]["all_missing"] == 4
          and report["counts"]["duplicate_receipts"] == 12
          and report["counts"]["conflicting_receipts"] == 0)
    summary["stop_resume_worst"] = w

    # 再续跑一次：幂等，参数文件数值不变。
    before = (run1 / "report.json").read_text(encoding="utf-8")
    p = run_cli("resume", "--run-dir", str(run1),
                "--batch-size", "3", "--workers", "1")
    after = (run1 / "report.json").read_text(encoding="utf-8")
    r = parse_prefix(p.stdout, "CBATCH_RESULT ")
    check("已完成班次重复 resume 幂等（结果不变、不重复入账）",
          p.returncode == 0 and r["status"] == "completed"
          and json.loads(before)["updated_params"]
          == json.loads(after)["updated_params"]
          and r["counts"]["duplicate_receipts"] == 12)

    # 4.2 故障注入：提交第 2 批后 os._exit(70) -> 恢复。
    run2 = WORK / "run_crash"
    p = run_cli("run", "--input", str(WORK / "resume.jsonl"),
                "--run-dir", str(run2), "--batch-size", "5",
                "--crash-after-batch", "2")
    check("故障注入进程以 70 退出且前 2 批已落盘",
          p.returncode == 70 and read_status(run2)["batches_committed"] == 2,
          f"rc={p.returncode} status={read_status(run2)}")
    p = run_cli("resume", "--run-dir", str(run2),
                "--batch-size", "4", "--workers", "2")
    r = parse_prefix(p.stdout, "CBATCH_RESULT ") if p.returncode == 0 else {}
    check("硬崩溃后续跑完成且 reconcile 通过",
          p.returncode == 0 and r.get("reconcile", {}).get("ok") is True,
          p.stderr[-800:])
    report2 = json.loads((run2 / "report.json").read_text(encoding="utf-8"))
    by_id2 = json.loads((run2 / "results_by_id.json").read_text(encoding="utf-8"))
    w2 = diff_report_ref(report2, by_id2, ref1)
    check("硬崩溃恢复产物 vs 参考 < 1e-5，且与干净停续路径参数一致",
          all(v < ACCEPT_TOL for v in w2.values())
          and report2["updated_params"] == report["updated_params"],
          {"w": {k: f"{v:.2e}" for k, v in w2.items()},
           "params_equal": report2["updated_params"] == report["updated_params"]})
    summary["crash_resume_worst"] = w2

    # 4.3 真实 SIGKILL：跑 1500 条、B=1，轮询到若干批提交后 kill -9。
    d3 = _write_cli_dataset(WORK / "kill.jsonl", seed=909, n=1500,
                            dups=0, all_missing=10)
    ref3 = reference_batch(d3.canonical, *INITIAL)
    run3 = WORK / "run_kill"
    proc = subprocess.Popen(
        [PY, "-I", str(CBATCH), "run", "--input", str(WORK / "kill.jsonl"),
         "--run-dir", str(run3), "--batch-size", "1", "--workers", "1"],
        cwd=str(ROOT), stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    killed = False
    try:
        for _ in range(600):  # 最多等 30s
            st = read_status(run3)
            if st.get("batches_committed", 0) >= 20:
                proc.kill()
                proc.wait(timeout=30)
                killed = True
                break
            if proc.poll() is not None:
                break
            time.sleep(0.05)
        if not killed and proc.poll() is None:
            proc.kill()
            proc.wait(timeout=30)
            killed = True
        rc = proc.returncode
    finally:
        if proc.poll() is None:
            proc.kill()
    check("运行中真实 SIGKILL（-9）且检查点可查",
          killed and rc == -9, f"rc={rc}")
    st_after_kill = read_status(run3)
    p = run_cli("resume", "--run-dir", str(run3),
                "--batch-size", "13", "--workers", "2")
    r = parse_prefix(p.stdout, "CBATCH_RESULT ") if p.returncode == 0 else {}
    check("SIGKILL 后续跑完成、exactly-once、reconcile 通过",
          p.returncode == 0 and r.get("status") == "completed"
          and r.get("counts", {}).get("unique_samples") == 1500
          and r.get("reconcile", {}).get("ok") is True,
          f"kill时进度={st_after_kill}；{p.stderr[-600:]}")
    report3 = json.loads((run3 / "report.json").read_text(encoding="utf-8"))
    by_id3 = json.loads((run3 / "results_by_id.json").read_text(encoding="utf-8"))
    w3 = diff_report_ref(report3, by_id3, ref3)
    check("SIGKILL 恢复后 1500 样本产物 vs 参考 < 1e-5",
          all(v < ACCEPT_TOL for v in w3.values()),
          {k: f"{v:.2e}" for k, v in w3.items()})
    summary["kill_resume_worst"] = w3
    summary["kill_progress"] = st_after_kill

    # 4.4 晚到回执：首批暂停 -> ingest 追加（5 个新编号 + 1 条旧样本重复）
    #     -> resume 把旧待办与晚到新样本一起算完，与并集参考对齐。
    d4 = make_shift(seed=4242, n_samples=20, n_duplicate_receipts=0,
                    n_conflicts=0, n_all_missing=1)
    first4 = WORK / "late_first.jsonl"
    write_jsonl(first4, d4.receipts)
    run4 = WORK / "run_late"
    p = run_cli("run", "--input", str(first4), "--run-dir", str(run4),
                "--batch-size", "6", "--stop-after-batches", "2")
    r = parse_prefix(p.stdout, "CBATCH_RESULT ") if p.returncode == 0 else {}
    check("晚到场景：首批提交 2 批后暂停（12/20）",
          p.returncode == 0 and r.get("status") == "paused"
          and r.get("samples_done") == 12, r or p.stderr[-600:])

    late_new = [
        {"sample_id": f"LATE-{i}",
         "readings": [10.0 + i, 11.0 + i, 12.0 + i],
         "references": [20.0 + 2 * i, 22.0 + 2 * i, 24.0 + 2 * i],
         "missing": [False, False, False]}
        for i in range(5)]
    late_path = WORK / "late_arrivals.jsonl"
    write_jsonl(late_path, late_new + [dict(d4.canonical[0])])
    p = run_cli("ingest", "--run-dir", str(run4), "--input", str(late_path))
    ri = parse_prefix(p.stdout, "CBATCH_RESULT ") if p.returncode == 0 else {}
    check("晚到回执 ingest：5 个新编号入队、旧重复计数刷新、已确认结果不动",
          p.returncode == 0 and ri.get("outcome") == "ingested"
          and ri.get("samples_total") == 25
          and ri.get("duplicate_extra") == 1
          and ri.get("samples_pending") == 13,
          ri or p.stderr[-600:])

    p = run_cli("resume", "--run-dir", str(run4), "--batch-size", "4")
    rr = parse_prefix(p.stdout, "CBATCH_RESULT ") if p.returncode == 0 else {}
    check("晚到追加后 resume 完成且 reconcile 通过",
          p.returncode == 0 and rr.get("status") == "completed"
          and rr.get("reconcile", {}).get("ok") is True, p.stderr[-600:])
    rep4 = json.loads((run4 / "report.json").read_text(encoding="utf-8"))
    by4 = json.loads((run4 / "results_by_id.json").read_text(encoding="utf-8"))
    ref4 = reference_batch(d4.canonical + late_new, *INITIAL)
    w4 = diff_report_ref(rep4, by4, ref4)
    check("晚到+续跑全量 25 条产物 vs 同一初始值参考 < 1e-5",
          all(v < ACCEPT_TOL for v in w4.values()) and len(by4) == 25,
          {k: f"{v:.2e}" for k, v in w4.items()})
    summary["late_worst"] = w4
    return summary


# ---------------------------------------------------------------------------
# 场景 5：128MB 额外内存实测（全新子进程 + 大规模流式班次）
# ---------------------------------------------------------------------------

def section_memory() -> dict[str, Any]:
    print("\n=== 场景5：大规模流式班次额外内存 ≤128MiB（子进程实测）===",
          flush=True)
    mem_dir = WORK / "mem"
    mem_dir.mkdir(parents=True, exist_ok=True)
    big_input = mem_dir / "big.jsonl"
    info = write_stream_jsonl(big_input, n_samples=12000, seed=20261212,
                             min_len=1, max_len=256, missing_rate=0.03,
                             all_missing=40)
    print(f"  生成 {info['samples']} 样本 / {info['points']} 有效位量级 "
          f"/ 文件 {info['bytes']/1e6:.1f} MB", flush=True)
    run_dir = mem_dir / "run"
    t0 = time.time()
    p = run_cli("run", "--input", str(big_input), "--run-dir", str(run_dir),
                "--batch-size", "256", "--workers", "1", "--mem-report",
                timeout=900)
    elapsed = time.time() - t0
    if p.returncode != 0:
        check("内存实测 CLI 运行成功", False, p.stderr[-1500:])
        return {"ok": False}
    mem = parse_prefix(p.stdout, "MEMREPORT ")
    check("大规模班次完成且参数有限、计数正确",
          (run_dir / "report.json").exists()
          and json.loads((run_dir / "report.json").read_text())["counts"][
              "unique_samples"] == 12000,
          f"{elapsed:.1f}s")
    extra = mem["extra_peak_bytes"]
    check("额外峰值 RSS < 128 MiB", extra < BUDGET,
          f"extra={extra/1048576:.1f} MiB peak={mem['peak_rss_bytes']/1048576:.1f} "
          f"MiB elapsed={elapsed:.1f}s")
    return {"mem": mem, "elapsed_sec": elapsed, "data": info}


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------

def main() -> int:
    # 每次验收从零开始：清掉旧的场景台账/大数据产物，避免 CLI 拒绝复用目录。
    shutil.rmtree(WORK, ignore_errors=True)
    WORK.mkdir(parents=True, exist_ok=True)
    proc_base_rss = peak_rss_bytes()
    print(f"colorbatch 验收开始；Python {sys.version.split()[0]}；"
          f"根目录 {ROOT}", flush=True)

    results: dict[str, Any] = {}
    results["batch_matrix"] = section_batch_matrix()
    results["hundred_rounds"] = section_hundred_rounds()
    results["invariants"] = section_invariants_and_diagnostics()
    results["cli_resume"] = section_cli_resume()
    results["memory"] = section_memory()

    proc_peak = peak_rss_bytes()
    results["verify_process_peak_rss_mib"] = proc_peak / 1048576
    results["verify_process_extra_peak_mib"] = (proc_peak - proc_base_rss) / 1048576

    ok = not FAILURES
    report = {"ok": ok, "accept_tol": ACCEPT_TOL,
              "checks": CHECKS, "failures": FAILURES, "results": results,
              "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S")}
    (ROOT / "work" / "verify_result.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False),
        encoding="utf-8")

    print("\n" + "=" * 72)
    print(f"检查项 {len(CHECKS)}；通过 {sum(1 for c in CHECKS if c['ok'])}；"
          f"失败 {len(FAILURES)}")
    if FAILURES:
        print("失败项：")
        for f in FAILURES:
            print("  - " + f)
        print("结果已写入 work/verify_result.json")
        return 1
    print("全部验收检查通过：100 轮偏差 < 1e-5，逐项对齐，停/杀/续一致，"
          "内存 < 128MiB。")
    print("证据：work/verify_result.json 与 work/acceptance/ 下各班次产物。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
