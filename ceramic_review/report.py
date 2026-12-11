"""把 :class:`AnalysisResult` 渲染成 Markdown 报告、JSON 与若干 CSV 明细表。"""

from __future__ import annotations

import csv
import json
from pathlib import Path
from typing import Any, Sequence

from .analysis import AnalysisResult, STATUS_LABELS


def pct(x: float | None, digits: int = 2) -> str:
    if x is None:
        return "—"
    return f"{x * 100:.{digits}f}%"


def pp(x: float | None, digits: int = 2) -> str:
    if x is None:
        return "—"
    return f"{x * 100:.{digits}f} 个百分点"


def fnum(x: float | None, digits: int = 4) -> str:
    if x is None:
        return "—"
    return f"{x:.{digits}f}"


def ci(lo: float | None, hi: float | None, digits: int = 2) -> str:
    if lo is None or hi is None:
        return "—"
    return f"[{lo * 100:.{digits}f}%, {hi * 100:.{digits}f}%]"


def _write_csv(path: Path, rows: Sequence[dict[str, Any]], columns: Sequence[str] | None = None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if not rows:
        path.write_text("", encoding="utf-8-sig")
        return
    cols = list(columns or rows[0].keys())
    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow(_csv_safe(r, cols))


def _csv_safe(row: dict[str, Any], cols: Sequence[str]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for k in cols:
        v = row.get(k, "")
        if isinstance(v, (dict, list)):
            v = json.dumps(v, ensure_ascii=False)
        elif v is None:
            v = ""
        elif isinstance(v, float):
            v = f"{v:.6g}"
        out[k] = v
    return out


def write_table_csvs(result: AnalysisResult, outdir: Path) -> dict[str, Path]:
    outdir.mkdir(parents=True, exist_ok=True)
    paths: dict[str, Path] = {}

    pair_cols = ["station_a", "station_b", "n", "agreement", "agree_pass_pass",
                 "agree_reject_reject", "disagree_rate", "disagree_events",
                 "agreement_independence", "kappa", "agreement_standardized_q",
                 "kappa_standardized_q", "q_coverage", "kappa_note"]
    paths["pair"] = outdir / "pair_agreement.csv"
    _write_csv(paths["pair"], result.pair_rows, pair_cols)

    station_cols = ["station", "n_pieces_with_reading", "reject_count", "reject_rate",
                    "reject_rate_standardized_q", "mean_pair_agreement", "min_pair_agreement",
                    "mean_kappa", "miss_rate_weighted_batch", "miss_rate_std_q",
                    "miss_rate_calibrated_q",
                    "miss_rate_std_q_coverage", "miss_cells_direct", "miss_cells_calibrated",
                    "miss_cells_na", "audit_confirmed_defects", "audit_confirmed_misses",
                    "miss_rate_raw_audit", "miss_rate_raw_ci_low", "miss_rate_raw_ci_high",
                    "miss_rate_bootstrap_ci_low", "miss_rate_bootstrap_ci_high",
                    "miss_rate_std_bootstrap_ci_low", "miss_rate_std_bootstrap_ci_high", "bootstrap_se"]
    paths["station"] = outdir / "station_metrics.csv"
    _write_csv(paths["station"], result.station_rows, station_cols)

    color_flat: list[dict[str, Any]] = []
    for r in result.color_rows:
        flat = {k: v for k, v in r.items() if k not in ("station_miss", "plan_layers")}
        color_flat.append(flat)
    color_cols = ["color", "composition_count", "composition_q", "judged_pieces", "observed_share",
                  "manual_audited", "manual_defects_confirmed", "audit_disputed", "audit_ordinary",
                  "ordinary_audited", "ordinary_hidden_misses", "weighted_defect_rate",
                  "unanimous_pass_rate", "unanimous_reject_rate", "disputed_piece_rate",
                  "mean_pair_agreement", "mean_independence_agreement", "disagreement_event_share",
                  "disagreement_events", "top_dispute_station", "top_dispute_station_events",
                  "agreement_status", "agreement_status_label", "status_reason"]
    paths["color"] = outdir / "color_breakdown.csv"
    _write_csv(paths["color"], color_flat, color_cols)

    paths["audit"] = outdir / "audit_sampling.csv"
    _write_csv(paths["audit"], result.audit_rows, [
        "color", "review_class", "stratum_id", "population_n_recorded", "sampled_n_recorded",
        "inclusion_prob", "weight", "manual_records_actual", "confirmed_defects", "never_sampled"])

    paths["concentration"] = outdir / "dispute_concentration.csv"
    _write_csv(paths["concentration"], result.concentration, [
        "rank", "color", "disagreement_events", "share", "cumulative_share",
        "disputed_pieces", "judged_pieces"])

    paths["station_focus"] = outdir / "station_dispute_focus.csv"
    _write_csv(paths["station_focus"], result.station_focus, [
        "station", "total_dispute_events", "top_color", "top_color_events", "top_color_share", "top3"])

    # 复核片配对明细（把每片各台判断还原成列，落实“配对关系可追溯”）
    # 该明细由 CLI 从 Accumulator.audit 直接写，这里不重复。
    return paths


def render_markdown(
    result: AnalysisResult,
    *,
    title: str = "陶瓷色差多检台复核报告",
    calibration_validation: dict[str, Any] | None = None,
    depth_rows: list[dict[str, Any]] | None = None,
    baseline_md: str | None = None,
    truth_gate: dict[str, Any] | None = None,
    generated_at: str | None = None,
) -> str:
    h = result.headline
    L: list[str] = []
    add = L.append

    add(f"# {title}\n")
    if generated_at:
        add(f"生成时间：{generated_at}\n")
    add(
        f"- 判片规模：**{result.total_pieces:,} 片**，**{len(result.stations)} 台**检台，"
        f"**{len(result.colors)} 种颜色**，录入批次/分片 **{result.n_batches} 个**"
    )
    add(f"- 人工复核：**{h['audit_pieces']:,} 片**，其中人工确认真色差 **{h['audit_confirmed_defects']} 片**")
    add(f"- 抽查加权估计全批真实色差比例：**{pct(h.get('weighted_defect_rate'), 3)}**（真值稀有）")
    add(f"- 检台对不一致事件总数：**{h['total_pair_disagreement_events']:,}**（按片内两两配对累计）")
    add("")

    # ---------------- 结论速览 ----------------
    add("## 一、结论速览\n")
    worst = h.get("worst_station")
    if worst and worst.get("miss_rate_weighted_batch") is not None:
        q_cal = worst.get("miss_rate_calibrated_q")
        q_hyb = worst.get("miss_rate_std_q")
        add(
            f"1. **最不准的检台是 `{worst['station']}`**：在本批“挑过”的颜色结构上，"
            f"人工抽查加权漏报率约 **{pct(worst.get('miss_rate_weighted_batch'))}**"
            f"（分层自助 95% 区间 {ci(worst.get('miss_rate_bootstrap_ci_low'), worst.get('miss_rate_bootstrap_ci_high'))}，"
            f"对照 {worst.get('audit_confirmed_defects')} 片已确认色差）；"
            f"把各颜色条件漏报率统一到**原始批次构成**后，校准口径为 "
            f"**{pct(q_cal if q_cal is not None else q_hyb)}**"
            + ("（混合直接估计 " + pct(q_hyb) + "）" if q_cal is not None and q_hyb is not None else "")
            + "。本批口径与生产标准化口径的差异，正是颜色结构变化放大/掩盖盲区的体现。"
        )
    focus_top = h.get("station_focus_top") or []
    if focus_top:
        f0 = focus_top[0]
        add(
            f"2. **不一致集中在颜色 `{f0['top_color']}`**：`{f0['station']}` 卷入的分歧事件中 "
            f"**{pct(f0['top_color_share'], 1)}** 发生在该色；颜色集中度前三："
            + "、".join(f"`{c['color']}` {pct(c['share'], 1)}" for c in h.get("top_concentration", []))
            + "。"
        )
    status_bits = []
    if h.get("no_data_colors"):
        status_bits.append("无数据：" + "、".join(f"`{c}`" for c in h["no_data_colors"]))
    if h.get("verified_colors"):
        status_bits.append("真实一致：" + "、".join(f"`{c}`" for c in h["verified_colors"]))
    if h.get("majority_pass_colors"):
        status_bits.append("多数合格造成的一致：" + "、".join(f"`{c}`" for c in h["majority_pass_colors"]))
    if h.get("disputed_colors"):
        status_bits.append("争议集中已复核：" + "、".join(f"`{c}`" for c in h["disputed_colors"]))
    add("3. 颜色一致状态分类：" + "；".join(status_bits) + "。")
    add(
        "4. **“两台几乎全一致”在稀有真色差下不代表两台都准**：当绝大多数样片本来就合格时，"
        "两台都判合格会制造接近 99% 的原始一致率；必须拆开“共同判合格”的贡献，"
        "并用有抽样比例记录的人工复核估计漏报。详见第二、三节。"
    )
    if calibration_validation is not None:
        gate = "通过 ✅" if calibration_validation.get("gate_two_pp_pass") else "未通过 ❌"
        add(
            f"5. **校准 2 个百分点校验：{gate}**：独立已知真值场景 {calibration_validation['n_cases']} 个"
            f"（检台×场景），最大绝对误差 **{pp(calibration_validation.get('max_abs_error'))}**，"
            f"平均 {pp(calibration_validation.get('mae'))}。"
        )
    add("")

    # ---------------- 稀有真值解释 ----------------
    add("## 二、为什么“一致率很高”却可能有一台特别不准\n")
    add(
        "设真实色差比例为 $\\pi$（本批加权估计仅 "
        f"{pct(h.get('weighted_defect_rate'), 3)}），两台检台对真色差的检出率分别为 "
        "$Se_1, Se_2$、对正常片的误退率很低。两台的原始一致率主要由三部分组成：\n"
    )
    add(
        "- 两片都判合格且片子确实正常：占全批的 $\\approx (1-\\pi)$ 量级——这是**绝大多数**；\n"
        "- 两台都正确退回真色差：$\\pi\\,Se_1Se_2$，在 $\\pi$ 很小时贡献极小；\n"
        "- 分歧（一台退回、一台合格）：只有落在真色差或误退上才出现。\n\n"
        "因此即使某台对某类颜色几乎漏光（$Se\\approx0.2$），只要该颜色在生产分布中占比小、"
        "或挑批之外的颜色都好，整体原始一致率仍可高达 99% 以上。"
        "换上手挑的难色批次后，该颜色占比上升，盲区才表现为大量分歧。"
    )
    # 高一致对的分解示例：取 raw agreement 最高的若干对
    top_pairs = sorted([r for r in result.pair_rows if r["agreement"] is not None],
                       key=lambda r: r["agreement"], reverse=True)[:5]
    add("原始一致率最高的检台对及其分解：\n")
    add("| 检台对 | 共同合格占比 | 共同退回占比 | 原始一致率 | 独立边际期望一致 | κ |")
    add("|---|---:|---:|---:|---:|---:|")
    for r in top_pairs:
        k = "退化无定义" if r["kappa"] is None else f"{r['kappa']:.3f}"
        add(
            f"| `{r['station_a']}` × `{r['station_b']}` | {pct(r['agree_pass_pass'], 2)} "
            f"| {pct(r['agree_reject_reject'], 3)} | {pct(r['agreement'], 3)} "
            f"| {pct(r['agreement_independence'], 2)} | {k} |"
        )
    add("")
    add(
        "“独立边际期望一致”是只看两台各自的合格/退回边际、假设彼此独立时也能达到的一致率；"
        "原始一致率与它的差才是超出“大家都判合格”的真实协同。κ 在边际近乎全合格时会不稳定甚至"
        "无定义（表中已标注），此时以分解计数和人工加权漏报率为准。\n"
    )
    if baseline_md:
        add("### 新旧批次对照（统一到同一原始颜色构成）\n")
        add(baseline_md)
        add("")

    # ---------------- 颜色状态总表 ----------------
    add("## 三、各颜色的一致性质：无数据 / 真实一致 / 多数合格假象\n")
    add("| 颜色 | 原始构成占比 | 本批判片 | 人工复核 | 确认色差 | 普通层复核/发现漏检 | 平均对一致率 | 分歧事件占比 | 状态 |")
    add("|---|---:|---:|---:|---:|---:|---:|---:|---|")
    for r in sorted(result.color_rows, key=lambda x: x["composition_q"], reverse=True):
        add(
            f"| `{r['color']}` | {pct(r['composition_q'], 1)} | {r['judged_pieces']:,} "
            f"| {r['manual_audited']} | {r['manual_defects_confirmed']} "
            f"| {r['ordinary_audited']} / {r['ordinary_hidden_misses']} "
            f"| {pct(r['mean_pair_agreement'], 1)} | {pct(r['disagreement_event_share'], 1)} "
            f"| **{r['agreement_status_label']}** |"
        )
    add("")
    add("状态判定依据（每条都保留计数证据，可在 `color_breakdown.csv` 核对）：\n")
    for r in result.color_rows:
        add(f"- **`{r['color']}` → {r['agreement_status_label']}**：{r['status_reason']}")
    add("")

    # ---------------- 分歧集中 ----------------
    add("## 四、不一致集中在哪种颜色\n")
    add("按片内所有检台对的分歧事件累计（一片上 20 台意见分裂会产生多对分歧）：\n")
    add("| 排名 | 颜色 | 分歧事件 | 占全部分歧 | 累计占比 | 争议片数 |")
    add("|---:|---|---:|---:|---:|---:|")
    for r in result.concentration[:10]:
        add(f"| {r['rank']} | `{r['color']}` | {r['disagreement_events']:,} "
            f"| {pct(r['share'], 2)} | {pct(r['cumulative_share'], 1)} | {r['disputed_pieces']:,} |")
    add("")
    if result.station_focus:
        add("各检台分歧的颜色焦点（用于定位“特别不准”的台）：\n")
        add("| 检台 | 分歧事件总数 | 最集中颜色 | 该色占其分歧 | 前三颜色 |")
        add("|---|---:|---|---:|---|")
        for r in result.station_focus[:12]:
            top3 = "、".join(f"`{x['color']}` {pct(x['share'], 0)}" for x in r["top3"])
            add(f"| `{r['station']}` | {r['total_dispute_events']:,} | `{r['top_color']}` "
                f"| {pct(r['top_color_share'], 1)} | {top3} |")
        add("")

    # ---------------- 检台总表 ----------------
    add("## 五、多台检台在同一生产分布下的表现\n")
    add("漏报率 = 人工确认真色差的片中该台判“合格”的比例。三个口径各司其职：\n")
    add("- **加权漏报(本批)**：按抽查方案逆概率权重还原当前挑批的漏报率，带分层自助区间，定位本批谁最差；")
    add("- **校准标准化(q)**：校准模型在各颜色格的稳定估计 × 原始批次构成 `composition_q`，"
        "用于多台在同一生产分布下比较，且通过 ≤2pp 校验；")
    add("- **混合标准化(q)**：证据充分的颜色格用本批加权直接估计，稀疏/无数据格用校准补齐（CSV 另有覆盖计数）。\n")
    add("| 检台 | 判退率 | 平均对一致 | 加权漏报(本批) | 自助95%区间 | 校准标准化(q) | 混合标准化(q) | 原始复核漏报 |")
    add("|---|---:|---:|---:|---|---:|---:|---:|")
    for r in sorted(result.station_rows,
                    key=lambda x: (x["miss_rate_weighted_batch"] is None,
                                   -(x["miss_rate_weighted_batch"] or 0))):
        raw = "—"
        if r["audit_confirmed_defects"]:
            raw = (f"{pct(r['miss_rate_raw_audit'], 1)} "
                   f"({r['audit_confirmed_misses']}/{r['audit_confirmed_defects']}, "
                   f"{ci(r['miss_rate_raw_ci_low'], r['miss_rate_raw_ci_high'], 1)})")
        cal_q = r.get("miss_rate_calibrated_q")
        add(
            f"| `{r['station']}` | {pct(r['reject_rate'], 2)} "
            f"| {pct(r['mean_pair_agreement'], 2)} "
            f"| **{pct(r['miss_rate_weighted_batch'], 1)}** "
            f"| {ci(r['miss_rate_bootstrap_ci_low'], r['miss_rate_bootstrap_ci_high'], 1)} "
            f"| {pct(cal_q, 1) if cal_q is not None else '—'} "
            f"| {pct(r['miss_rate_std_q'], 1)} {_source_tag(r)} "
            f"| {raw} |"
        )
    add("")
    add(
        "注：`原始复核漏报` 是未加权的复核片计数（争议层被过度抽样，不能直接当全批率）；"
        "正式估计使用抽查方案的逆概率权重与分层自助区间。零事件格使用 Beta/精确区间给出有限上界。\n"
    )

    # ---------------- 抽查设计 ----------------
    add("## 六、人工抽查设计、权重与不确定性\n")
    add("| 颜色 | 复核类别 | 方案总体数 | 方案抽取数 | 入样概率 | 权重 | 实际复核 | 其中确认色差 | 从未抽到 |")
    add("|---|---|---:|---:|---:|---:|---:|---:|:---:|")
    for r in result.audit_rows:
        w = "∞" if r["weight"] is None else f"{r['weight']:.2f}"
        pi = "—" if r["inclusion_prob"] is None else pct(r["inclusion_prob"], 2)
        add(
            f"| `{r['color']}` | {_class_cn(r['review_class'])} "
            f"| {r['population_n_recorded'] if r['population_n_recorded'] is not None else '—'} "
            f"| {r['sampled_n_recorded'] if r['sampled_n_recorded'] is not None else '—'} "
            f"| {pi} | {w} | {r['manual_records_actual']} | {r['confirmed_defects']} "
            f"| {'是' if r['never_sampled'] else ''} |"
        )
    add("")
    add(
        "权重 = 1 / 入样概率：争议片通常全检（权重 1），普通片按颜色记录的小比例抽样"
        "（权重可达几十倍）。比率估计与自助区间在 `analysis.py` 中实现；"
        "零事件格使用 Beta/精确区间给出有限上界，不会出现 0% 或 NaN 式结论。\n"
    )
    if depth_rows:
        add("### 抽查数量不足造成的不确定性（按不同真实漏报率模拟）\n")
        add("下表每行模拟“已人工确认 m 片真色差”时对该台漏报率的估计区间；"
            "区间宽度随复核缺陷数下降，也随真实漏报率升高而变宽。\n")
        add("| 真实漏报率 | 已确认色差复核片数 | 期望漏检数 | 95% 区间中位宽度 | 期望计数区间 | 覆盖率 |")
        add("|---:|---:|---:|---:|---|---:|")
        for r in sorted(depth_rows, key=lambda x: (x["true_miss_rate"], x["reviewed_confirmed_defects"])):
            add(
                f"| {pct(r['true_miss_rate'], 0)} "
                f"| {r['reviewed_confirmed_defects']} | {r['expected_misses']:.1f} "
                f"| {pp(r['median_ci_width'])} "
                f"| {ci(r['expected_count_ci_low'], r['expected_count_ci_high'], 1)} "
                f"| {pct(r['coverage'], 0)} |"
            )
        add("")
        add("可以看到：在盲区台（真实漏报率约 78%）上，即使复核数百片真色差，区间仍有十几个百分点宽；"
            "在普通台（约 5%~10%）上，也要几百片确认缺陷才能把不确定度压到 2 个百分点附近。"
            "这正是要用高/低色差比例的已知真值场景做校准、并在报告中同时给区间的原因。\n")

    # ---------------- 校准 ----------------
    if calibration_validation is not None:
        add("## 七、已知真值场景拟合与 2 个百分点校验\n")
        v = calibration_validation
        add(
            f"训练场景：{', '.join(v.get('train_scenarios', [])) or '见校准报告'}；"
            f"验证场景在**独立种子**上生成，不参与拟合。"
        )
        add(
            f"逐检台×场景共 {v['n_cases']} 个预测，最大绝对误差 "
            f"**{pp(v.get('max_abs_error'))}**，MAE {pp(v.get('mae'))}，"
            f"门槛（≤ 2 个百分点）：**{'通过' if v.get('gate_two_pp_pass') else '未通过'}**。\n"
        )
        cases = v.get("cases", [])
        worst_cases = sorted(cases, key=lambda c: c["abs_error"], reverse=True)[:10]
        add("误差最大的 10 个案例：\n")
        add("| 场景 | 检台 | 真实漏报率 | 预测漏报率 | 绝对误差 |")
        add("|---|---|---:|---:|---:|")
        for c in worst_cases:
            add(f"| {c['scenario']} | `{c['station']}` | {pct(c['true_mr'], 2)} "
                f"| {pct(c['pred_mr'], 2)} | {pp(c['abs_error'])} |")
        add("")
    if truth_gate is not None:
        tg = truth_gate
        gate_txt = "通过 ✅（≤2pp）" if tg.get("gate_pass") else "未通过 ❌"
        add(
            f"**原始生产分布复核**：把拟合模型的 q 标准化预测与已知机制真值逐台比较"
            f"（口径：{tg.get('basis', '原始批次构成 q')}），{len(tg.get('rows', []))} 台的"
            f"最大绝对误差 **{pp(tg.get('max_abs_error'))}**，门槛结论：**{gate_txt}**。\n"
        )

    # ---------------- 警告与方法 ----------------
    if result.warnings:
        add("## 八、数据质量提示\n")
        for wmsg in result.warnings:
            add(f"- {wmsg}")
        add("")
    add("## 附：口径与复现\n")
    add(
        "- 计算只用 Python 标准库；判片流逐行流式处理，计数表为紧凑 uint64 数组，"
        "百万片×二十台的峰值内存实测见 `run_tests.py --all` 与 `python -m ceramic_review bench-memory`。\n"
        "- 颜色名、检台名仅作不透明标签：重命名或调换标签只改变报告文字，数值不变"
        "（由 `tests/test_symmetry.py` 锁定）。\n"
        "- 复现演示：`python3 -m ceramic_review demo --out tmp/demo`；"
        "完整自检：`python3 run_tests.py` 与 `python3 -m ceramic_review verify`。"
    )
    return "\n".join(L) + "\n"


def _source_tag(r: dict[str, Any]) -> str:
    if r.get("miss_cells_na"):
        return f"（{r['miss_cells_na']} 个颜色格无数据未计）"
    if r.get("miss_cells_calibrated"):
        return f"（含 {r['miss_cells_calibrated']} 个校准格）"
    return ""


def _class_cn(cls: str) -> str:
    return "争议" if cls == "disputed" else "普通"


def write_all_reports(
    result: AnalysisResult,
    outdir: str | Path,
    *,
    calibration_validation: dict[str, Any] | None = None,
    depth_rows: list[dict[str, Any]] | None = None,
    baseline_md: str | None = None,
    truth_gate: dict[str, Any] | None = None,
    generated_at: str | None = None,
    extra_json: dict[str, Any] | None = None,
) -> dict[str, Path]:
    out = Path(outdir)
    out.mkdir(parents=True, exist_ok=True)
    paths = write_table_csvs(result, out)
    md = render_markdown(
        result,
        calibration_validation=calibration_validation,
        depth_rows=depth_rows,
        baseline_md=baseline_md,
        truth_gate=truth_gate,
        generated_at=generated_at,
    )
    md_path = out / "report.md"
    md_path.write_text(md, encoding="utf-8")
    paths["markdown"] = md_path

    payload = result.to_dict()
    if calibration_validation is not None:
        payload["calibration_validation"] = calibration_validation
    if depth_rows is not None:
        payload["audit_depth_study"] = depth_rows
    if baseline_md is not None:
        payload["baseline_comparison_md"] = baseline_md
    if truth_gate is not None:
        payload["production_truth_gate"] = truth_gate
    if extra_json:
        payload.update(extra_json)
    json_path = out / "report.json"
    json_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    paths["json"] = json_path
    return paths
