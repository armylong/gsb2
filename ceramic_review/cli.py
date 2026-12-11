"""命令行入口：生成演示数据、分批录入、出报告、校准校验、自检与内存基准。

常用命令（在仓库根目录）::

    python3 -m ceramic_review demo --out tmp/demo
    python3 -m ceramic_review generate --out tmp/data --pieces 20000
    python3 -m ceramic_review ingest --judgments tmp/data/judgments/*.csv \\
        --manual tmp/data/manual_review.csv --state tmp/state.json
    python3 -m ceramic_review report --state tmp/state.json \\
        --composition tmp/data/composition.csv --plan tmp/data/sampling_plan.csv \\
        --calibration tmp/demo/calibration/calibration_model.json --out tmp/report
    python3 -m ceramic_review calibrate --out tmp/calib
    python3 -m ceramic_review verify
    python3 -m ceramic_review bench-memory --pieces 1000000
"""

from __future__ import annotations

import argparse
import csv
import json
import sys
import datetime as _dt
from pathlib import Path
from typing import Sequence

from . import __version__
from .accum import Accumulator, discover_and_accumulate
from .analysis import run_analysis
from .calibrate import audit_depth_study, fit_calibration, validate_model
from .io import discover_stations, read_composition
from .labels import LabelVocab
from .report import write_all_reports
from .sampling import SamplingDesign
from .synthetic import (
    WorldProfile,
    write_demo_bundle,
    write_scale_bundle,
    make_calibration_scenarios,
    COMPOSITION_Q,
    BLIND_STATION,
    BLIND_COLOR,
)
from .verification import (
    baseline_comparison_md,
    calibration_monte_carlo,
    label_symmetry_check,
    memory_benchmark,
    profile_truth_gate,
    run_review_pipeline,
    truth_gate_on_bundle,
    write_paired_detail,
)


def _utf8_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
        except Exception:
            pass


def _now() -> str:
    return _dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _print_json(obj) -> None:
    print(json.dumps(obj, ensure_ascii=False, indent=2, default=str))


# ---------------------------------------------------------------------- #
# 子命令
# ---------------------------------------------------------------------- #
def cmd_generate(args: argparse.Namespace) -> int:
    out = Path(args.out)
    if args.scale:
        meta = write_scale_bundle(out / "bundle", n_pieces=args.pieces or 1_000_000,
                                  n_stations=args.stations, shards=args.shards, seed=args.seed)
    else:
        meta = write_demo_bundle(out / "bundle", n_pieces=args.pieces,
                                 n_stations=args.stations, shards=args.shards, seed=args.seed)
    print(f"已生成演示输入包: {meta['outdir']}")
    print(f"  判片分片 {len(meta['judgment_files'])} 个，片数 {meta['n_pieces']:,}，检台 {meta['n_stations']} 台")
    print(f"  构成: {meta['composition']}")
    print(f"  人工复核: {meta['manual']}")
    print(f"  抽查方案: {meta['plan']}")
    if meta.get("ground_truth"):
        print(f"  真值对照（仅用于核验，复核程序不读取）: {meta['ground_truth']}")
    return 0


def cmd_ingest(args: argparse.Namespace) -> int:
    state_path = Path(args.state)
    vocab = LabelVocab.default()
    if state_path.exists():
        acc = Accumulator.load_state(state_path, vocab=vocab)
        print(f"载入已有状态: {state_path}（已含 {acc.total_pieces:,} 片、{len(acc.audit)} 条复核）")
        if args.manual:
            acc.attach_manual(args.manual)
        acc.ingest_paths(args.judgments)
    else:
        stations = args.stations or discover_stations(args.judgments)
        print(f"发现检台 {len(stations)} 台: {', '.join(stations)}")
        acc = discover_and_accumulate(args.judgments, vocab=vocab,
                                      manual=args.manual, stations=stations)
    acc.save_state(state_path)
    summary = {
        "state": str(state_path),
        "total_pieces": acc.total_pieces,
        "stations": acc.stations,
        "colors": acc.colors,
        "audit_records": len(acc.audit),
        "batch_counts": dict(acc.batch_counts),
        "manual_unmatched_total": getattr(acc, "_manual_unmatched_total", 0),
    }
    _print_json(summary)
    return 0


