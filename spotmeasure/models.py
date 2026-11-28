"""核心数据结构。全部使用原图坐标（x 向右、y 向下，像素中心为整数）。"""

from __future__ import annotations

import math
from dataclasses import dataclass, field, asdict
from typing import Optional


def json_sanitize(obj):
    """递归把 NaN/Inf 转成 None，保证输出严格合法 JSON。"""
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: json_sanitize(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [json_sanitize(v) for v in obj]
    return obj


def _f(value, default=float("nan")) -> float:
    """JSON 读回时把 None（原 NaN/Inf）还原为浮点默认值。"""
    return float(value) if value is not None else default


@dataclass
class SpotSpec:
    """合成图中的一个内置光点。"""

    cx: float
    cy: float
    amplitude: float
    sigma: float


@dataclass
class GenConfig:
    """合成灰度图配置。背景为平面 b0 + bx*x + by*y。"""

    height: int = 64
    width: int = 64
    spots: list[SpotSpec] = field(default_factory=list)
    background: tuple[float, float, float] = (20.0, 0.0, 0.0)
    noise_sigma: float = 1.5
    saturation_level: Optional[float] = None
    seed: int = 1

    def to_dict(self) -> dict:
        d = asdict(self)
        d["spots"] = [asdict(s) for s in self.spots]
        return d

    @classmethod
    def from_dict(cls, d: dict) -> "GenConfig":
        return cls(
            height=int(d["height"]),
            width=int(d["width"]),
            spots=[SpotSpec(**s) for s in d.get("spots", [])],
            background=tuple(d.get("background", (20.0, 0.0, 0.0))),
            noise_sigma=float(d.get("noise_sigma", 1.5)),
            saturation_level=d.get("saturation_level"),
            seed=int(d.get("seed", 1)),
        )


@dataclass
class Roi:
    """分析区，半开整数区间 [x0, x1) x [y0, y1)。"""

    x0: int
    y0: int
    x1: int
    y1: int

    @property
    def width(self) -> int:
        return self.x1 - self.x0

    @property
    def height(self) -> int:
        return self.y1 - self.y0

    def clipped(self, h: int, w: int) -> "Roi":
        return Roi(
            max(0, min(self.x0, w)),
            max(0, min(self.y0, h)),
            max(0, min(self.x1, w)),
            max(0, min(self.y1, h)),
        )

    def is_valid(self) -> bool:
        return self.x1 > self.x0 and self.y1 > self.y0

    def to_dict(self) -> dict:
        return asdict(self)

    @classmethod
    def from_dict(cls, d: dict) -> "Roi":
        return cls(**{k: int(d[k]) for k in ("x0", "y0", "x1", "y1")})


@dataclass
class FitSettings:
    """每个分析区各自的拟合参数。"""

    ignore_saturated: bool = True
    saturation_level: Optional[float] = None
    n_bootstrap: int = 40
    bootstrap_seed: int = 7

    def to_dict(self) -> dict:
        return asdict(self)

    @classmethod
    def from_dict(cls, d: dict) -> "FitSettings":
        return cls(**{k: v for k, v in d.items() if k in cls.__dataclass_fields__})


@dataclass
class SpotReading:
    """单颗光点的读数与标准误。"""

    amplitude: float
    cx: float
    cy: float
    sigma: float
    amplitude_se: float = 0.0
    cx_se: float = 0.0
    cy_se: float = 0.0
    sigma_se: float = 0.0
    center_outside_image: bool = False
    width_at_bound: bool = False
    amplitude_at_bound: bool = False

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class FitResult:
    """一颗或两颗模型的一次拟合结果。"""

    success: bool
    n_spots: int
    n_pixels: int = 0
    n_used: int = 0
    n_saturated: int = 0
    background: tuple[float, float, float] = (0.0, 0.0, 0.0)
    spots: list[SpotReading] = field(default_factory=list)
    rss: float = float("nan")
    rmse: float = float("nan")
    r_squared: float = float("nan")
    bic: float = float("nan")
    condition_number: float = float("nan")
    collapse_fraction: float = 0.0
    bootstrap_center_std: list[float] = field(default_factory=list)
    bootstrap_amplitude_std: list[float] = field(default_factory=list)
    bootstrap_sigma_std: list[float] = field(default_factory=list)
    flags: list[str] = field(default_factory=list)
    error: Optional[str] = None
    # 以下为 ROI 形状的数组，不参与 JSON 持久化
    model_image: Optional[object] = None
    residual: Optional[object] = None
    used_mask: Optional[object] = None

    def to_dict(self) -> dict:
        d = asdict(self)
        for key in ("model_image", "residual", "used_mask"):
            d.pop(key, None)
        return json_sanitize(d)

    @classmethod
    def from_dict(cls, d: dict) -> "FitResult":
        d = dict(d)
        for key in ("model_image", "residual", "used_mask"):
            d.pop(key, None)
        d["spots"] = [SpotReading(**s) for s in d.get("spots", [])]
        d["background"] = tuple(d.get("background", (0.0, 0.0, 0.0)))
        for key in (
            "rss", "rmse", "r_squared", "bic", "condition_number",
            "collapse_fraction",
        ):
            if key in d:
                d[key] = _f(d[key])
        for key in ("bootstrap_center_std", "bootstrap_amplitude_std", "bootstrap_sigma_std"):
            d[key] = [_f(v) for v in d.get(key, [])]
        return cls(**d)


@dataclass
class RegionResult:
    """一个分析区同时跑一颗/两颗模型后的综合结论。"""

    roi: Roi
    one: Optional[FitResult]
    two: Optional[FitResult]
    recommendation: str = "failed"  # one_spot / two_spot / ambiguous / failed
    reasons: list[str] = field(default_factory=list)
    f_statistic: float = float("nan")
    f_pvalue: float = float("nan")
    relative_improvement: float = float("nan")
    settings: Optional[FitSettings] = None

    def to_dict(self) -> dict:
        return {
            "roi": self.roi.to_dict(),
            "one": self.one.to_dict() if self.one else None,
            "two": self.two.to_dict() if self.two else None,
            "recommendation": self.recommendation,
            "reasons": list(self.reasons),
            "f_statistic": _json_safe(self.f_statistic),
            "f_pvalue": _json_safe(self.f_pvalue),
            "relative_improvement": _json_safe(self.relative_improvement),
            "settings": self.settings.to_dict() if self.settings else None,
        }

    @classmethod
    def from_dict(cls, d: dict) -> "RegionResult":
        return cls(
            roi=Roi.from_dict(d["roi"]),
            one=FitResult.from_dict(d["one"]) if d.get("one") else None,
            two=FitResult.from_dict(d["two"]) if d.get("two") else None,
            recommendation=d.get("recommendation", "failed"),
            reasons=list(d.get("reasons", [])),
            f_statistic=_f(d.get("f_statistic")),
            f_pvalue=_f(d.get("f_pvalue")),
            relative_improvement=_f(d.get("relative_improvement")),
            settings=FitSettings.from_dict(d["settings"]) if d.get("settings") else None,
        )


@dataclass
class RegionRecord:
    """可保存的分析区：框、参数与最近一次结果。"""

    region_id: str
    name: str
    roi: Roi
    settings: FitSettings
    result: Optional[RegionResult] = None
    stale: bool = False

    def to_dict(self) -> dict:
        return {
            "region_id": self.region_id,
            "name": self.name,
            "roi": self.roi.to_dict(),
            "settings": self.settings.to_dict(),
            "result": self.result.to_dict() if self.result else None,
            "stale": self.stale,
        }

    @classmethod
    def from_dict(cls, d: dict) -> "RegionRecord":
        return cls(
            region_id=d["region_id"],
            name=d["name"],
            roi=Roi.from_dict(d["roi"]),
            settings=FitSettings.from_dict(d.get("settings", {})),
            result=RegionResult.from_dict(d["result"]) if d.get("result") else None,
            stale=bool(d.get("stale", False)),
        )


def _json_safe(v):
    try:
        import math

        if v is None or math.isnan(v) or math.isinf(v):
            return None
    except (TypeError, ValueError):
        pass
    return v
