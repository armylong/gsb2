"""端到端复核流水线与可重复的保证性检查。

这些函数既被命令行（``demo / verify / bench-memory``）调用，也被单元测试调用，
保证 README 里承诺的每条性质都有可执行证据：

* ``run_review_pipeline``：输入包 -> 引擎 -> 分析 -> 报告/明细；
* ``compute_true_standardized_mr``：用生成器留下的全量真值做第二次流式对照，
  检验校准预测与真实漏报率在原始构成权重下相差 ≤ 2 个百分点；
* ``label_symmetry_check``：整套颜色/检台标签重命名并打乱列顺序后，数值对齐一致；
* ``calibration_monte_carlo``：多组随机世界上的 2pp 门槛；
* ``memory_benchmark``：百万片 × 二十台分批录入的峰值内存实测。
"""

from __future__ import annotations

import json
import resource
import sys
import time
from pathlib import Path
from typing import Any, Sequence

from .accum import Accumulator, discover_and_accumulate
from .analysis import run_analysis, AnalysisResult
from .calibrate import (
    CalibrationModel,
    audit_depth_study,
    fit_calibration,
    validate_model,
)
from . import synthetic
from .io import (
    expand_paths,
    iter_wide_pieces,
    read_composition,
    read_manual,
)
from .labels import LabelVocab
from .report import write_all_reports
from .sampling import SamplingDesign


# ---------------------------------------------------------------------- #
# 报告流水线
# ---------------------------------------------------------------------- #
def load_composition_q(path: str | Path, colors: Sequence[str] | None = None) -> dict[str, float]:
    rows = read_composition(path)
    counts: dict[str, int] = {}
    for r in rows:
        counts[r.color] = counts.get(r.color, 0) + r.count
    total = sum(counts.values())
    if colors is None:
        return {c: counts.get(c, 0) / total for c in counts} if total else {}
    return {c: counts.get(c, 0) / total if total else 0.0 for c in colors}


def write_paired_detail(acc: Accumulator, path: str | Path, vocab: LabelVocab | None = None) -> Path:
    """导出人工复核片的逐台配对明细（一片一行，各台判断还原成 0/1）。"""
    vocab = vocab or LabelVocab.default()
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        header = ["piece_id", "color", "manual_truth", "review_class", "stratum"] + acc.stations
        import csv
        w = csv.writer(f)
        w.writerow(header)
        for a in acc.audit:
            color = acc.colors[a.color_idx]
            row = [a.pid, color, vocab.truth_word(a.truth),
                   "争议" if a.rclass == 1 else "普通", a.stratum or ""]
            for s in range(acc.S):
                code = a.decision_code(s)
                row.append("" if code is None else code)
            w.writerow(row)
    return path


def run_review_pipeline(
    bundle_or_judgments: str | Path | Sequence[str | Path],
    outdir: str | Path,
    *,
    manual: str | Path | None = None,
    composition: str | Path | None = None,
    plan: str | Path | None = None,
    calibration: CalibrationModel | str | Path | None = None,
    bootstrap_reps: int = 400,
    seed: int = 20261212,
    write_detail: bool = True,
    generated_at: str | None = None,
    extra_report: dict[str, Any] | None = None,
) -> tuple[Accumulator, AnalysisResult, dict[str, Path]]:
    """从输入路径跑完整复核并写报告，返回引擎、结果、产物路径。"""
    out = Path(outdir)
    out.mkdir(parents=True, exist_ok=True)
    vocab = LabelVocab.default()

    if isinstance(bundle_or_judgments, (str, Path)):
        bp = Path(bundle_or_judgments)
        if bp.is_dir() and (bp / "judgments").exists():
            judgment_paths = [str(p) for p in sorted((bp / "judgments").glob("*.csv"))]
            manual = manual or bp / "manual_review.csv"
            composition = composition or bp / "composition.csv"
            plan = plan or bp / "sampling_plan.csv"
        else:
            judgment_paths = [str(bp)]
    else:
        judgment_paths = [str(p) for p in bundle_or_judgments]

    calib_model = None
    if calibration is not None:
        calib_model = calibration if isinstance(calibration, CalibrationModel) else CalibrationModel.load(calibration)

    acc = discover_and_accumulate(judgment_paths, vocab=vocab, manual=manual)
    comp_rows = read_composition(composition) if composition else None
    design = SamplingDesign.from_file(plan, vocab) if plan else SamplingDesign()
    result = run_analysis(
        acc, comp_rows, design, calib=calib_model,
        bootstrap_reps=bootstrap_reps, seed=seed,
    )
    paths = write_all_reports(result, out, generated_at=generated_at, extra_json=extra_report)
    if write_detail:
        paths["paired_detail"] = write_paired_detail(acc, out / "paired_review.csv", vocab)
    return acc, result, paths


