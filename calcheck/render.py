"""把 finalize_report 的结果渲染成可读的中文文本报告。"""

from __future__ import annotations

from typing import Any, Dict, Optional


def _r(v: Any, nd: int = 8) -> str:
    if v is None:
        return "不可计算"
    if isinstance(v, float):
        if v != v:
            return "NaN"
        return f"{v:.{nd}f}"
    return str(v)


def _num(v: Any) -> str:
    if v is None:
        return "—"
    if isinstance(v, float):
        if v == 0:
            return "0"
        av = abs(v)
        if av != 0 and (av < 1e-4 or av >= 1e6):
            return f"{v:.6g}"
        return f"{v:.6g}"
    return str(v)


def _pct(v: Any) -> str:
    if v is None:
        return "—"
    return f"{v * 100:.6g}%"


def _corr_line(title: str, block: Dict[str, Any]) -> str:
    if block["status"] == "ok":
        return f"  {title:<22} r = {_r(block['r'])}   (n={block['n']}, 权重和={_num(block['weight_sum'])})"
    reason = {
        "too_few_pairs": "有效成对记录少于 2",
        "constant_pair": "成对值为常量（两个变量都零方差）",
        "zero_variance_x": "第一个读数零方差（成对常量）",
        "zero_variance_y": "第二个读数零方差（成对常量）",
        "non_finite_moments": "矩非有限",
        "degenerate_denominator": "分母退化",
    }.get(block.get("reason"), block.get("reason"))
    return f"  {title:<22} r = 不可计算（{reason}；n={block['n']}）—— 记为 undefined，不是 0"


