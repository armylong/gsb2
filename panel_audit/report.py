"""逐组与整批复核报告 (纯文本 + JSON)。"""

from __future__ import annotations

import json
from dataclasses import asdict

from .model import GroupEstimate


def _mask_station_names(mask: int, stations: tuple[str, ...]) -> str:
    names = [st for j, st in enumerate(stations) if mask & (1 << j)]
    return "+".join(names) if names else "(无任何台发现)"


def _pairwise_overlap(
    patterns: dict[int, int], stations: tuple[str, ...]
) -> list[tuple[str, int]]:
    """任意两台共同发现的不同压痕数 (同台内补报已在去重阶段剔除)。"""
    k = len(stations)
    out = []
    for a in range(k):
        for b in range(a + 1, k):
            both = 1 << a | 1 << b
            count = sum(n for mask, n in patterns.items() if mask & both == both)
            out.append((f"{stations[a]} ∩ {stations[b]}", count))
    return out


def render_text(results: list[GroupEstimate], stats: dict[str, int]) -> str:
    lines: list[str] = []
    lines.append("=" * 72)
    lines.append("饰面板压痕多检台复核报告 (捕获-再捕获 M_t 模型)")
    lines.append("=" * 72)
    lines.append(
        f"读入记录 {stats['rows']} 行, 其中补报重复 {stats['duplicate_rows']} 行; "
        f"{stats['groups_with_records']}/{len(results)} 个组有发现记录"
    )
    lines.append("")

    estimable = [r for r in results if r.estimable]
    bounded = [r for r in results if not r.estimable]

    for r in results:
        lines.append("-" * 72)
        lines.append(f"组 {r.group_id}  参加检台 ({len(r.stations)}): {', '.join(r.stations)}")
        lines.append(f"  实际看到的不同压痕数 M = {r.distinct}")
        # 各检台: 单独发现 / 参与共同发现 / 边际总数
        for j, st in enumerate(r.stations):
            bit = 1 << j
            solo = r.patterns.get(bit, 0)
            joint = sum(
                n for mask, n in r.patterns.items() if mask & bit and mask != bit
            )
            lines.append(
                f"  - {st}: 边际发现 {r.marginals[j]} "
                f"(单独发现 {solo}, 与其他台共同发现 {joint})"
            )
        overlaps = _pairwise_overlap(r.patterns, r.stations)
        if overlaps:
            lines.append(
                "  两两共同发现: "
                + ", ".join(f"{name}={n}" for name, n in overlaps)
            )
        lines.append("  发现模式明细 (压痕数: 检台组合):")
        if r.patterns:
            for mask, n in sorted(r.patterns.items(), key=lambda kv: (-kv[1], kv[0])):
                lines.append(f"      {n:>8d}  {_mask_station_names(mask, r.stations)}")
        else:
            lines.append("      (该组无任何发现记录; 参加检台均为零发现)")

        if r.estimable:
            assert r.total_hat is not None and r.p_hat is not None
            phat = ", ".join(
                f"{st} p̂={p:.4f}" for st, p in zip(r.stations, r.p_hat)
            )
            lines.append(f"  [可估计] 压痕总数 N̂ = {r.total_hat}")
            lines.append(f"           尚未发现 f̂₀ = {r.unseen_hat}")
            lines.append(
                f"           N 的 95% 区间 = [{r.ci95_low}, {r.ci95_high}], "
                f"未发现 95% 区间 = [{r.unseen_ci95_low}, {r.unseen_ci95_high}]"
            )
            lines.append(f"           各台发现机会: {phat}")
        else:
            lines.append(f"  [仅下限] {r.note}")
            lines.append(f"           可确认压痕总数 N ≥ {r.lower_bound}")
        lines.append("")

    # ---- 整批汇总 ----
    lines.append("=" * 72)
    lines.append("整批汇总")
    lines.append("=" * 72)
    lines.append(
        f"可估计组 {len(estimable)} 个: {', '.join(r.group_id for r in estimable) or '(无)'}"
    )
    lines.append(
        f"仅能给下限的组 {len(bounded)} 个: "
        f"{', '.join(r.group_id for r in bounded) or '(无)'}"
    )
    m_sum = sum(r.distinct for r in results)
    lines.append(f"全批已确认的不同压痕数 ΣM = {m_sum}")

    est_m = sum(r.distinct for r in estimable)
    est_n = sum(r.total_hat or 0 for r in estimable)
    est_unseen = sum(r.unseen_hat or 0 for r in estimable)
    ci_lo = sum(r.ci95_low or 0 for r in estimable)
    ci_hi = sum(r.ci95_high or 0 for r in estimable)
    bound_m = sum(r.distinct for r in bounded)

    lines.append(
        f"可估计组合计: 已见 {est_m}, 估计总数 ΣN̂ = {est_n}, "
        f"估计尚未发现 {est_unseen}"
    )
    lines.append(f"  可估计组总数 95% 区间 = [{ci_lo}, {ci_hi}] (各组区间独立相加)")
    lines.append(
        f"仅下限组合计硬下界 ΣM = {bound_m}; 这些组的未发现数量无法给出有限上界"
    )
    lines.append(
        f"全批压痕总数: 点估计 {est_n + bound_m} (仅可估计组给估计, 下限组按其硬下界计入), "
        f"硬下界 {m_sum}; 把可估计组的 95% 区间与下限组硬下界相加得 "
        f"[{ci_lo + bound_m}, {ci_hi + bound_m}], 该区间不含下限组的未发现缺口"
    )
    lines.append(
        "注: 可估计组的区间不受其他组缺数据影响; 下限组永远不会被算进估计。"
    )
    return "\n".join(lines) + "\n"


def render_json(results: list[GroupEstimate], stats: dict[str, int]) -> str:
    payload = {
        "read_stats": stats,
        "groups": [
            {
                **asdict(r),
                "stations": list(r.stations),
                "marginals": list(r.marginals),
                "p_hat": list(r.p_hat) if r.p_hat is not None else None,
                "patterns": {str(mask): n for mask, n in r.patterns.items()},
            }
            for r in results
        ],
        "batch_summary": _batch_summary(results),
    }
    return json.dumps(payload, ensure_ascii=False, indent=2)


def _batch_summary(results: list[GroupEstimate]) -> dict:
    estimable = [r for r in results if r.estimable]
    bounded = [r for r in results if not r.estimable]
    return {
        "n_groups": len(results),
        "estimable_groups": [r.group_id for r in estimable],
        "lower_bound_only_groups": [r.group_id for r in bounded],
        "observed_distinct_total": sum(r.distinct for r in results),
        "estimable_observed": sum(r.distinct for r in estimable),
        "estimated_total": sum(r.total_hat or 0 for r in estimable),
        "estimated_unseen": sum(r.unseen_hat or 0 for r in estimable),
        "estimated_total_ci95": [
            sum(r.ci95_low or 0 for r in estimable),
            sum(r.ci95_high or 0 for r in estimable),
        ],
        "lower_bound_groups_hard_floor": sum(r.distinct for r in bounded),
        "batch_total_point_estimate_plus_floors": sum(
            (r.total_hat or r.distinct) for r in results
        ),
        "batch_hard_lower_bound": sum(r.distinct for r in results),
    }