# ---------------------------------------------------------------------- #
# 全量真值对照（2pp 端到端证据）
# ---------------------------------------------------------------------- #
def compute_true_standardized_mr(
    judgment_paths: Sequence[str | Path],
    truth_path: str | Path,
    stations: Sequence[str],
    q: dict[str, float],
    vocab: LabelVocab | None = None,
) -> dict[str, Any]:
    """第二遍流式扫描判片，用全量真值计算 q 标准化的真实漏报率。"""
    vocab = vocab or LabelVocab.default()
    truth = read_manual(truth_path, vocab)  # 全量真值也用同一词表（0/1 可用）
    sidx = {s: i for i, s in enumerate(stations)}
    colors = list(q.keys())
    cidx = {c: i for i, c in enumerate(colors)}
    tp = [[0] * len(colors) for _ in stations]
    fn = [[0] * len(colors) for _ in stations]
    defect_pieces_by_color = [0] * len(colors)
    matched = 0
    for path in expand_paths(judgment_paths):
        for piece in iter_wide_pieces(path, vocab, sidx):
            rec = truth.get(piece.pid)
            if rec is None:
                continue
            matched += 1
            ci = cidx.get(piece.color)
            if ci is None:
                continue
            if rec.truth == 1:
                defect_pieces_by_color[ci] += 1
            for s, st in enumerate(stations):
                code = piece.codes[s]
                if code is None:
                    continue
                if rec.truth == 1:
                    if code == 1:
                        tp[s][ci] += 1
                    else:
                        fn[s][ci] += 1
    true_mr = {}
    for s, st in enumerate(stations):
        num = den = 0.0
        cell_detail = {}
        for ci, c in enumerate(colors):
            n_def = tp[s][ci] + fn[s][ci]
            if n_def == 0 or q.get(c, 0) == 0:
                continue
            mr_c = fn[s][ci] / n_def
            cell_detail[c] = mr_c
            num += q[c] * mr_c
            den += q[c]
        true_mr[st] = {"mr_q": num / den if den else None, "cells": cell_detail}
    return {"matched_pieces": matched, "true_mr": true_mr, "q": q,
            "colors": colors, "defect_pieces_by_color": defect_pieces_by_color}


def truth_gate_on_bundle(
    bundle: str | Path,
    model: CalibrationModel,
    *,
    threshold: float = 0.02,
) -> dict[str, Any]:
    """在演示包上比较校准预测（q 标准化）与全量真值，返回逐台误差与门槛。"""
    bundle = Path(bundle)
    meta = json.loads((bundle / "bundle_meta.json").read_text(encoding="utf-8"))
    stations = meta["profile"]["stations"]
    q = load_composition_q(bundle / "composition.csv", model.colors)
    truth_info = compute_true_standardized_mr(
        sorted((bundle / "judgments").glob("*.csv")),
        bundle / "ground_truth.csv", stations, q,
    )
    rows = []
    max_err = 0.0
    for st in stations:
        true_mr = truth_info["true_mr"][st]["mr_q"]
        pred_mr = model.predict_mr(st, q)
        if true_mr is None or pred_mr is None:
            continue
        err = abs(pred_mr - true_mr)
        max_err = max(max_err, err)
        rows.append({"station": st, "true_mr_q": true_mr, "pred_mr_q": pred_mr, "abs_error": err})
    return {
        "threshold": threshold,
        "max_abs_error": max_err,
        "gate_pass": max_err <= threshold + 1e-12,
        "matched_truth_pieces": truth_info["matched_pieces"],
        "rows": sorted(rows, key=lambda r: r["abs_error"], reverse=True),
    }


