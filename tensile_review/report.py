"""按批分组的复核报告：同类材料的合并估计 + 各批实际观测信息。"""
from __future__ import annotations

from dataclasses import dataclass

from .fit import FitResult, fit
from .observations import Observation


@dataclass(frozen=True)
class Record:
    """一条带批次标签的观测记录。"""
    batch: str
    obs: Observation


def _batch_summary(obs_list: list[Observation]) -> dict:
    counts = {"exact": 0, "interval": 0, "left": 0, "right": 0, "missing": 0}
    left_limits = set()
    right_limits = set()
    resolutions = set()
    for o in obs_list:
        counts[o.kind] += 1
        if o.kind == "left":
            left_limits.add(o.upper)
        elif o.kind == "right":
            right_limits.add(o.lower)
        elif o.kind == "interval":
            resolutions.add(o.upper - o.lower)
    return {
        "n_records": len(obs_list),
        "n_informative": len(obs_list) - counts["missing"],
        "counts": counts,
        "left_censor_limits": sorted(left_limits),
        "right_censor_limits": sorted(right_limits),
        "interval_widths": sorted(resolutions),
    }


def material_report(records, fit_per_batch: bool = True) -> dict:
    """同一类材料的复核报告。

    返回:
      pooled   合并全部批次的拟合结果（可比中心 mu 与离散程度 sigma，
               含可识别性结论）
      batches  每批的实际观测构成（各类观测计数、删失界限、区间宽度），
               以及（可选）各批单独拟合结果——数据不足的批会明确标注
               参数不可识别，而不是给出看似正常的伪估计。
    """
    records = list(records)
    batches: dict[str, list[Observation]] = {}
    for r in records:
        batches.setdefault(r.batch, []).append(r.obs)

    pooled = fit([r.obs for r in records])
    batch_info = {}
    for name, obs_list in batches.items():
        info = _batch_summary(obs_list)
        if fit_per_batch:
            info["fit"] = fit(obs_list).to_dict()
        batch_info[name] = info

    return {"pooled": pooled.to_dict(), "batches": batch_info}
