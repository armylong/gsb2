"""一千次已知真值模拟抽查的验收脚本。

每次重复: 生成一个全新的车间世界 (含偏重抽查、跨轮重叠、双人分歧、稀少
工况) -> 走与真实使用完全相同的 analyze_tables 引擎 -> 比较点估计与真值、
检查标称 95% 区间是否覆盖真值。

硬性验收 (题目要求):
  * 1000 次平均估计与真值相差 <= 0.5 个百分点;
  * 标称 95% 区间的覆盖率落在 [0.92, 0.98]。

用法:
    python3 -m falseaudit.mc                 # 1000 次, 结果写 report/mc_1000.json
    python3 -m falseaudit.mc --reps 200 --seed 1
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from typing import Any, Dict, List

from .engine import analyze_tables
from .simulate import TABLE_NAMES, generate_world

GATE_BIAS_PP = 0.5
GATE_COV_LOW = 0.92
GATE_COV_HIGH = 0.98


def run_mc(reps: int = 1000, seed_base: int = 71129, confidence: float = 0.95,
           verbose: bool = True) -> Dict[str, Any]:
    records: List[Dict[str, Any]] = []
    t_start = time.perf_counter()
    for rep in range(reps):
        world = generate_world(seed=seed_base + rep)
        tables = {name: world["tables"][name] for name in TABLE_NAMES}
        rep_report = analyze_tables(tables, confidence=confidence)
        line = rep_report["line"]
        truth = world["truth"]

        est_t = line["false_time_rate"]
        ci_t = line["false_time_rate_ci95"]
        est_c = line["alarm_false_rate"]
        ci_c = line["alarm_false_rate_ci95"]

        rec = {
            "rep": rep,
            "seed": seed_base + rep,
            "R_time_true": truth["R_time"],
            "R_time_hat": est_t,
            "R_count_true": truth["R_count"],
            "R_count_hat": est_c,
            "naive_review_rate": truth["naive_review_judgment_rate"],
            "n_alarms": truth["alarm_count"],
            "n_segments": line["segment_count"],
            "n_reviewed_alarms": line["reviewed_alarm_count"],
            "dispute_alarms": line["dispute_alarm_count"],
            "coverage_gap_cells": len(rep_report["coverage_gaps"]),
            "time_ci_covers": bool(ci_t and ci_t["low"] <= truth["R_time"] <= ci_t["high"]),
            "count_ci_covers": bool(ci_c and ci_c["low"] <= truth["R_count"] <= ci_c["high"]),
            "time_ci_width_pp": (ci_t["high"] - ci_t["low"]) * 100 if ci_t else None,
        }
        records.append(rec)
        if verbose and (rep + 1) % 100 == 0:
            print(f"  mc progress {rep + 1}/{reps}  elapsed {time.perf_counter() - t_start:.1f}s",
                  flush=True)

    mean_true_t = sum(r["R_time_true"] for r in records) / reps
    mean_hat_t = sum(r["R_time_hat"] for r in records) / reps
    bias_t_pp = (mean_hat_t - mean_true_t) * 100
    cov_t = sum(1 for r in records if r["time_ci_covers"]) / reps
    mean_true_c = sum(r["R_count_true"] for r in records) / reps
    mean_hat_c = sum(r["R_count_hat"] for r in records) / reps
    bias_c_pp = (mean_hat_c - mean_true_c) * 100
    cov_c = sum(1 for r in records if r["count_ci_covers"]) / reps
    mean_naive = sum(r["naive_review_rate"] for r in records) / reps
    mean_gap_cells = sum(r["coverage_gap_cells"] for r in records) / reps
    mean_disputes = sum(r["dispute_alarms"] for r in records) / reps
    mean_width_pp = sum(r["time_ci_width_pp"] for r in records if r["time_ci_width_pp"] is not None) / reps

    bias_pass = abs(bias_t_pp) <= GATE_BIAS_PP
    cov_pass = GATE_COV_LOW <= cov_t <= GATE_COV_HIGH
    # 报警条数口径同样报告并要求达标 (更严格的内部一致性)
    count_bias_pass = abs(bias_c_pp) <= GATE_BIAS_PP
    count_cov_pass = GATE_COV_LOW <= cov_c <= GATE_COV_HIGH
    passed = bias_pass and cov_pass and count_bias_pass and count_cov_pass

    summary = {
        "reps": reps,
        "seed_base": seed_base,
        "confidence": confidence,
        "elapsed_seconds": round(time.perf_counter() - t_start, 2),
        "primary_metric": "false_time_rate = weighted false-alarm duration / production seconds",
        "time_rate": {
            "mean_true": mean_true_t,
            "mean_estimate": mean_hat_t,
            "bias_pp": round(bias_t_pp, 4),
            "abs_bias_pp": round(abs(bias_t_pp), 4),
            "ci95_coverage": round(cov_t, 4),
            "mean_ci_width_pp": round(mean_width_pp, 4),
            "gate_bias_le_0.5pp": bias_pass,
            "gate_coverage_in_[0.92,0.98]": cov_pass,
        },
        "alarm_count_rate": {
            "mean_true": mean_true_c,
            "mean_estimate": mean_hat_c,
            "bias_pp": round(bias_c_pp, 4),
            "abs_bias_pp": round(abs(bias_c_pp), 4),
            "ci95_coverage": round(cov_c, 4),
            "gate_bias_le_0.5pp": count_bias_pass,
            "gate_coverage_in_[0.92,0.98]": count_cov_pass,
        },
        "naive_pooled_review_judgment_rate": round(mean_naive, 4),
        "naive_vs_true_alarm_rate_gap_pp": round((mean_naive - mean_true_c) * 100, 3),
        "avg_coverage_gap_cells_per_rep": round(mean_gap_cells, 2),
        "avg_dispute_alarms_per_rep": round(mean_disputes, 2),
        "gates": {
            "bias_pass": bias_pass,
            "coverage_pass": cov_pass,
            "count_bias_pass": count_bias_pass,
            "count_coverage_pass": count_cov_pass,
            "all_pass": passed,
        },
        "records": records,
    }
    return summary


def main(argv: List[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="1000 次已知真值模拟抽查验收")
    ap.add_argument("--reps", type=int, default=1000)
    ap.add_argument("--seed", type=int, default=71129)
    ap.add_argument("--confidence", type=float, default=0.95)
    ap.add_argument("--out", default=os.path.join("report", "mc_1000.json"))
    args = ap.parse_args(argv)

    print(f"[falseaudit.mc] running {args.reps} Monte Carlo surveys (seed_base={args.seed}) ...")
    summary = run_mc(args.reps, args.seed, args.confidence)
    t = summary["time_rate"]; c = summary["alarm_count_rate"]; g = summary["gates"]
    print("-" * 72)
    print(f"误报时长率: 真值均值 {t['mean_true']*100:.3f}%  估计均值 {t['mean_estimate']*100:.3f}%  "
          f"偏差 {t['bias_pp']:+.3f} pp  (门槛 |偏差|<=0.5: {'PASS' if t['gate_bias_le_0.5pp'] else 'FAIL'})")
    print(f"  95% 区间覆盖率 {t['ci95_coverage']*100:.1f}%  (门槛 92%-98%: "
          f"{'PASS' if t['gate_coverage_in_[0.92,0.98]'] else 'FAIL'})  "
          f"平均区间宽 {t['mean_ci_width_pp']:.3f} pp")
    print(f"报警误报率: 偏差 {c['bias_pp']:+.3f} pp  覆盖率 {c['ci95_coverage']*100:.1f}%  "
          f"(bias {'PASS' if c['gate_bias_le_0.5pp'] else 'FAIL'}, "
          f"coverage {'PASS' if c['gate_coverage_in_[0.92,0.98]'] else 'FAIL'})")
    print(f"朴素等权复核报告率 {summary['naive_pooled_review_judgment_rate']*100:.2f}% "
          f" vs 真实报警误报率 {c['mean_true']*100:.2f}% "
          f"(偏重抽查造成 +{summary['naive_vs_true_alarm_rate_gap_pp']:.1f} pp 假象)")
    print(f"平均每轮未覆盖工况单元格 {summary['avg_coverage_gap_cells_per_rep']} 个, "
          f"分歧报警 {summary['avg_dispute_alarms_per_rep']} 条")
    print(f"耗时 {summary['elapsed_seconds']}s")
    print("-" * 72)

    if args.out:
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        with open(args.out, "w", encoding="utf-8") as fh:
            json.dump(summary, fh, ensure_ascii=False, indent=2, allow_nan=False)
        print(f"结果已写入 {args.out}")
    print("总体验收:", "PASS" if g["all_pass"] else "FAIL")
    return 0 if g["all_pass"] else 1


if __name__ == "__main__":
    sys.exit(main())