# ---------------------------------------------------------------------- #
# 新旧批次对照
# ---------------------------------------------------------------------- #
def baseline_comparison_md(main_acc: Accumulator, baseline_paths: Sequence[str | Path],
                           focus: tuple[str, str] = (synthetic.FOCUS_A, synthetic.FOCUS_B),
                           hard_color: str = synthetic.BLIND_COLOR) -> str:
    """生成“原先两台 vs 挑过一批”在焦点对与难色上的对照片段。"""
    bacc = Accumulator(main_acc.stations)
    bacc.ingest_paths(baseline_paths)
    i, j = main_acc.sidx[focus[0]], main_acc.sidx[focus[1]]
    # pairs 总是按 (小索引, 大索引) 规范化
    pi = main_acc.pair_index_lookup(i, j)
    lines = ["| 对照范围 | 原始正常批次 | 挑过的一批 |", "|---|---:|---:|"]

    def pair_agreement(acc: Accumulator, color: str | None):
        if color is None:
            cells = [0, 0, 0, 0]
            for ci in range(len(acc.colors)):
                cc = acc.pair_cell(ci, pi)
                for k in range(4):
                    cells[k] += cc[k]
        else:
            ci = acc.cidx.get(color)
            if ci is None:
                return None
            cells = acc.pair_cell(ci, pi)
        from .analysis import pair_metrics
        return pair_metrics(cells)

    for label, color in [("焦点两台整体一致率", None), (f"焦点两台在 `{hard_color}` 上一致率", hard_color)]:
        m_old = pair_agreement(bacc, color)
        m_new = pair_agreement(main_acc, color)
        if m_old is None or m_new is None or m_old["agreement"] is None:
            continue
        lines.append(
            f"| {label} | {m_old['agreement']:.2%}（分歧 {m_old['disagree_rate']:.2%}）"
            f" | {m_new['agreement']:.2%}（分歧 {m_new['disagree_rate']:.2%}） |"
        )
    lines.append("")
    lines.append(
        f"正常批次中 `{focus[1]}` 的颜色盲区几乎不暴露（`{hard_color}` 占原始构成仅 "
        f"{synthetic.COMPOSITION_Q[hard_color]:.0%} 且真色差稀有）；挑批把该色富集到 "
        f"{synthetic.PICK_MIX[hard_color]:.0%}，同一对检台的一致率明显下滑——"
        "这正是“原先意见几乎全一致、换批后一台显得特别不准”的统计解释。"
    )
    return "\n".join(lines) + "\n"


