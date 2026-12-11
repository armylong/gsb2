"""Report assembly: JSON document and a short human-readable summary."""

from __future__ import annotations

import json
import os
import platform
import sys
from datetime import datetime, timezone
from typing import Mapping

from .estimator import ContrastResult, per_batch_interval
from .records import AggregationStats, BatchTable

METHOD = {
    "analysis_unit": "box",
    "inference_unit": "production batch",
    "repeated_tests": (
        "repeated trials on one face collapse to one face outcome (OR); "
        "a box's severity is damaged_faces / tested_faces, so repeats on a "
        "face cannot dilute a damaged face"
    ),
    "estimand": (
        "mean over paired production batches of "
        "(mean box severity packaging A - mean box severity packaging B)"
    ),
    "interval": (
        "Student-t on the k paired batch contrasts, df = k - 1; "
        "batch-level spread includes batch effects, so common batch variation "
        "is not averaged away"
    ),
    "exact_arithmetic": "fractions.Fraction for all sums and variances",
}


MAX_INFLUENCE_ROWS = 200


def build_report(
    table: BatchTable,
    stats: AggregationStats,
    results: Mapping[str, ContrastResult],
    arms: tuple[str, str] = ("A", "B"),
    alpha: float = 0.05,
    simulation: Mapping | None = None,
    inputs: list[str] | None = None,
    detail: str = "batches",
) -> dict:
    """Assemble the JSON document.

    ``detail`` controls how much per-batch material is embedded:

    * ``"batches"`` (default): every paired batch plus per-batch Welch intervals;
    * ``"summary"``: only the influence ranking and per-batch counts.  Use this
      for very large inputs, where the per-batch listing dominates both the
      file size and peak memory.
    """
    if detail not in ("batches", "summary"):
        raise ValueError(f"unknown detail level {detail!r}")
    endpoints: dict[str, dict] = {}
    for endpoint, result in results.items():
        payload = result.as_dict(include_batches=(detail == "batches"))
        payload["influence"] = payload["influence"][:MAX_INFLUENCE_ROWS]
        if detail == "summary":
            # Drop the per-batch listing before it is materialised: for inputs
            # with tens of thousands of batches this list dominates both the
            # report size and peak memory.
            payload["batches"] = []
            payload["paired_batch_intervals"] = []
            payload["detail_level"] = "summary"
        else:
            payload["detail_level"] = "batches"
            intervals = []
            for row in result.batches:
                if row.status not in ("supported", "descriptive"):
                    continue
                interval = per_batch_interval(
                    row, table.batches[row.batch], endpoint, arms, alpha
                )
                intervals.append(
                    {
                        "batch": row.batch,
                        "estimate_a_minus_b": float(row.contrast),
                        "ci95_low": None if interval is None else interval[0],
                        "ci95_high": None if interval is None else interval[1],
                        "df": None if interval is None else interval[2],
                    }
                )
            payload["paired_batch_intervals"] = intervals
        endpoints[endpoint] = payload

    targets = {
        endpoint: {
            "status": result.status,
            "reason": result.status_reason,
            "supported_target": (
                "paired production batches" if result.status == "supported" else None
            ),
            "n_units": result.k_paired_batches,
        }
        for endpoint, result in results.items()
    }

    return {
        "schema_version": 1,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "software": {
            "name": "rdreview",
            "python": sys.version.split()[0],
            "platform": platform.platform(),
        },
        "inputs": inputs or [],
        "arms": list(arms),
        "alpha": alpha,
        "method": METHOD,
        "ingestion": {
            "records": stats.records,
            "boxes": stats.boxes,
            "batches": stats.batches,
            "duplicate_box_arm_conflicts": stats.duplicate_box_arm_conflicts,
        },
        "targets": targets,
        "endpoints": endpoints,
        "simulation": simulation,
    }


def _fmt(value, digits: int = 4) -> str:
    if value is None:
        return "—"
    return f"{value:+.{digits}f}"


def _fmt_pct(value, digits: int = 1) -> str:
    if value is None:
        return "—"
    return f"{value * 100:.{digits}f}%"


MAX_LISTED = 5


def _listing(items: list[str], unit: str) -> str:
    if len(items) <= MAX_LISTED:
        return "，".join(items)
    shown = "，".join(items[:MAX_LISTED])
    return f"{shown} 等 {len(items)} 个{unit}"


