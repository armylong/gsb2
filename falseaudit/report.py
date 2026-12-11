"""把分析结果渲染成 JSON 与中文文本报告。"""

from __future__ import annotations

import json
import os
from typing import Any, Dict


def write_json(report: Dict[str, Any], path: str) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=2, allow_nan=False)
        fh.write("\n")


def pct(x, digits: int = 4) -> str:
    if x is None:
        return "不可估计"
    return f"{x * 100:.{digits}f}%"


def sec(x, digits: int = 1) -> str:
    if x is None:
        return "-"
    return f"{float(x):,.{digits}f} 秒"


def ci_str(ci: Dict[str, float] | None, digits: int = 4) -> str:
    if not ci:
        return "无区间"
    return f"[{ci['low'] * 100:.{digits}f}%, {ci['high'] * 100:.{digits}f}%]"


def render_text(r: Dict[str, Any]) -> str:
    m = r["meta"]
    line = r["line"]
    out = []
    add = out.append

    add("=" * 72)
    add("探头误报复核抽样 —— 生产时间口径校正报告")
    add("=" * 72)
    add(f"数据规模: 班次 {m['n_shifts']} 个, 工位 {m['n_stations']} 个, "
        f"报警 {m['n_alarms']:,} 条, 抽查轮次 {m['n_rounds']} 个, "
        f"抽查段 {m['n_segments']:,} 段, 复核判定 {m['n_reviews_raw']:,} 条"
        f" (覆盖报警 {m['n_reviewed_alarms']:,} 条, 复核员 {m['n_reviewers']} 人)")
    add(f"置信水平: {int(r['confidence'] * 100)}%  "
        f"区间方法: Horvitz–Thompson 段簇方差 + 正态近似")
    add("")

    add("-" * 72)
    add("一、整条线")
    add("-" * 72)
    add(f"实际生产时间(各工位运行时长合计): {sec(line['production_seconds'])} "
        f"({line['production_seconds'] / 3600:,.2f} 工位小时)")
    add(f"报警记录普查: {line['alarm_count_census']:,} 条, "
        f"报警片段合计 {sec(line['alarm_duration_census_seconds'])}")
    add(f"加权估计误报时长: {sec(line['false_duration_hat_seconds'])}")
    add(f"加权估计误报条数: {line['false_count_hat']:,.1f} 条")
    add(f"误报时长率 (误报时长/生产时间): {pct(line['false_time_rate'])}  "
        f"95%CI {ci_str(line['false_time_rate_ci95'])}")
    add(f"报警误报率 (误报条数/全部报警):   {pct(line['alarm_false_rate'])}  "
        f"95%CI {ci_str(line['alarm_false_rate_ci95'])}")
    lw = line.get("review_wilson95_alarm")
    if lw and (not line["false_time_rate_ci95"]
               or line["false_time_rate_ci95"]["high"] <= 0.0):
        add(f"复核样本 Wilson 95% 精度区间(报警口径, 未加权): "
            f"[{lw[0] * 100:.2f}%, {lw[1] * 100:.2f}%] —— 证据不足时不给精确零")
    if line["false_alarms_per_hour"] is not None:
        add(f"折合误报频次: {line['false_alarms_per_hour']:.3f} 次/生产小时")
    ib = line["identification_bounds"]
    if ib["uncovered_production_seconds"] > 0 or ib["uncovered_alarm_seconds"] > 0:
        add("")
        add("⚠ 存在抽查设计未覆盖的(班次,工位): "
            f"未覆盖生产时间 {sec(ib['uncovered_production_seconds'])}; "
            f"其中报警 {ib['uncovered_alarm_count']} 条 / "
            f"{sec(ib['uncovered_alarm_seconds'])}。")
        add(f"  误报时长率的识别界(不含抽样误差): "
            f"[{pct(ib['false_time_rate_lower'])}, {pct(ib['false_time_rate_upper'])}]")
    add(f"复核分歧: {line['dispute_alarm_count']} 条报警存在复核员意见不一致, "
        f"可核对争议量 {sec(line['dispute_seconds'])} "
        f"(明细见 {r['disputes'].get('csv') or 'disputes.csv'})")
    add("")

    add("-" * 72)
    add("二、分班次")
    add("-" * 72)
    header = (f"{'班次':<12}{'生产秒':>12}{'误报时长(秒)':>16}{'时长率':>10}"
              f"{'95%CI':>22}{'争议秒':>10}  状态")
    add(header)
    for s in r["shifts"]:
        status_cn = {"ok": "正常", "partial_unsampled": "含未覆盖工位"}.get(
            s["status"], s["status"])
        add(f"{str(s['shift_id']):<12}{s['production_seconds']:>12,.0f}"
            f"{s['false_duration_hat_seconds']:>16,.1f}"
            f"{pct(s['false_time_rate'], 3):>10}"
            f"{ci_str(s['false_time_rate_ci95'], 3):>22}"
            f"{s['dispute_seconds']:>10,.0f}  {status_cn}")
    add("")

    add("-" * 72)
    add("三、工况汇总 (按工况名称跨工位/班次合并)")
    add("-" * 72)
    add(f"{'工况':<16}{'生产秒':>12}{'时长率':>10}{'95%CI':>22}{'复核报警':>10}  状态")
    status_cn = {
        "estimated": "已估计", "sparse_estimated": "样本偏少",
        "zero_false_evidence": "有样本但零误报证据", "partial_coverage": "部分未覆盖",
        "unsampled": "未抽到",
    }
    for c in r["conditions"]:
        add(f"{c['condition']:<16}{c['production_seconds']:>12,.0f}"
            f"{pct(c['false_time_rate'], 3):>10}"
            f"{ci_str(c['false_time_rate_ci95'], 3):>22}"
            f"{c['reviewed_alarms_home']:>10d}  "
            f"{status_cn.get(c['status'], c['status'])}")
        if c["status"] in ("sparse_estimated", "zero_false_evidence") and c.get("review_wilson95"):
            wlo, whi = c["review_wilson95"]
            add(f"    └ 未加权复核样本的 Wilson 95% 精度区间(报警口径): "
                f"[{wlo * 100:.2f}%, {whi * 100:.2f}%] —— 样本少, 不应把 0 当确定结论")
    add("")

    gaps = r["coverage_gaps"]
    if gaps:
        add("-" * 72)
        add("四、未抽到 / 未覆盖的工况时段 (明确识别, 不计零误报)")
        add("-" * 72)
        for g in gaps:
            add(f"  · 班次 {g['shift_id']} / 工位 {g['station_id']} / 工况「{g['condition']}」: "
                f"生产 {sec(g['production_seconds'])}; 普查报警 {g['alarm_count']} 条 "
                f"({sec(g['alarm_seconds'])}); 原因: {g['reason']}")
        add("  这些时段在报告中给「不可估计」或识别界, 而不是自动记 0% 误报。")
        add("")

    if m["warnings"]:
        add("-" * 72)
        add("五、数据质量提示")
        add("-" * 72)
        for w in m["warnings"]:
            add(f"  ! {w}")
        add("")

    add("-" * 72)
    add("核对文件")
    add("-" * 72)
    add(f"  争议明细(每条分歧报警的双方判定与时长): {m.get('dispute_csv') or 'disputes.csv'}")
    add(f"  分层口径表(班次×工位×工况):            {m.get('strata_csv') or 'strata.csv'}")
    add(f"  逐条报警权重与软标签审计:              {m.get('audit_csv') or 'audit_alarm_weights.csv'}")
    add("")
    add("说明: 点估计用 q-HT 加权 (q=1-∏(1-p_r), 多轮覆盖只计一次); "
        "分歧报警按各复核员判定均值作为软标签并入估计, 争议时长单列; "
        "区间只含抽查抽样误差, 未覆盖工况的未知部分见识别界。")
    add("=" * 72)
    return "\n".join(out) + "\n"


def write_text_report(report: Dict[str, Any], path: str) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(render_text(report))
