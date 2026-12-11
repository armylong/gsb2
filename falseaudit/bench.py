"""百万报警 / 两万抽查段的规模与常驻内存基准。

先用流式 CSV 写出可复现的大样 (不囤行), 再以独立子进程运行
``python3 -m falseaudit analyze`` (与真实使用/QC 手工执行完全同一条入口),
通过 RUSAGE_CHILDREN 读取该分析进程的峰值常驻内存并报告耗时。

独立的、QC 视角的测量 (macOS):
    /usr/bin/time -l python3 -m falseaudit analyze \\
        --config tmp/bench/data/config.json --out tmp/bench/cli_report
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import random
import resource
import subprocess
import sys
import time
from typing import Any, Dict

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

NSHIFTS = 20
NSTATIONS = 10
SHIFT = 28800
CHUNK = 8
REVIEWER_POOL = ["RV1", "RV2", "RV3", "RV4", "RV5", "RV6", "RV7", "RV8"]
CONDITIONS = ["正常工况", "异响工况", "换型稀少"]


def _allocate_segment_counts(n_segments: int, n_cells: int = NSHIFTS * NSTATIONS) -> list:
    """按工位偏重权重把段数分到 200 个 (班次,工位) 单元格, 最大余数法保证总数精确。"""
    weights = []
    for k in range(n_cells):
        w = k % NSTATIONS
        weights.append(3.0 if w == 2 else (1.5 if w in (5, 7) else 1.0))
    total_w = sum(weights)
    raw = [n_segments * w / total_w for w in weights]
    counts = [int(x) for x in raw]
    remainder = n_segments - sum(counts)
    order = sorted(range(n_cells), key=lambda i: raw[i] - counts[i], reverse=True)
    for i in range(remainder):
        counts[order[i % n_cells]] += 1
    return counts


def generate_large(outdir: str, n_alarms: int = 1_000_000,
                   n_segments: int = 20_000, seed: int = 20261212) -> Dict[str, str]:
    os.makedirs(outdir, exist_ok=True)
    paths = {name: os.path.abspath(os.path.join(outdir, f"{name}.csv"))
             for name in ("shifts", "running", "conditions", "alarms",
                          "rounds", "segments", "reviews")}
    seg_counts = _allocate_segment_counts(n_segments)

    # 先算每个单元格的报警数 (均分 + 余数)
    per_cell = [n_alarms // (NSHIFTS * NSTATIONS)] * (NSHIFTS * NSTATIONS)
    for i in range(n_alarms - sum(per_cell)):
        per_cell[i % len(per_cell)] += 1

    with open(paths["shifts"], "w", encoding="utf-8", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["shift_id", "start", "end"])
        for k in range(NSHIFTS):
            w.writerow([f"SH{k:03d}", k * SHIFT, (k + 1) * SHIFT])

    seg_global = 0
    review_rows = 0
    alarm_global = 0

    f_run = open(paths["running"], "w", encoding="utf-8", newline="")
    f_cond = open(paths["conditions"], "w", encoding="utf-8", newline="")
    f_alarm = open(paths["alarms"], "w", encoding="utf-8", newline="")
    f_round = open(paths["rounds"], "w", encoding="utf-8", newline="")
    f_seg = open(paths["segments"], "w", encoding="utf-8", newline="")
    f_rev = open(paths["reviews"], "w", encoding="utf-8", newline="")
    w_run = csv.writer(f_run); w_cond = csv.writer(f_cond)
    w_alarm = csv.writer(f_alarm); w_round = csv.writer(f_round)
    w_seg = csv.writer(f_seg); w_rev = csv.writer(f_rev)
    w_run.writerow(["station_id", "start", "end"])
    w_cond.writerow(["station_id", "start", "end", "condition"])
    w_alarm.writerow(["alarm_id", "station_id", "start", "end", "condition"])
    w_round.writerow(["round_id", "shift_id", "station_id",
                      "scope_start", "scope_end", "probability"])
    w_seg.writerow(["segment_id", "round_id", "station_id", "start", "end"])
    w_rev.writerow(["segment_id", "alarm_id", "reviewer_id", "verdict"])

    try:
        cell_idx = 0
        for k in range(NSHIFTS):
            ss, se = k * SHIFT, (k + 1) * SHIFT
            shid = f"SH{k:03d}"
            for w in range(NSTATIONS):
                st = f"S{w:02d}"
                rng = random.Random(seed + cell_idx * 7919)
                w_run.writerow([st, ss, se])
                # 3 个工况块
                c1 = ss + int(SHIFT * rng.uniform(0.2, 0.35))
                c2 = c1 + int(SHIFT * rng.uniform(0.3, 0.45))
                blocks = [(ss, c1, "正常工况"), (c1, c2, "异响工况"), (c2, se, "换型稀少")]
                for bs, be, cn in blocks:
                    w_cond.writerow([st, bs, be, cn])

                m = per_cell[cell_idx]
                cell_alarms = []
                for _ in range(m):
                    bs, be, cn = rng.choices(blocks, weights=[0.72, 0.20, 0.08], k=1)[0]
                    a_s = rng.uniform(bs, max(bs + 1, be - 1))
                    # 压测夹具也要量级合理: 单条报警 1-8 秒, 百万条总时长不超过
                    # 各工位生产时间总量的量级 (行规模才是本基准的考察目标)
                    d = rng.uniform(1, 8)
                    a_e = min(be, a_s + d)
                    alarm_global += 1
                    aid = f"A{alarm_global:08d}"
                    w_alarm.writerow([aid, st, int(a_s), int(a_e), cn])
                    cell_alarms.append((aid, a_s, a_e))

                # 成串相邻记录 -> 候选块
                cell_alarms.sort(key=lambda x: x[1])
                chunks = [cell_alarms[i:i + CHUNK]
                          for i in range(0, len(cell_alarms), CHUNK)]
                k_seg = min(seg_counts[cell_idx], len(chunks))
                chosen = rng.sample(range(len(chunks)), k_seg) if k_seg else []
                p_cell = k_seg / len(chunks) if chunks else 0.0
                rid = f"R{cell_idx:05d}"
                w_round.writerow([rid, shid, st, ss, se, f"{p_cell:.6f}"])
                for ci in sorted(chosen):
                    ch = chunks[ci]
                    seg_global += 1
                    sg = f"G{seg_global:06d}"
                    cs = max(ss, int(ch[0][1]) - 2)
                    ce = min(se, int(ch[-1][2]) + 2)
                    w_seg.writerow([sg, rid, st, cs, ce])
                    # 复核: 75% 单人, 25% 双人
                    for aid, _as, _ae in ch:
                        rv1 = REVIEWER_POOL[rng.randrange(len(REVIEWER_POOL))]
                        v1 = 1 if rng.random() < 0.16 else 0
                        w_rev.writerow([sg, aid, rv1, v1]); review_rows += 1
                        if rng.random() < 0.25:
                            rv2 = rng.choice([rv for rv in REVIEWER_POOL if rv != rv1])
                            v2 = 1 if rng.random() < 0.16 else 0
                            w_rev.writerow([sg, aid, rv2, v2]); review_rows += 1
                cell_idx += 1
    finally:
        for fh in (f_run, f_cond, f_alarm, f_round, f_seg, f_rev):
            fh.close()

    config = {"paths": paths, "n_alarms": alarm_global,
              "n_segments": seg_global, "n_review_rows": review_rows}
    with open(os.path.join(outdir, "config.json"), "w", encoding="utf-8") as fh:
        json.dump(config, fh, ensure_ascii=False, indent=2)
    return config


def _ru_maxrss_to_mib(raw: int) -> float:
    # macOS/Darwin 的 ru_maxrss 单位是字节; Linux 是 KiB。
    if sys.platform == "darwin":
        return raw / (1024 * 1024)
    return raw / 1024.0


def run_bench(outdir: str, n_alarms: int = 1_000_000, n_segments: int = 20_000,
              seed: int = 20261212, regenerate: bool = True) -> Dict[str, Any]:
    data_dir = os.path.join(outdir, "data")
    config_path = os.path.join(data_dir, "config.json")
    if regenerate or not os.path.exists(config_path):
        t0 = time.perf_counter()
        config = generate_large(data_dir, n_alarms, n_segments, seed)
        gen_seconds = time.perf_counter() - t0
    else:
        with open(config_path, encoding="utf-8") as fh:
            config = json.load(fh)
        gen_seconds = None

    report_dir = os.path.join(outdir, "report")
    os.makedirs(report_dir, exist_ok=True)
    # 以独立子进程跑真正的工具入口 (与 QC 手工执行的命令一致),
    # 用子进程 rusage 测量分析进程的峰值常驻内存, 不与数据生成阶段混在一起。
    t0 = time.perf_counter()
    proc = subprocess.run(
        [sys.executable, "-m", "falseaudit", "analyze",
         "--config", config_path, "--out", report_dir],
        cwd=REPO_ROOT, capture_output=True, text=True, timeout=600)
    analyze_seconds = time.perf_counter() - t0
    if proc.returncode != 0:
        raise RuntimeError(f"分析子进程失败 (exit {proc.returncode}):\n{proc.stderr[-4000:]}")

    peak_mib = _ru_maxrss_to_mib(resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss)

    with open(os.path.join(report_dir, "report.json"), encoding="utf-8") as fh:
        report = json.load(fh)

    result = {
        "n_alarms": config["n_alarms"],
        "n_segments": config["n_segments"],
        "n_review_rows": config["n_review_rows"],
        "generate_seconds": round(gen_seconds, 2) if gen_seconds is not None else None,
        "analyze_seconds": round(analyze_seconds, 2),
        "analysis_peak_rss_mib": round(peak_mib, 1),
        "process_peak_rss_mib": round(peak_mib, 1),
        "memory_measurement": "RUSAGE_CHILDREN.ru_maxrss of the `python3 -m falseaudit analyze` subprocess",
        "memory_budget_mib": 128,
        "memory_pass": peak_mib <= 128.0,
        "cli_stdout": proc.stdout.strip().splitlines()[-3:],
        "line_false_time_rate": report["line"]["false_time_rate"],
        "line_false_duration_hat_seconds": report["line"]["false_duration_hat_seconds"],
        "line_ci95": report["line"]["false_time_rate_ci95"],
        "counts": report["meta"]["input_counts"],
        "warnings": report["meta"]["warnings"][:5],
    }
    with open(os.path.join(outdir, "bench_result.json"), "w", encoding="utf-8") as fh:
        json.dump(result, fh, ensure_ascii=False, indent=2)
    return result


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="百万报警/两万抽查段规模与内存基准")
    ap.add_argument("--out", default=os.path.join("tmp", "bench"))
    ap.add_argument("--alarms", type=int, default=1_000_000)
    ap.add_argument("--segments", type=int, default=20_000)
    ap.add_argument("--seed", type=int, default=20261212)
    ap.add_argument("--reuse", action="store_true", help="复用已生成的数据")
    args = ap.parse_args(argv)
    result = run_bench(args.out, args.alarms, args.segments, args.seed,
                       regenerate=not args.reuse)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    print("MEMORY GATE:", "PASS (<=128 MiB)" if result["memory_pass"] else "FAIL")
    return 0 if result["memory_pass"] else 1


if __name__ == "__main__":
    sys.exit(main())
