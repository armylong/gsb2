"""报告输出：文本表格与 JSON。

报告中显式给出每个配方的蒙特卡洛相对标准误差与样片判定数，
以及全部配方的判定总数与预算对照，使用者可直接从报告辨认
估计精度是否达到约定目标。
"""

from __future__ import annotations

import json

from .core import FormulaResult


def _fmt_p(p, exact=False):
    if p == 0.0:
        return "0（精确）" if exact else "0"
    if p == 1.0:
        return "1（精确）" if exact else "1"
    return f"{p:.4g}"


def _fmt_ci(lo, hi, exact=False):
    return f"[{_fmt_p(lo, exact)}, {_fmt_p(hi, exact)}]"


def format_report(results: list[FormulaResult], budget: int,
                  target_rse: float) -> str:
    lines = []
    lines.append("失色概率估计报告")
    lines.append("=" * 78)
    lines.append(f"精度目标：蒙特卡洛相对标准误差 ≤ {target_rse:.0%}")
    lines.append("")
    head = (f"{'配方':<12}{'失色概率':>14}{'95%不确定范围':>28}"
            f"{'MC相对标准误差':>16}{'样片判定数':>12}{'精度':>8}")
    lines.append(head)
    lines.append("-" * 78)
    total_judgments = 0
    for r in results:
        total_judgments += r.judgments
        ok = "达标" if r.mc_rse <= target_rse else "未达标"
        rse = "0" if r.mc_sd == 0.0 else f"{r.mc_rse:.2%}"
        lines.append(f"{r.name:<12}{_fmt_p(r.prob, r.exact):>14}"
                     f"{_fmt_ci(r.ci_lo, r.ci_hi, r.exact):>28}"
                     f"{rse:>16}{r.judgments:>12}{ok:>8}")
    lines.append("-" * 78)
    lines.append(f"样片判定总数：{total_judgments} / 预算 {budget}"
                 f"（{'预算内' if total_judgments <= budget else '超出预算'}）")
    lines.append("")
    for r in results:
        lines.append(f"[{r.name}] {r.note}")
    lines.append("")
    lines.append("说明：")
    lines.append("  · 概率为 0 且标注“精确”时，表示该配方在约定周期内的最大可能剂量")
    lines.append("    仍低于全部失色边界，是确定结论，不是用微小数值垫替的近似。")
    lines.append("  · 不确定范围 = 样板重抽样区间向两侧各扩展 1.96 倍蒙特卡洛标准差；")
    lines.append("    强度分布退化为单点时给出精确 Clopper-Pearson 区间。")
    lines.append("  · 同一实验换用任何已登记单位录入，或改变配方/样板录入顺序、")
    lines.append("    分批录入，本报告数值不变。")
    return "\n".join(lines)


def results_to_json(results: list[FormulaResult], budget: int,
                    target_rse: float) -> str:
    out = {
        "target_rse": target_rse,
        "budget": budget,
        "total_judgments": sum(r.judgments for r in results),
        "within_budget": sum(r.judgments for r in results) <= budget,
        "formulas": [
            {
                "name": r.name,
                "probability": r.prob,
                "ci95": [r.ci_lo, r.ci_hi],
                "mc_rse": r.mc_rse,
                "mc_sd": r.mc_sd,
                "judgments": r.judgments,
                "meets_target": r.mc_rse <= target_rse,
                "n_panels": r.n_panels,
                "n_thresholds_unique": r.n_thresholds_unique,
                "note": r.note,
                "exact": r.exact,
                "per_threshold": [
                    {"tau": t.tau, "prob": t.prob, "exact": t.exact}
                    for t in r.per_threshold
                ],
            }
            for r in results
        ],
    }
    return json.dumps(out, ensure_ascii=False, indent=2)
