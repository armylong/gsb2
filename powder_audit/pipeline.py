"""分析流水线：流式读取本地班报 -> 整数充分统计量 -> 结构化报告。

输出的报告是纯 JSON 可序列化字典，包含：

- 读取计数（总行数 / 有效 / 无效及原因）；
- 每个配方的有效样本数、总权重、四个通道（及落料偏差）的均值与波动
  （同时给 float、60 位高精度字符串和精确有理数）；
- 每个配方的两组关键关系：
  * ``scale_pair_after_temperature``：两种秤读数剔除共同温度后的偏相关
    （题目要求的核心不变量）；
  * ``humidity_drop_after_temperature``：湿度与落料偏差（B−A）剔除温度
    后的偏相关（业务问题“有多少关系与温度无关”的直接回答）；
- 跨配方的组内合并估计（对各配方中心化后的 C 量求和，等价于控制配方
  固定效应与温度）；
- 每份班报 / 每个班次的同样指标，用于证明“拆报合并 == 全批”。
"""

from __future__ import annotations

import time
from collections import Counter
from dataclasses import replace
from decimal import Decimal, getcontext
from fractions import Fraction
from pathlib import Path
from typing import Any, Optional, Sequence

from .dataset import DatasetManifest, load_manifest
from .moments import CHANNELS, RAW_CHANNELS, MomentAccumulator, ChannelScale
from .partial import CorrelationResult, partial_correlation, partial_from_crosses
from .readers import iter_records

RELATIONSHIP_KEYS = (
    ("scale_pair_after_temperature", "reading_a", "reading_b", "temperature"),
    ("humidity_drop_after_temperature", "humidity", "deviation", "temperature"),
)


def _hp(value: Fraction | Decimal | int, prec: int = 60) -> str:
    if isinstance(value, Fraction):
        ctx = getcontext()
        old = ctx.prec
        ctx.prec = prec
        try:
            dec = Decimal(value.numerator) / Decimal(value.denominator)
        finally:
            ctx.prec = old
    elif isinstance(value, int):
        dec = Decimal(value)
    else:
        dec = value
    return format(dec, ".60g")


def _exact_fraction_str(fr: Fraction) -> str:
    return str(fr.numerator) if fr.denominator == 1 else f"{fr.numerator}/{fr.denominator}"


def channel_statistics(acc: MomentAccumulator, channel: str, scale: ChannelScale) -> dict[str, Any]:
    """单个通道的均值 / 波动：tick 原始尺度 + 工程单位尺度。"""
    mean_fr = acc.mean_exact(channel)
    var_fr = acc.variance_exact(channel)
    mean_dec = Decimal(mean_fr.numerator) / Decimal(mean_fr.denominator)
    var_dec = Decimal(var_fr.numerator) / Decimal(var_fr.denominator)
    std_dec = var_dec.sqrt()
    tick_dec = Decimal(scale.tick)
    origin_dec = Decimal(scale.origin_ticks)
    eng_mean = (mean_dec - origin_dec) * tick_dec
    eng_std = std_dec * tick_dec
    return {
        "unit": scale.unit,
        "tick": scale.tick,
        "origin_ticks": scale.origin_ticks,
        "mean": float(mean_fr),
        "mean_hp": format(mean_dec, ".60g"),
        "mean_exact": _exact_fraction_str(mean_fr),
        "std": float(std_dec),
        "std_hp": format(std_dec, ".60g"),
        "variance_exact": _exact_fraction_str(var_fr),
        "mean_engineering": float(eng_mean),
        "mean_engineering_hp": format(eng_mean, ".60g"),
        "std_engineering": float(eng_std),
        "std_engineering_hp": format(eng_std, ".60g"),
    }


def total_weight_block(acc: MomentAccumulator, scale: ChannelScale) -> dict[str, Any]:
    """总权重：以 reading_a（配料秤）累计，工程单位 kg。"""
    total_ticks = acc.sum1("reading_a")
    n = acc.n
    corrected_fr = (Fraction(total_ticks) - Fraction(n) * Fraction(scale.origin_ticks)) * scale.tick_fraction()
    hp = _hp(corrected_fr)
    return {
        "channel": "reading_a",
        "unit": scale.unit or "kg",
        "total_ticks": total_ticks,
        "total_engineering": float(corrected_fr),
        "total_engineering_hp": hp,
        "total_engineering_exact": _exact_fraction_str(corrected_fr),
    }


def relationship_block(acc: MomentAccumulator) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for key, x, y, ctrl in RELATIONSHIP_KEYS:
        res: CorrelationResult = partial_correlation(acc, x, y, ctrl)
        out[key] = res.to_dict()
    return out


