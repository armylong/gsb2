"""观测记录类型：区分无观测（missing）与有界观测（exact/interval/left/right）。"""
from __future__ import annotations

import math
from dataclasses import dataclass

KINDS = ("exact", "interval", "left", "right", "missing")


@dataclass(frozen=True)
class Observation:
    """一条拉力观测。

    kind:
      exact    精确读数，value 有效
      interval 区间读数（如四舍五入），真值 ∈ [lower, upper]
      left     左删失，真值 < upper（低于仪表下限）
      right    右删失，真值 > lower（超上限，只报超量程）
      missing  无观测，不携带任何界限信息
    """

    kind: str
    lower: float = -math.inf
    upper: float = math.inf
    value: float | None = None

    def __post_init__(self):
        if self.kind not in KINDS:
            raise ValueError(f"未知观测类型: {self.kind!r}")

    @staticmethod
    def exact(x: float) -> "Observation":
        return Observation("exact", value=float(x))

    @staticmethod
    def interval(lower: float, upper: float) -> "Observation":
        lo, hi = float(lower), float(upper)
        if not lo < hi:
            raise ValueError(f"区间下界须小于上界: [{lo}, {hi}]")
        return Observation("interval", lower=lo, upper=hi)

    @staticmethod
    def below(limit: float) -> "Observation":
        """低于下限：真值 < limit。"""
        return Observation("left", upper=float(limit))

    @staticmethod
    def above(limit: float) -> "Observation":
        """高于上限：真值 > limit。"""
        return Observation("right", lower=float(limit))

    @staticmethod
    def missing() -> "Observation":
        return Observation("missing")

    @staticmethod
    def rounded(reading: float, resolution: float) -> "Observation":
        """由舍入读数构造区间：真值 ∈ [reading − res/2, reading + res/2]。"""
        if resolution <= 0:
            raise ValueError("分辨率须为正")
        half = 0.5 * float(resolution)
        return Observation.interval(float(reading) - half, float(reading) + half)

    @property
    def is_informative(self) -> bool:
        """有界观测（含精确与删失）才进入似然；missing 不进入。"""
        return self.kind != "missing"
