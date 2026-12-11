"""输入解析、规范化与分批合并。

规范化规则（保证顺序无关、分批无关、单位无关）：
* 强度支撑点换算为每时段剂量（J/m2）后按数值排序，相同数值的权重合并；
  权重只在所有批次合并完成后归一化一次，因此同一分布整体录入与分批
  录入得到逐位相同的结果；
* 失色边界换算为 J/m2 后排序，重复值保留（每块样板一次判定）；
* 同名配方跨批次合并：强度支撑点与失色边界分别拼接后再规范化；
* 随机种子由规范化内容的 SHA-256 派生，浮点按 12 位有效数字落盘，
  因此换算路径在最后一位二进制上的差异不会影响结论。
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass

from .units import intensity_factor, dose_factor


@dataclass(frozen=True)
class Period:
    """约定曝晒周期：slots 个独立同分布时段，每时段 slot_seconds 秒。"""

    slots: int
    slot_seconds: float

    def __post_init__(self):
        if not isinstance(self.slots, int) or self.slots < 1:
            raise ValueError(f"period.slots 必须是正整数，得到 {self.slots!r}")
        if not self.slot_seconds > 0:
            raise ValueError(f"period.slot_seconds 必须为正，得到 {self.slot_seconds!r}")


@dataclass(frozen=True)
class Formula:
    """一个配方的规范化输入。

    support: ((每时段剂量 J/m2, 概率), ...)，按剂量排序，概率归一化。
    thresholds: 失色边界（J/m2），升序，每块样板一条。
    """

    name: str
    support: tuple
    thresholds: tuple

    @property
    def n_panels(self):
        return len(self.thresholds)

    def canonical_payload(self, period: Period) -> str:
        """规范化 JSON 字符串，用于派生确定性种子。"""
        obj = {
            "name": self.name,
            "slots": period.slots,
            "slot_seconds": _canon_float(period.slot_seconds),
            "support": [[_canon_float(y), _canon_float(p)] for y, p in self.support],
            "thresholds": [_canon_float(t) for t in self.thresholds],
        }
        return json.dumps(obj, sort_keys=True, ensure_ascii=False)

    def seed(self, period: Period) -> int:
        digest = hashlib.sha256(self.canonical_payload(period).encode("utf-8")).digest()
        return int.from_bytes(digest[:8], "little")


@dataclass
class _RawFormula:
    name: str
    points: list  # [(dose_per_slot, raw_weight)]，未归一化
    thresholds: list


def _canon_float(x):
    """12 位有效数字规范化，吸收单位换算路径的末位差异。"""
    return float(f"{float(x):.12g}")


def _normalize_support(points):
    """points: [(dose_per_slot, weight)] -> 排序、按值合并、归一化。"""
    merged = {}
    for y, w in points:
        if not y >= 0:
            raise ValueError(f"每时段剂量必须非负，得到 {y}")
        if not w > 0:
            raise ValueError(f"强度分布的权重必须为正，得到 {w}")
        key = _canon_float(y)
        merged[key] = merged.get(key, 0.0) + float(w)
    items = sorted(merged.items())
    total = sum(w for _, w in items)
    return tuple((y, w / total) for y, w in items)


def _parse_raw(cfg: dict) -> tuple[Period, list[_RawFormula]]:
    """解析单批配置为未归一化的中间形式（不在此归一化强度权重）。"""
    p = cfg.get("period")
    if not p:
        raise ValueError("配置缺少 'period'：{'slots': 时段数, 'slot_seconds': 每时段秒数}")
    period = Period(slots=int(p["slots"]), slot_seconds=float(p["slot_seconds"]))
    raw = cfg.get("formulas")
    if not raw:
        raise ValueError("配置缺少 'formulas'（至少一个配方）")
    merged: dict[str, _RawFormula] = {}
    order = []
    for f in raw:
        name = str(f["name"])
        if name not in merged:
            merged[name] = _RawFormula(name=name, points=[], thresholds=[])
            order.append(name)
        iu = intensity_factor(f.get("intensity_unit", "W/m2"))
        tu = dose_factor(f.get("threshold_unit", "J/m2"))
        for pt in f["intensity"]:
            if isinstance(pt, dict):
                v, w = float(pt["value"]), float(pt.get("weight", 1.0))
            else:
                v, w = float(pt), 1.0
            merged[name].points.append((v * iu * period.slot_seconds, w))
        for t in f["thresholds"]:
            merged[name].thresholds.append(float(t) * tu)
    return period, [merged[n] for n in order]


def _finalize(raws: list[_RawFormula]) -> list[Formula]:
    formulas = []
    for r in raws:
        sup = _normalize_support(r.points)
        # 边界同样按 12 位有效数字规范化：换单位录入得到逐位相同的输入
        ths = tuple(sorted(_canon_float(t) for t in r.thresholds))
        if not ths:
            raise ValueError(f"配方 {r.name!r} 没有失色边界（至少需要一块样板）")
        formulas.append(Formula(name=r.name, support=sup, thresholds=ths))
    return formulas


def parse_config(cfg: dict) -> tuple[Period, list[Formula]]:
    """解析单批配置。"""
    period, raws = _parse_raw(cfg)
    return period, _finalize(raws)


def merge_configs(configs: list[dict]) -> tuple[Period, list[Formula]]:
    """合并多批录入：原始（未归一化）数据按配方名拼接后统一规范化。

    因此同一份数据整体录入、任意分批录入、任意顺序录入，得到的
    Formula 完全相同，后续估计逐位一致。
    """
    if not configs:
        raise ValueError("至少需要一批输入")
    periods = []
    merged: dict[str, _RawFormula] = {}
    order = []
    for cfg in configs:
        period, raws = _parse_raw(cfg)
        periods.append(period)
        for r in raws:
            if r.name not in merged:
                merged[r.name] = _RawFormula(name=r.name, points=[], thresholds=[])
                order.append(r.name)
            merged[r.name].points.extend(r.points)
            merged[r.name].thresholds.extend(r.thresholds)
    first = periods[0]
    for p in periods[1:]:
        if p != first:
            raise ValueError(f"各批的 period 不一致：{first} vs {p}")
    return first, _finalize([merged[n] for n in order])