def render_text(rep: Dict[str, Any]) -> str:
    c = rep["counts"]
    src = rep.get("source", {})
    lines = []
    lines.append("=" * 72)
    lines.append("校准记录核对报告  calcheck")
    if src.get("path"):
        lines.append(f"输入: {src['path']}  格式: {src.get('format', '?')}")
    if src.get("columns"):
        cols = "  ".join(f"{k}={v}" for k, v in src["columns"].items() if v)
        if cols:
            lines.append(f"列映射: {cols}")
    lines.append("=" * 72)

    lines.append("")
    lines.append("【记录计数】")
    lines.append(f"  数据行总数            {c['data_rows']}")
    lines.append(f"  有效成对记录          {c['valid_records']}  (x、y 均为有限数且权重可用，进入相关统计)")
    lines.append(f"  基准齐全且非零        {c['relative_records']}  (进入基准相对偏差统计)")
    lines.append(f"  成对完整(x&y)         {c['paired_complete']}")
    lines.append(f"  缺测: x={c['missing_x']}  y={c['missing_y']}  基准={c['missing_base']}  "
                 f"权重空单元格={c['missing_weight_cell']}")
    lines.append(f"  异常值: x={c['bad_x']}  y={c['bad_y']}  基准={c['bad_base']}  "
                 f"权重={c['bad_weight']}；权重非法剔除={c['weight_invalid']}；零权重={c['zero_weight']}")
    if c["weight_column_absent_rows"]:
        lines.append(f"  权重列缺失: 全部 {c['weight_column_absent_rows']} 行按权重 1 处理")
    if c["blank_lines"]:
        lines.append(f"  空行                  {c['blank_lines']}")
    if c["unparsable_records"]:
        lines.append(f"  无法解析记录          {c['unparsable_records']}")
    if rep["options"]["duplicate_tracking"] != "off":
        lines.append(f"  重复时间键(工位+时间) 多出 {c['duplicate_extra']} 行；"
                     f"去重键数≈{c['duplicate_keys']}（64 位指纹口径）")

    lines.append("")
    lines.append("【相关程度】（加权 Pearson，稳定中心矩）")
    cor = rep["correlation"]
    lines.append(_corr_line("两个读数原始值", cor["raw_readings"]))
    lines.append(_corr_line("绝对基准偏差 x-b,y-b", cor["absolute_deviation"]))
    lines.append(_corr_line("基准相对偏差(主指标)", cor["relative_deviation"]))
    lines.append("  说明: 各工位基准相差多个数量级时，跨批合并应看“基准相对偏差”，")
    lines.append("        它把每条记录归一到自身基准，避免大基准量级把微小相关信号抵消掉。")
    fit = rep.get("fit_raw", {})
    if fit.get("slope") is not None:
        lines.append(f"  原始值加权拟合 y = {_num(fit['slope'])} * x + {_num(fit['intercept'])}"
                     f"  （理想校准: 斜率≈1, 截距≈0）")

    lines.append("")
    lines.append("【可比较的误差说明】")
    e = rep["errors"]

    def err_block(title: str, b: Dict[str, Any], unit: str = "") -> None:
        lines.append(f"  {title}: n={b['n']}  权重和={_num(b['weight_sum'])}")
        lines.append(f"      带符号偏差 bias={_num(b['bias'])}{unit}   "
                     f"RMSE={_num(b['rmse'])}{unit}   MAE={_num(b['mae'])}{unit}   "
                     f"最大|误差|={_num(b['max_abs'])}{unit}"
                     + (f"  (第 {b['max_line']} 行" + (f" / {b['max_record_id']}" if b.get("max_record_id") else "") + ")"
                        if b.get("max_line") is not None else ""))

    err_block("读数1 相对基准的绝对误差 x-b", e["x_vs_baseline"], " (原单位)")
    err_block("读数2 相对基准的绝对误差 y-b", e["y_vs_baseline"], " (原单位)")
    err_block("读数1 相对基准的比例误差 (x-b)/b", e["relative_x"], " (比例)")
    err_block("读数2 相对基准的比例误差 (y-b)/b", e["relative_y"], " (比例)")
    err_block("两读数互差 x-y（一致性）", e["pair_disagreement"], " (原单位)")
    err_block("两读数相对互差 (x-y)/|b|", e["relative_pair_disagreement"], " (比例)")
    # 百分比速览
    rx, ry = e["relative_x"], e["relative_y"]
    lines.append(f"  相对 RMSE 速览: 读数1 {_pct(rx.get('rmse'))}  读数2 {_pct(ry.get('rmse'))}"
                 f"；相对 MAE: 读数1 {_pct(rx.get('mae'))}  读数2 {_pct(ry.get('mae'))}")

    lines.append("")
    lines.append("【权重集中度】")
    w = rep["weights"]
    lines.append(f"  权重和 W={_num(w['weight_sum'])}  有效样本量 ESS=W^2/Σw²={_num(w['ess'])}"
                 f"  最大单样本占比={_pct(w['max_share'])}")
    if w.get("max_line") is not None:
        lines.append(f"  最大权重样本: 第 {w['max_line']} 行"
                     + (f"（记录号 {w['max_record_id']}）" if w.get("max_record_id") else "")
                     + f"，权重={_num(w['max_weight'])}")
    d = rep["dominance"]
    lines.append(f"  集中度判定: [{d['level']}] {d['message']}")

    if rep.get("stations"):
        lines.append("")
        lines.append("【分工位结果】")
        for s in rep["stations"]:
            cc = s["correlation"]
            lines.append(f"  ● {s['station']}  记录={s['rows']} 有效={s['valid_records']} "
                         f"基准范围={_num(s['baseline_min'])}..{_num(s['baseline_max'])}"
                         + (f"（跨 {s['baseline_scale_orders']:.3g} 个数量级）" if s.get("baseline_scale_orders") is not None else ""))
            lines.append(f"      r 原始={_r(cc['raw_readings']['r'])}  "
                         f"r 绝对偏差={_r(cc['absolute_deviation']['r'])}  "
                         f"r 相对偏差={_r(cc['relative_deviation']['r'])}")
            rx = s["errors"]["relative_x"]
            ry = s["errors"]["relative_y"]
            lines.append(f"      相对RMSE: 读数1={_pct(rx.get('rmse'))} 读数2={_pct(ry.get('rmse'))} "
                         f"| ESS={_num(s['weights'].get('ess'))} "
                         f"最大权重占比={_pct(s['weights'].get('max_share'))}")
            if s["dominance"]["flag"]:
                lines.append(f"      ⚠ {s['dominance']['message']}")

    if rep.get("diagnostics"):
        lines.append("")
        lines.append(f"【诊断（前 {len(rep['diagnostics'])} 条，共 {rep['diagnostic_total']} 条）】")
        for dg in rep["diagnostics"]:
            lines.append(f"  第 {dg['line']} 行 [{dg['kind']}] {dg['detail']}")

    if rep.get("memory"):
        m = rep["memory"]
        lines.append("")
        lines.append("【内存】")
        if m.get("tracemalloc_peak_mb") is not None:
            lines.append(f"  tracemalloc 峰值 Python 分配: {m['tracemalloc_peak_mb']:.2f} MiB")
        if m.get("max_rss_mb") is not None:
            lines.append(f"  进程峰值 RSS: {m['max_rss_mb']:.2f} MiB")

    if rep.get("warnings"):
        lines.append("")
        lines.append("【提示】")
        for wn in rep["warnings"]:
            lines.append(f"  ! {wn}")

    lines.append("=" * 72)
    return "\n".join(lines)