def cmd_report(args: argparse.Namespace) -> int:
    acc = Accumulator.load_state(args.state)
    comp = read_composition(args.composition)
    design = SamplingDesign.from_file(args.plan) if args.plan else SamplingDesign()
    calib = None
    if args.calibration:
        calib = CalibrationModel_load(args.calibration)
    result = run_analysis(acc, comp, design, calib=calib,
                         bootstrap_reps=args.bootstrap, seed=args.seed)
    out = Path(args.out)
    paths = write_all_reports(result, out, generated_at=_now())
    paths["paired_detail"] = write_paired_detail(acc, out / "paired_review.csv")
    print(f"报告已写出: {out / 'report.md'}")
    print(f"JSON: {out / 'report.json'}")
    for key in ("pair", "station", "color", "audit", "concentration", "station_focus"):
        if key in paths:
            print(f"  明细表 {paths[key]}")
    print(f"  配对明细 {paths['paired_detail']}")
    for w in result.warnings:
        print(f"[提示] {w}")
    return 0


def CalibrationModel_load(path):
    from .calibrate import CalibrationModel
    return CalibrationModel.load(path)


def cmd_review(args: argparse.Namespace) -> int:
    out = Path(args.out)
    calib = CalibrationModel_load(args.calibration) if args.calibration else None
    baseline_md = None
    extra = None
    if args.bundle:
        bundle = Path(args.bundle)
        acc, result, paths = run_review_pipeline(
            bundle, out, calibration=calib, bootstrap_reps=args.bootstrap,
            seed=args.seed, generated_at=_now(),
        )
        meta_path = bundle / "bundle_meta.json"
        if args.baseline and meta_path.exists():
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            baseline_md = baseline_comparison_md(acc, meta.get("baseline_files", []))
            write_all_reports(result, out, baseline_md=baseline_md, generated_at=_now())
        if calib is not None and (bundle / "ground_truth.csv").exists():
            gate = truth_gate_on_bundle(bundle, calib)
            extra = {"truth_gate": gate}
            write_all_reports(result, out, baseline_md=baseline_md,
                              extra_json=extra, generated_at=_now())
            print(f"全量真值对照: 最大 q 标准化漏报误差 {gate['max_abs_error']*100:.2f} pp "
                  f"-> {'通过(≤2pp)' if gate['gate_pass'] else '未通过'}")
    else:
        acc, result, paths = run_review_pipeline(
            args.judgments, out, manual=args.manual, composition=args.composition,
            plan=args.plan, calibration=calib, bootstrap_reps=args.bootstrap,
            seed=args.seed, generated_at=_now(),
        )
        if args.baseline:
            baseline_md = baseline_comparison_md(acc, args.baseline)
            write_all_reports(result, out, baseline_md=baseline_md, generated_at=_now())
    print(f"报告已写出: {out / 'report.md'}")
    print(_headline_text(result))
    return 0


def _headline_text(result) -> str:
    h = result.headline
    worst = h.get("worst_station")
    lines = ["", "== 复核结论摘要 =="]
    if worst:
        lines.append(
            f"最不准检台: {worst['station']}，本批加权漏报率 "
            f"{(worst.get('miss_rate_weighted_batch') or 0) * 100:.2f}%"
            + (f"，校准标准化(q) {(worst.get('miss_rate_calibrated_q') or 0) * 100:.2f}%"
               if worst.get("miss_rate_calibrated_q") is not None else "")
        )
    if h.get("station_focus_top"):
        f0 = h["station_focus_top"][0]
        lines.append(f"分歧最集中: {f0['station']} 集中在 {f0['top_color']} "
                     f"（占其分歧 {f0['top_color_share']*100:.1f}%）")
    lines.append("颜色状态: " + "；".join(
        f"{c}={next(r['agreement_status_label'] for r in result.color_rows if r['color'] == c)}"
        for c in [r["color"] for r in result.color_rows]
    ))
    return "\n".join(lines)


def _write_cases_csv(path: Path, rows, fields) -> None:
    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow(r)