def profile_truth_gate(
    profile: "synthetic.WorldProfile",
    model: CalibrationModel,
    q: dict[str, float] | None = None,
    threshold: float = 0.02,
) -> dict[str, Any]:
    """用生成世界的**参数真值**（即已知真值机制）按原始构成 q 核对预测。

    这是需求 4“拟合后预计遗漏率与真实率相差不超过 2 个百分点”的直接口径：
    校准模型只见过高/低比例场景的计数，这里在同一颜色构成的生产分布上
    逐台比较 q 加权漏报率。
    """
    q = q or dict(synthetic.COMPOSITION_Q)
    rows = []
    max_err = 0.0
    for s, st in enumerate(profile.stations):
        if st not in model.stations:
            continue
        num = 0.0
        den = 0.0
        for c, color in enumerate(profile.colors):
            qw = q.get(color, 0.0)
            if qw <= 0:
                continue
            true_cell_mr = 1.0 - profile.cell_se(s, c)
            num += qw * true_cell_mr
            den += qw
        true_mr = num / den if den else None
        pred_mr = model.predict_mr(st, {c: q.get(c, 0.0) for c in model.colors})
        if true_mr is None or pred_mr is None:
            continue
        err = abs(pred_mr - true_mr)
        max_err = max(max_err, err)
        rows.append({"station": st, "true_mr_q": true_mr, "pred_mr_q": pred_mr, "abs_error": err})
    return {
        "threshold": threshold,
        "max_abs_error": max_err,
        "gate_pass": max_err <= threshold + 1e-12,
        "rows": sorted(rows, key=lambda r: r["abs_error"], reverse=True),
        "basis": "WorldProfile 参数真值 × 原始批次构成 q",
    }


# ---------------------------------------------------------------------- #
# 标签重命名不变量
# ---------------------------------------------------------------------- #
def _run_bundle_analysis(bundle: Path, calib=None, bootstrap=60):
    acc, result, _ = run_review_pipeline(
        bundle, Path(bundle).parent / "_sym_out_a",
        calibration=calib, bootstrap_reps=bootstrap, write_detail=False,
    )
    return acc, result


def label_symmetry_check(tmp_root: str | Path | None = None) -> dict[str, Any]:
    """重命名全部颜色/检台标签并颠倒宽表列顺序，数值结果必须逐项一致。"""
    import shutil
    import tempfile
    tmp = Path(tmp_root or tempfile.mkdtemp(prefix="ceramic_sym_"))
    bundle_a = tmp / "bundle_a"
    synthetic.write_demo_bundle(bundle_a, n_pieces=3000, shards=2, seed=99,
                               include_baseline=False, write_ground_truth=False)
    acc_a, res_a = _run_bundle_analysis(bundle_a)

    color_map = {c: f"Color_{k:02d}" for k, c in enumerate(acc_a.colors)}
    station_map = {s: f"Station_{k:02d}" for k, s in enumerate(acc_a.stations)}
    bundle_b = tmp / "bundle_b"
    bundle_b.mkdir(parents=True)
    _relabel_bundle(bundle_a, bundle_b, color_map, station_map)
    acc_b, res_b = _run_bundle_analysis(bundle_b)

    max_diff = 0.0
    checks = 0
    # 检台指标按映射对齐
    sa = {r["station"]: r for r in res_a.station_rows}
    sb = {r["station"]: r for r in res_b.station_rows}
    for old, new in station_map.items():
        ra, rb = sa[old], sb[new]
        for key in ("reject_count", "n_pieces_with_reading", "miss_rate_weighted_batch",
                    "miss_rate_std_q", "mean_pair_agreement"):
            va, vb = ra.get(key), rb.get(key)
            if isinstance(va, (int, float)) and isinstance(vb, (int, float)):
                max_diff = max(max_diff, abs(float(va) - float(vb)))
                checks += 1
            else:
                assert va == vb, (old, key, va, vb)
    # 颜色指标对齐
    ca = {r["color"]: r for r in res_a.color_rows}
    cb = {r["color"]: r for r in res_b.color_rows}
    for old, new in color_map.items():
        ra, rb = ca[old], cb[new]
        for key in ("judged_pieces", "manual_audited", "disagreement_events",
                    "mean_pair_agreement", "agreement_status", "disagreement_event_share"):
            va, vb = ra.get(key), rb.get(key)
            if isinstance(va, (int, float)) and isinstance(vb, (int, float)):
                max_diff = max(max_diff, abs(float(va) - float(vb)))
                checks += 1
            else:
                assert va == vb, (old, key, va, vb)
    # 检台对按无序对对齐
    pa = {frozenset((r["station_a"], r["station_b"])): r for r in res_a.pair_rows}
    pb = {frozenset((r["station_a"], r["station_b"])): r for r in res_b.pair_rows}
    for old_pair, ra in pa.items():
        new_pair = frozenset(station_map[x] for x in old_pair)
        rb = pb[new_pair]
        for key in ("n", "agreement", "kappa", "disagree_events"):
            va, vb = ra.get(key), rb.get(key)
            if isinstance(va, (int, float)) and isinstance(vb, (int, float)):
                max_diff = max(max_diff, abs(float(va) - float(vb)))
                checks += 1
            else:
                assert va == vb, (old_pair, key, va, vb)
    return {"max_numeric_diff": max_diff, "checks": checks,
            "color_map": color_map, "station_map": station_map, "pass": max_diff < 1e-9}