def _pooled_relationship(
    accs: Sequence[MomentAccumulator],
    key: str,
    x: str,
    y: str,
    control: str,
) -> dict[str, Any]:
    """跨配方组内合并：把各配方“组内中心化”的 C 量求和后再做偏相关。"""
    n_total = sum(a.n for a in accs)
    ctt = sum(a.centered_cross(control, control) for a in accs)
    cxy = sum(a.centered_cross(x, y) for a in accs)
    cxt = sum(a.centered_cross(x, control) for a in accs)
    cyt = sum(a.centered_cross(y, control) for a in accs)
    cxx = sum(a.centered_cross(x, x) for a in accs)
    cyy = sum(a.centered_cross(y, y) for a in accs)
    raw = partial_from_crosses(n_total, x, y, None, 0, cxy, 0, 0, cxx, cyy)
    # 无控制变量那次调用的 r/r_hp 就是池化普通相关，用它填充 raw 字段。
    raw = replace(raw, r_raw=raw.r, r_raw_hp=raw.r_hp)
    res = partial_from_crosses(
        n_total, x, y, control, ctt, cxy, cxt, cyt, cxx, cyy, raw=raw
    )
    block = res.to_dict()
    block["pooling"] = "sum_of_within_recipe_centered_crosses_row_weighted"
    block["caveat"] = (
        "该聚合按行加权且保留各配方原始刻度量级；高波动配方（如极端精度组）"
        "会主导合并矩。题目要求的结论以 by_recipe 各配方结果为准，"
        "班次拆合一致性以同一配方累加器的合并为准。"
    )
    return block