def render_summary(report: Mapping) -> str:
    lines: list[str] = []
    ing = report["ingestion"]
    lines.append(
        f"读取 {ing['records']} 条试验记录 → {ing['boxes']} 个箱 → "
        f"{ing['batches']} 个生产批"
    )
    arms = report["arms"]
    for endpoint, data in report["endpoints"].items():
        label = "严重度 (损坏面/试验面)" if endpoint == "severity" else "任意返检 (箱)"
        lines.append("")
        lines.append(f"[{label}] 目标：{data['target']}")
        if data["estimate_a_minus_b"] is None:
            lines.append(f"  结论：{data['status']} — {data['status_reason']}")
            single = data.get("excluded_batches") or []
            if single:
                lines.append(f"  未参与差值估计的生产批：{_listing(single, '批')}")
            continue
        lines.append(
            f"  差值 A−B = {_fmt(data['estimate_a_minus_b'])} "
            f"95% 区间 [{_fmt(data['ci95_low'])}, {_fmt(data['ci95_high'])}]"
        )
        lines.append(
            f"  配对批次 k = {data['k_paired_batches']}，df = {data['df']}，"
            f"状态 = {data['status']}"
        )
        lines.append(f"  说明：{data['status_reason']}")
        rates = data.get("arm_rates_descriptive") or {}
        if rates:
            lines.append(
                "  单臂描述均值："
                + "，".join(f"{arm}={rates[arm]:.4f}" for arm in arms if arm in rates)
            )
        influence = sorted(
            data["influence"], key=lambda item: abs(item["shift_if_removed"]), reverse=True
        )
        if influence:
            top = influence[:MAX_LISTED]
            shown = "；".join(
                f"{i['batch']} 差 {i['contrast_a_minus_b']:+.4f}、剔除后 "
                f"{i['estimate_without_batch']:+.4f}"
                for i in top
            )
            lines.append(f"  影响最大的生产批：{shown}")
        outliers = [i for i in influence if i["flagged_outlier"]]
        if outliers:
            lines.append(
                f"  标记的离群批次 {len(outliers)} 个："
                + _listing([i["batch"] for i in outliers], "离群批")
            )
        sens = data["sensitivity_excluding_flagged"]
        if sens["estimate_a_minus_b"] is not None:
            lines.append(
                f"  剔除全部离群批次后：{_fmt(sens['estimate_a_minus_b'])} "
                f"[{_fmt(sens['ci95_low'])}, {_fmt(sens['ci95_high'])}]"
            )
        for warning in data["warnings"]:
            lines.append(f"  注意：{warning}")
    sim = report.get("simulation")
    if sim:
        lines.append("")
        lines.append("[模拟复核]")
        band = sim.get("acceptance_band") or [0.92, 0.98]
        lines.append(
            f"  种子 {sim.get('seed')}，每场景 {sim.get('replicates_per_scenario')} 次；"
            f"验收带 {band[0]:.0%}–{band[1]:.0%}"
        )
        for scenario in sim.get("scenarios", []):
            lo = _fmt_pct(scenario.get("coverage_low"))
            hi = _fmt_pct(scenario.get("coverage_high"))
            role = "功效场景" if scenario.get("role") == "power" else "同真值"
            if scenario.get("role") == "power":
                verdict = f"拒绝零假设 {_fmt_pct(scenario['power_reject_zero'])}"
            else:
                verdict = "在范围内" if scenario["within_band"] else "超出范围"
            lines.append(
                f"  [{role}] {scenario['name']}: 覆盖率 "
                f"{_fmt_pct(scenario['coverage'])} (目标 {lo}–{hi})，"
                f"平均区间宽度 {scenario['mean_width']:.4f}，{verdict}"
            )
        lines.append(f"  {sim.get('conclusion', '')}")
        if sim.get("reproduce"):
            lines.append(f"  复现：{sim['reproduce']}")
    return "\n".join(lines)


def dumps(report: Mapping) -> str:
    return json.dumps(report, ensure_ascii=False, indent=2, sort_keys=False)


def write_json(report: Mapping, path: str | os.PathLike[str]) -> None:
    """Write the report one top-level section at a time.

    The CLI uses this instead of building one giant string, so peak memory is
    the largest section rather than the whole document.
    """
    with open(path, "w", encoding="utf-8") as handle:
        handle.write("{\n")
        items = list(report.items())
        for index, (key, value) in enumerate(items):
            handle.write(f"  {json.dumps(key, ensure_ascii=False)}: ")
            json.dump(value, handle, ensure_ascii=False, indent=2)
            handle.write(",\n" if index + 1 < len(items) else "\n")
        handle.write("}\n")