def _relabel_bundle(src: Path, dst: Path, color_map: dict[str, str], station_map: dict[str, str]) -> None:
    import csv
    (dst / "judgments").mkdir(parents=True)
    # 判片宽表：改表头检台名、颠倒列顺序、改颜色
    for jf in sorted((src / "judgments").glob("*.csv")):
        with open(jf, encoding="utf-8-sig", newline="") as f:
            rows = list(csv.reader(f))
        header = rows[0]
        id_i, color_i, batch_i = 0, 2, 1
        station_cols = [(i, h) for i, h in enumerate(header) if i not in (0, 1, 2)]
        # 颠倒检台列顺序
        station_cols_rev = list(reversed(station_cols))
        new_header = [header[id_i], header[batch_i], header[color_i]] + [station_map[h] for _, h in station_cols_rev]
        with open(dst / "judgments" / jf.name, "w", encoding="utf-8", newline="") as f:
            w = csv.writer(f)
            w.writerow(new_header)
            for row in rows[1:]:
                if not row:
                    continue
                new_row = [row[id_i], row[batch_i], color_map[row[color_i]]]
                for old_i, _h in station_cols_rev:
                    new_row.append(row[old_i])
                w.writerow(new_row)
    # 构成
    with open(src / "composition.csv", encoding="utf-8-sig", newline="") as f:
        rows = list(csv.reader(f))
    with open(dst / "composition.csv", "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(rows[0])
        for r in rows[1:]:
            w.writerow([color_map.get(r[0], r[0])] + r[1:])
    # 人工
    with open(src / "manual_review.csv", encoding="utf-8-sig", newline="") as f:
        rows = list(csv.reader(f))
    with open(dst / "manual_review.csv", "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(rows[0])
        for r in rows[1:]:
            w.writerow([r[0], color_map.get(r[1], r[1])] + r[2:])
    # 方案
    with open(src / "sampling_plan.csv", encoding="utf-8-sig", newline="") as f:
        rows = list(csv.reader(f))
    with open(dst / "sampling_plan.csv", "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(rows[0])
        for r in rows[1:]:
            w.writerow([color_map.get(r[0], r[0])] + r[1:])


# ---------------------------------------------------------------------- #
# 校准蒙特卡洛门槛
# ---------------------------------------------------------------------- #
def calibration_monte_carlo(rounds: int = 4, seed_base: int = 1100,
                            train_high_n: int = 60_000, train_low_n: int = 160_000,
                            val_n: int = 120_000) -> dict[str, Any]:
    """多随机世界上的校准门槛。

    每轮同时给两个口径：
    * ``empirical_max``：在独立已知真值验证场景上，预测对**经验真实率**的误差
      （低比例场景单格缺陷少时，经验真值本身有抽样噪声，仅作观察）；
    * ``parametric_max``：对生成世界的机制真值按原始构成 q 比较，是稳定的
      2pp 门槛口径（等价于“真值已知且样本无限”）。
    """
    round_reports = []
    overall_emp = 0.0
    overall_param = 0.0
    for r in range(rounds):
        profile = synthetic.WorldProfile.make(n_stations=20, seed=seed_base + r * 17)
        train, val = synthetic.make_calibration_scenarios(
            profile, seed=seed_base + 100 + r * 1000,
            train_high_n=train_high_n, train_low_n=train_low_n, val_n=val_n,
        )
        model = fit_calibration(train)
        v = validate_model(model, val)
        pg = profile_truth_gate(profile, model, dict(synthetic.COMPOSITION_Q))
        round_reports.append({
            "round": r + 1, "profile_seed": profile.seed,
            "empirical_max_abs_error": v["max_abs_error"],
            "empirical_gate_pass": v["gate_two_pp_pass"],
            "parametric_max_abs_error": pg["max_abs_error"],
            "parametric_gate_pass": pg["gate_pass"],
            "mae": v["mae"], "n_cases": v["n_cases"],
        })
        overall_emp = max(overall_emp, v["max_abs_error"] or 0.0)
        overall_param = max(overall_param, pg["max_abs_error"] or 0.0)
    return {
        "rounds": round_reports,
        "overall_max_abs_error": overall_param,
        "overall_empirical_max_abs_error": overall_emp,
        "gate_pass": overall_param <= 0.02 + 1e-12,
        "empirical_gate_pass": overall_emp <= 0.02 + 1e-12,
        "threshold": 0.02,
    }


# ---------------------------------------------------------------------- #
# 内存基准
# ---------------------------------------------------------------------- #
def _peak_rss_mb() -> float:
    value = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    if sys.platform == "darwin":
        return value / (1024 * 1024)  # macOS ru_maxrss 单位字节
    return value / 1024.0  # Linux 单位 KiB -> MB


def memory_benchmark(
    outdir: str | Path = "tmp/bench_memory",
    n_pieces: int = 1_000_000,
    n_stations: int = 20,
    shards: int = 20,
    seed: int = 71145,
    bootstrap_reps: int = 120,
    generate: bool = True,
    budget_mb: float = 160.0,
) -> dict[str, Any]:
    out = Path(outdir)
    bundle = out / "bundle"
    t0 = time.time()
    if generate or not (bundle / "judgments").exists():
        synthetic.write_scale_bundle(bundle, n_pieces=n_pieces, n_stations=n_stations,
                                     shards=shards, seed=seed)
    gen_secs = time.time() - t0

    # 内存预算以进程峰值 RSS（resource.ru_maxrss，与 /usr/bin/time -l 同口径）为准；
    # 不在热路径开 tracemalloc（百万级小对象会显著拖慢），Python 对象占用由
    # 紧凑数组设计与 state 体积间接反映。
    t1 = time.time()
    acc, result, paths = run_review_pipeline(
        bundle, out / "review",
        bootstrap_reps=bootstrap_reps, seed=seed, write_detail=True,
    )
    review_secs = time.time() - t1
    rss_mb = _peak_rss_mb()
    state_path = out / "state.json"
    acc.save_state(state_path)
    state_size = state_path.stat().st_size
    bench = {
        "n_pieces": n_pieces, "n_stations": n_stations, "shards": shards,
        "audit_pieces": len(acc.audit),
        "generation_secs": round(gen_secs, 2),
        "review_secs": round(review_secs, 2),
        "peak_rss_mb": round(rss_mb, 1),
        "state_json_mb": round(state_size / (1024 * 1024), 2),
        "budget_mb": budget_mb,
        "budget_pass": rss_mb <= budget_mb,
        "pair_table_bytes": len(acc.pair_counts) * acc.pair_counts.itemsize,
    }
    (out / "bench_result.json").write_text(json.dumps(bench, ensure_ascii=False, indent=2), encoding="utf-8")
    print("BENCH_RESULT " + json.dumps(bench, ensure_ascii=False))
    return bench