def analyze_path(
    input_path: str | Path,
    recipe_filter: Optional[Sequence[str]] = None,
    shift_filter: Optional[Sequence[str]] = None,
    report_filter: Optional[Sequence[str]] = None,
    manifest: Optional[DatasetManifest] = None,
) -> dict[str, Any]:
    """分析一个数据集目录 / 单个班报文件，返回报告字典。

    全程流式；除报告与少量无效样例外不保留行级数据。
    """
    started = time.perf_counter()
    input_path = Path(input_path)
    manifest = manifest or load_manifest(input_path)

    recipe_set = set(recipe_filter or ())
    shift_set = set(shift_filter or ())
    report_set = set(report_filter or ())

    recipe_accs: dict[str, MomentAccumulator] = {}
    report_accs: dict[str, MomentAccumulator] = {}
    shift_accs: dict[str, MomentAccumulator] = {}
    # 记录每个 report/shift 归属，便于报告里给出可读标签。
    report_meta: dict[str, dict[str, str]] = {}
    shift_meta: dict[str, str] = {}

    rows_read = 0
    valid = 0
    invalid = 0
    filtered = 0
    invalid_reasons: Counter[str] = Counter()
    invalid_examples: list[dict[str, Any]] = []
    files_seen: list[str] = []

    for rec in iter_records(input_path):
        rows_read += 1
        if rec.source not in files_seen:
            files_seen.append(rec.source)

        parse_error = getattr(rec, "parse_error", None)
        rid = rec.recipe_id.strip()
        sid = rec.shift_id.strip() or "未标注班次"
        bid = rec.report_id.strip() or Path(rec.source).stem

        # ---- 有效性判定 -------------------------------------------------
        reason: Optional[str] = None
        if parse_error is not None:
            reason = f"整数刻度解析失败: {parse_error}"
        elif not rid:
            reason = "缺少配方编号"
        elif manifest.recipes and rid not in manifest.recipes:
            reason = f"配方 {rid} 不在配方表中"
        if reason is not None:
            invalid += 1
            first = reason.split(":")[0]
            invalid_reasons[first] += 1
            if len(invalid_examples) < 20:
                invalid_examples.append({
                    "source": Path(rec.source).name,
                    "line_no": rec.line_no,
                    "recipe_id": rid,
                    "reason": reason,
                })
            continue

        # ---- 过滤（过滤不计入无效）-------------------------------------
        if recipe_set and rid not in recipe_set:
            filtered += 1
            continue
        if shift_set and sid not in shift_set:
            filtered += 1
            continue
        if report_set and bid not in report_set:
            filtered += 1
            continue

        valid += 1
        h = rec.values["humidity"]
        t = rec.values["temperature"]
        a = rec.values["reading_a"]
        b = rec.values["reading_b"]
        row_values = [h, t, a, b, b - a]

        ra = recipe_accs.get(rid)
        if ra is None:
            ra = MomentAccumulator(CHANNELS)
            recipe_accs[rid] = ra
        ra.add_values(row_values)

        rb = report_accs.get(bid)
        if rb is None:
            rb = MomentAccumulator(CHANNELS)
            report_accs[bid] = rb
            report_meta[bid] = {
                "source": Path(rec.source).name,
                "shift_id": sid,
                "report_id": bid,
            }
        rb.add_values(row_values)

        rs = shift_accs.get(sid)
        if rs is None:
            rs = MomentAccumulator(CHANNELS)
            shift_accs[sid] = rs
            shift_meta[sid] = sid
        rs.add_values(row_values)

    # ---- 配方级报告 -----------------------------------------------------
    by_recipe: dict[str, Any] = {}
    grand_total_fr = Fraction(0)
    for rid in sorted(recipe_accs):
        acc = recipe_accs[rid]
        recipe = manifest.recipes.get(rid)
        scales = {ch: manifest.scale_for(ch, rid) for ch in RAW_CHANNELS}
        ch_stats = {
            ch: channel_statistics(acc, ch, scales[ch]) for ch in RAW_CHANNELS
        }
        dev_scale = ChannelScale(
            unit=scales["reading_b"].unit,
            tick=scales["reading_b"].tick,
            origin_ticks=0,  # deviation=b-a 已消去共同原点
        )
        ch_stats["deviation"] = channel_statistics(acc, "deviation", dev_scale)
        weight = total_weight_block(acc, scales["reading_a"])
        grand_total_fr += Fraction(weight["total_engineering_exact"])
        by_recipe[rid] = {
            "recipe_name": recipe.name if recipe else rid,
            "n_valid": acc.n,
            "target_reading_a_ticks": recipe.target_reading_a_ticks if recipe else None,
            "total_weight": weight,
            "channels": ch_stats,
            "relationships": relationship_block(acc),
        }

    # ---- 跨配方组内合并 -------------------------------------------------
    pooled: dict[str, Any] = {"n_recipes": len(recipe_accs), "relationships": {}}
    accs_in_order = [recipe_accs[rid] for rid in sorted(recipe_accs)]
    for key, x, y, ctrl in RELATIONSHIP_KEYS:
        pooled["relationships"][key] = _pooled_relationship(accs_in_order, key, x, y, ctrl)
    pooled["n_valid_total"] = sum(a.n for a in accs_in_order)
    pooled["grand_total_weight_kg_hp"] = _hp(grand_total_fr)
    pooled["grand_total_weight_kg_float"] = float(grand_total_fr)

    # ---- 班报 / 班次报告 ------------------------------------------------
    def _compact_group(acc: MomentAccumulator, with_relationships: bool = True) -> dict[str, Any]:
        ch_stats = {
            ch: channel_statistics(acc, ch, manifest.channels.get(ch, ChannelScale(unit="")))
            for ch in RAW_CHANNELS
        }
        out: dict[str, Any] = {
            "n_valid": acc.n,
            "total_weight": total_weight_block(
                acc, manifest.channels.get("reading_a", ChannelScale(unit="kg"))
            ),
            "channels": ch_stats,
        }
        if with_relationships:
            out["relationships"] = relationship_block(acc)
        return out

    by_report = {
        bid: {**report_meta[bid], **_compact_group(acc)}
        for bid, acc in sorted(report_accs.items())
    }
    by_shift = {
        sid: {"shift_id": shift_meta[sid], **_compact_group(acc)}
        for sid, acc in sorted(shift_accs.items())
    }

    elapsed = time.perf_counter() - started
    return {
        "schema_version": 1,
        "tool": "powder_audit",
        "input": {
            "path": str(input_path.resolve() if input_path.exists() else input_path),
            "files": [str(Path(f)) for f in files_seen],
            "recipe_filter": sorted(recipe_set) or None,
            "shift_filter": sorted(shift_set) or None,
            "report_filter": sorted(report_set) or None,
        },
        "counts": {
            "files": len(files_seen),
            "rows_read": rows_read,
            "valid": valid,
            "invalid": invalid,
            "filtered_out": filtered,
            "invalid_reasons": dict(invalid_reasons),
            "invalid_examples": invalid_examples,
            "n_recipes": len(recipe_accs),
            "n_reports": len(report_accs),
            "n_shifts": len(shift_accs),
        },
        "channel_definitions": {
            ch: {
                "label": manifest.labels.get(ch, ch),
                "unit": manifest.channels[ch].unit if ch in manifest.channels else "",
                "tick": manifest.channels[ch].tick if ch in manifest.channels else "1",
            }
            for ch in CHANNELS
        },
        "by_recipe": by_recipe,
        "within_recipe_pooled": pooled,
        "by_report": by_report,
        "by_shift": by_shift,
        "timing_seconds": round(elapsed, 6),
    }