def cmd_calibrate(args: argparse.Namespace) -> int:
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    profile = WorldProfile.make(n_stations=args.stations, seed=args.seed)
    train, val = make_calibration_scenarios(
        profile, seed=args.seed + 500,
        train_high_n=args.train_n, train_low_n=args.low_n, val_n=args.val_n,
    )
    model = fit_calibration(train, prior_kappa=args.prior_kappa)
    validation = validate_model(model, val)
    validation["train_scenarios"] = [s.name for s in train]
    model.save(out / "calibration_model.json")
    _write_cases_csv(out / "calibration_validation.csv", validation["cases"],
                     ["scenario", "station", "true_mr", "pred_mr", "abs_error"])
    blind_s = profile.stations.index(BLIND_STATION)
    blind_c = profile.colors.index(BLIND_COLOR)
    true_blind_mr = 1.0 - profile.cell_se(blind_s, blind_c)
    depth = (
        audit_depth_study(0.08, seed=args.seed + 9)
        + audit_depth_study(true_blind_mr, seed=args.seed + 28)
    )
    depth_blind = [r for r in depth if abs(r["true_miss_rate"] - true_blind_mr) < 1e-9]
    _write_cases_csv(out / "audit_depth_uncertainty.csv", depth,
                     ["reviewed_confirmed_defects", "true_miss_rate", "expected_misses",
                      "median_ci_width", "median_ci_low", "median_ci_high",
                      "expected_count_ci_low", "expected_count_ci_high", "coverage"])
    report_md = _render_calibration_md(validation, depth_blind, true_blind_mr)
    (out / "calibration_report.md").write_text(report_md, encoding="utf-8")
    (out / "calibration_validation.json").write_text(
        json.dumps(validation, ensure_ascii=False, indent=2), encoding="utf-8")
    print(report_md)
    print(f"校准产物目录: {out}")
    return 0 if validation["gate_two_pp_pass"] else 1


def _render_calibration_md(validation: dict, depth: list[dict], true_blind_mr: float) -> str:
    L = ["# 已知真值场景校准报告\n",
         f"训练场景：{', '.join(validation.get('train_scenarios', []))}",
         f"验证案例数：{validation['n_cases']}（独立种子生成，不参与拟合）",
         f"最大绝对误差：**{validation['max_abs_error']*100:.2f} 个百分点**；"
         f"MAE：{validation['mae']*100:.2f} 个百分点",
         f"2 个百分点门槛：**{'通过' if validation['gate_two_pp_pass'] else '未通过'}**\n",
         "## 抽查数量不足的不确定性（焦点盲区台×难色，真实漏报率 "
         f"{true_blind_mr:.1%}）\n",
         "| 已确认缺陷数 | 95%区间中位宽度 | 期望计数区间 |",
         "|---:|---:|---|"]
    for r in depth:
        L.append(f"| {r['reviewed_confirmed_defects']} | {r['median_ci_width']*100:.2f} pp "
                 f"| [{r['expected_count_ci_low']*100:.1f}%, {r['expected_count_ci_high']*100:.1f}%] |")
    L.append("")
    return "\n".join(L)


def cmd_demo(args: argparse.Namespace) -> int:
    out = Path(args.out)
    bundle_dir = out / "bundle"
    calib_dir = out / "calibration"
    review_dir = out / "review"
    profile = WorldProfile.make(n_stations=args.stations, seed=args.seed)
    print(f"[1/4] 生成故事化演示包（{args.pieces:,} 片 × {args.stations} 台，{args.shards} 分片）...")
    meta = write_demo_bundle(bundle_dir, n_pieces=args.pieces, n_stations=args.stations,
                             shards=args.shards, seed=args.seed, profile=profile)
    print(f"      -> {bundle_dir}")
    print("[2/4] 在高/低色差比例已知真值场景上拟合校准模型并做 2pp 校验...")
    train, val = make_calibration_scenarios(profile, seed=args.seed + 500, val_n=160_000)
    model = fit_calibration(train)
    validation = validate_model(model, val)
    validation["train_scenarios"] = [s.name for s in train]
    calib_dir.mkdir(parents=True, exist_ok=True)
    model.save(calib_dir / "calibration_model.json")
    _write_cases_csv(calib_dir / "calibration_validation.csv", validation["cases"],
                     ["scenario", "station", "true_mr", "pred_mr", "abs_error"])
    blind_s = profile.stations.index(BLIND_STATION)
    blind_c = profile.colors.index(BLIND_COLOR)
    blind_mr = 1.0 - profile.cell_se(blind_s, blind_c)
    depth = (
        audit_depth_study(0.08, seed=args.seed + 9)
        + audit_depth_study(blind_mr, seed=args.seed + 28)
    )
    depth_blind = [r for r in depth if abs(r["true_miss_rate"] - blind_mr) < 1e-9]
    _write_cases_csv(calib_dir / "audit_depth_uncertainty.csv", depth,
                     ["reviewed_confirmed_defects", "true_miss_rate", "expected_misses",
                      "median_ci_width", "median_ci_low", "median_ci_high",
                      "expected_count_ci_low", "expected_count_ci_high", "coverage"])
    (calib_dir / "calibration_report.md").write_text(
        _render_calibration_md(validation, depth_blind, blind_mr),
        encoding="utf-8")
    print(f"      校准最大误差 {validation['max_abs_error']*100:.2f} pp，"
          f"门槛 {'通过' if validation['gate_two_pp_pass'] else '未通过'}")
    print("[3/4] 流式复核 + 加权估计 + 报告...")
    acc, result, paths = run_review_pipeline(
        bundle_dir, review_dir, calibration=model,
        bootstrap_reps=args.bootstrap, seed=args.seed + 1, generated_at=_now(),
        write_detail=True,
    )
    baseline_md = baseline_comparison_md(acc, meta.get("baseline_files", []))
    # 硬门槛：校准模型在原始生产构成上对机制真值的 q 标准化漏报误差 ≤ 2pp
    prod_gate = profile_truth_gate(profile, model, dict(COMPOSITION_Q))
    write_all_reports(
        result, review_dir, calibration_validation=validation, depth_rows=depth,
        baseline_md=baseline_md, truth_gate=prod_gate, generated_at=_now(),
    )
    print("[4/4] 原始生产分布真值对照（2pp 门槛）...")
    print(f"      校准预测 vs 已知机制真值（q 标准化，{len(prod_gate['rows'])} 台）："
          f"最大误差 {prod_gate['max_abs_error']*100:.2f} pp -> "
          f"{'通过(≤2pp)' if prod_gate['gate_pass'] else '未通过'}")
    print(_headline_text(result))
    print(f"\n全部产物在: {out.resolve()}")
    print(f"  主报告: {review_dir / 'report.md'}")
    print(f"  校准报告: {calib_dir / 'calibration_report.md'}")
    ok = validation["gate_two_pp_pass"] and prod_gate["gate_pass"]
    print("DEMO_OK" if ok else "DEMO_GATE_FAILED")
    return 0 if ok else 1


def cmd_verify(args: argparse.Namespace) -> int:
    root = Path(args.workdir or "tmp/verify")
    root.mkdir(parents=True, exist_ok=True)
    report_lines = ["# ceramic_review 自检报告\n", f"时间: {_now()}\n"]
    all_ok = True

    print("[verify] 标签重命名/列顺序不变量...")
    sym = label_symmetry_check(root / "symmetry")
    report_lines.append(
        f"## 标签不变量\n- 对齐比较 {sym['checks']} 个数值；最大差异 {sym['max_numeric_diff']:.3e}；"
        f"结论: **{'通过' if sym['pass'] else '失败'}**\n")
    all_ok = all_ok and sym["pass"]
    print(f"  max_diff={sym['max_numeric_diff']:.2e} pass={sym['pass']}")

    print(f"[verify] 校准 2pp 蒙特卡洛（{args.rounds} 个随机世界）...")
    mc = calibration_monte_carlo(
        rounds=args.rounds,
        train_high_n=args.train_n, train_low_n=args.low_n, val_n=args.val_n,
    )
    for r in mc["rounds"]:
        print(f"  round {r['round']}: 机制真值最大误差 {r['parametric_max_abs_error']*100:.2f} pp "
              f"pass={r['parametric_gate_pass']}；经验场景最大误差 "
              f"{r['empirical_max_abs_error']*100:.2f} pp")
    report_lines.append(
        f"## 校准 2pp 门槛\n- {len(mc['rounds'])} 个随机世界，对机制真值（原始构成 q）"
        f"总体最大误差 **{mc['overall_max_abs_error']*100:.2f} pp**；"
        f"结论: **{'通过' if mc['gate_pass'] else '失败'}**\n"
        f"- 独立经验验证场景最大误差 {mc['overall_empirical_max_abs_error']*100:.2f} pp"
        f"（低比例场景含真值抽样噪声，仅作参考）\n")
    all_ok = all_ok and mc["gate_pass"]

    print("[verify] 端到端小演示包 + 生产分布真值门槛...")
    bundle = root / "e2e_bundle"
    profile = WorldProfile.make(n_stations=20, seed=31337)
    write_demo_bundle(bundle, n_pieces=args.e2e_pieces, shards=3, seed=31337,
                      profile=profile, include_baseline=True)
    # 跑一遍完整复核流水线，确认端到端无异常
    run_review_pipeline(bundle, root / "e2e_review", calibration=None,
                        bootstrap_reps=40, write_detail=True)
    train, val = make_calibration_scenarios(profile, seed=424242,
                                           train_high_n=30_000, train_low_n=80_000, val_n=50_000)
    model = fit_calibration(train)
    v = validate_model(model, val)
    gate = profile_truth_gate(profile, model, dict(COMPOSITION_Q))
    report_lines.append(
        f"## 端到端（{args.e2e_pieces:,} 片演示包）\n"
        f"- 独立经验验证场景最大误差 {v['max_abs_error']*100:.2f} pp"
        f"（经验门槛={v['gate_two_pp_pass']}，低比例场景含抽样噪声）\n"
        f"- 原始生产构成 q 标准化预测 vs 机制真值最大误差 {gate['max_abs_error']*100:.2f} pp"
        f"（2pp 门槛通过={gate['gate_pass']}）\n")
    all_ok = all_ok and gate["gate_pass"]

    (root / "verify_report.md").write_text("\n".join(report_lines), encoding="utf-8")
    (root / "verify_result.json").write_text(json.dumps(
        {"symmetry": sym, "monte_carlo": mc, "e2e_validation": v, "profile_truth_gate": gate,
         "all_pass": all_ok}, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
    print("\n".join(report_lines))
    print("VERIFY_PASS" if all_ok else "VERIFY_FAIL")
    return 0 if all_ok else 1


def cmd_bench_memory(args: argparse.Namespace) -> int:
    bench = memory_benchmark(
        outdir=args.out, n_pieces=args.pieces, n_stations=args.stations,
        shards=args.shards, seed=args.seed, bootstrap_reps=args.bootstrap,
        generate=not args.skip_generate, budget_mb=args.budget_mb,
    )
    if not bench["budget_pass"]:
        print(f"内存预算未通过: 峰值 RSS {bench['peak_rss_mb']} MB > {args.budget_mb} MB", file=sys.stderr)
        return 2
    print(f"内存预算通过: 峰值 RSS {bench['peak_rss_mb']} MB <= {args.budget_mb} MB")
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="python3 -m ceramic_review",
        description="陶瓷色差多检台复核程序：配对同意、抽查加权漏报、颜色集中度、校准与内存基准",
    )
    p.add_argument("--version", action="version", version=f"ceramic_review {__version__}")
    sub = p.add_subparsers(dest="command", required=True)

    sp = sub.add_parser("generate", help="生成演示输入包")
    sp.add_argument("--out", default="tmp/demo_data")
    sp.add_argument("--pieces", type=int, default=20_000)
    sp.add_argument("--stations", type=int, default=20)
    sp.add_argument("--shards", type=int, default=4)
    sp.add_argument("--seed", type=int, default=20261212)
    sp.add_argument("--scale", action="store_true", help="生成百万片规模包")
    sp.set_defaults(func=cmd_generate)

    sp = sub.add_parser("ingest", help="流式录入判片到状态文件（支持分批续录）")
    sp.add_argument("--judgments", nargs="+", required=True)
    sp.add_argument("--state", required=True)
    sp.add_argument("--manual")
    sp.add_argument("--stations", nargs="+", help="显式检台顺序；缺省自动发现")
    sp.set_defaults(func=cmd_ingest)

    sp = sub.add_parser("report", help="从状态文件生成报告")
    sp.add_argument("--state", required=True)
    sp.add_argument("--composition", required=True)
    sp.add_argument("--plan")
    sp.add_argument("--calibration")
    sp.add_argument("--out", required=True)
    sp.add_argument("--bootstrap", type=int, default=400)
    sp.add_argument("--seed", type=int, default=20261212)
    sp.set_defaults(func=cmd_report)

    sp = sub.add_parser("review", help="一次性录入并出报告")
    sp.add_argument("--bundle", help="演示包目录（含 judgments/manual/composition/plan）")
    sp.add_argument("--judgments", nargs="+")
    sp.add_argument("--manual")
    sp.add_argument("--composition")
    sp.add_argument("--plan")
    sp.add_argument("--baseline", nargs="+", help="旧批次判片（可选，新旧对照）")
    sp.add_argument("--calibration")
    sp.add_argument("--out", required=True)
    sp.add_argument("--bootstrap", type=int, default=400)
    sp.add_argument("--seed", type=int, default=20261212)
    sp.set_defaults(func=cmd_review)

    sp = sub.add_parser("calibrate", help="已知真值高/低比例场景拟合与 2pp 校验")
    sp.add_argument("--out", default="tmp/calibration")
    sp.add_argument("--seed", type=int, default=700)
    sp.add_argument("--stations", type=int, default=20)
    sp.add_argument("--train-n", type=int, default=90_000)
    sp.add_argument("--low-n", type=int, default=240_000)
    sp.add_argument("--val-n", type=int, default=200_000)
    sp.add_argument("--prior-kappa", type=float, default=12.0)
    sp.set_defaults(func=cmd_calibrate)

    sp = sub.add_parser("demo", help="一键生成故事数据+校准+复核+真值对照")
    sp.add_argument("--out", default="tmp/demo")
    sp.add_argument("--pieces", type=int, default=20_000)
    sp.add_argument("--stations", type=int, default=20)
    sp.add_argument("--shards", type=int, default=4)
    sp.add_argument("--seed", type=int, default=20261212)
    sp.add_argument("--bootstrap", type=int, default=400)
    sp.set_defaults(func=cmd_demo)

    sp = sub.add_parser("verify", help="运行不变量/2pp/端到端自检")
    sp.add_argument("--workdir", default="tmp/verify")
    sp.add_argument("--rounds", type=int, default=4)
    sp.add_argument("--e2e-pieces", type=int, default=6_000)
    sp.add_argument("--train-n", type=int, default=60_000)
    sp.add_argument("--low-n", type=int, default=160_000)
    sp.add_argument("--val-n", type=int, default=80_000)
    sp.set_defaults(func=cmd_verify)

    sp = sub.add_parser("bench-memory", help="百万片×二十台分批录入峰值内存基准")
    sp.add_argument("--out", default="tmp/bench_memory")
    sp.add_argument("--pieces", type=int, default=1_000_000)
    sp.add_argument("--stations", type=int, default=20)
    sp.add_argument("--shards", type=int, default=20)
    sp.add_argument("--seed", type=int, default=71145)
    sp.add_argument("--bootstrap", type=int, default=120)
    sp.add_argument("--budget-mb", type=float, default=160.0)
    sp.add_argument("--skip-generate", action="store_true")
    sp.set_defaults(func=cmd_bench_memory)
    return p


def main(argv: Sequence[str] | None = None) -> int:
    _utf8_stdio()
    parser = build_parser()
    args = parser.parse_args(argv)
    if not getattr(args, "func", None):
        parser.print_help()
        return 2
    try:
        return int(args.func(args))
    except (FileNotFoundError, ValueError, KeyError) as exc:
        print(f"错误: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
