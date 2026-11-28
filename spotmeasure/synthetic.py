"""合成灰度图生成与内置样例。

生成模型与 fitter 一致：圆高斯光点 + 平面背景 + 高斯噪声，可加饱和。
内置样例同时给出已知真值（中心、亮度、宽度），供 scripts/validate.py 核对。
"""

from __future__ import annotations

import numpy as np

from .models import GenConfig, SpotSpec


def gaussian_spot(x: np.ndarray, y: np.ndarray, spot: SpotSpec) -> np.ndarray:
    return spot.amplitude * np.exp(
        -0.5 * ((x - spot.cx) ** 2 + (y - spot.cy) ** 2) / spot.sigma**2
    )


def clean_image(config: GenConfig) -> np.ndarray:
    """无噪声、未饱和的理想图（float64），用于真值核对。"""
    h, w = config.height, config.width
    xx, yy = np.meshgrid(np.arange(w), np.arange(h))
    b0, bx, by = config.background
    img = (b0 + bx * xx + by * yy).astype(np.float64, copy=True)
    for spot in config.spots:
        img += gaussian_spot(xx, yy, spot)
    return img


def generate_image(config: GenConfig) -> np.ndarray:
    """按配置生成带噪声、可带饱和的 uint16 灰度图。"""
    rng = np.random.default_rng(config.seed)
    img = clean_image(config)
    if config.noise_sigma > 0:
        img = img + rng.normal(0.0, config.noise_sigma, size=img.shape)
    if config.saturation_level is not None:
        img = np.minimum(img, config.saturation_level)
    img = np.clip(np.rint(img), 0, 65535)
    return img.astype(np.uint16)


# --- 内置样例 ---------------------------------------------------------------

def preset_well_separated() -> GenConfig:
    """间距够大的两颗，正常应判两颗且读数接近真值。"""
    return GenConfig(
        height=64,
        width=64,
        spots=[
            SpotSpec(cx=22.0, cy=26.0, amplitude=120.0, sigma=2.4),
            SpotSpec(cx=42.0, cy=38.0, amplitude=90.0, sigma=2.0),
        ],
        background=(24.0, 0.12, -0.05),
        noise_sigma=1.6,
        seed=101,
    )


def preset_close_pair() -> GenConfig:
    """靠得很近的两颗（间距约 0.85σ，噪声接近分辨极限），应提示不确定。"""
    return GenConfig(
        height=64,
        width=64,
        spots=[
            SpotSpec(cx=30.0, cy=32.0, amplitude=90.0, sigma=2.2),
            SpotSpec(cx=31.8, cy=32.5, amplitude=60.0, sigma=2.0),
        ],
        background=(24.0, 0.10, 0.04),
        noise_sigma=4.0,
        seed=202,
    )


def preset_edge_spot() -> GenConfig:
    """一颗贴边光点，ROI 贴边时中心仍应稳定、不跑到画幅外很远。"""
    return GenConfig(
        height=64,
        width=64,
        spots=[SpotSpec(cx=1.4, cy=30.0, amplitude=100.0, sigma=2.2)],
        background=(20.0, 0.0, 0.08),
        noise_sigma=1.5,
        seed=303,
    )


def preset_saturated() -> GenConfig:
    """饱和光点：忽略饱和像素后仍应给出合理中心。"""
    return GenConfig(
        height=64,
        width=64,
        spots=[
            SpotSpec(cx=24.0, cy=28.0, amplitude=220.0, sigma=2.3),
            SpotSpec(cx=38.0, cy=36.0, amplitude=80.0, sigma=2.0),
        ],
        background=(24.0, 0.0, 0.0),
        noise_sigma=1.5,
        saturation_level=160.0,
        seed=404,
    )


def preset_uncertain_weak() -> GenConfig:
    """暗弱且贴得近的一对，信噪比低，应提示不确定。"""
    return GenConfig(
        height=64,
        width=64,
        spots=[
            SpotSpec(cx=30.0, cy=32.0, amplitude=14.0, sigma=1.7),
            SpotSpec(cx=32.4, cy=32.8, amplitude=12.0, sigma=1.6),
        ],
        background=(24.0, 0.0, 0.0),
        noise_sigma=2.5,
        seed=505,
    )


PRESETS: dict[str, tuple[str, callable]] = {
    "well_separated": ("间距够大的两颗（应判两颗）", preset_well_separated),
    "close_pair": ("靠得很近的两颗（应提示不确定）", preset_close_pair),
    "edge_spot": ("贴边光点（中心允许轻微越界）", preset_edge_spot),
    "saturated": ("含饱和光点（可忽略饱和像素）", preset_saturated),
    "uncertain_weak": ("暗弱近邻（应提示不确定）", preset_uncertain_weak),
}


def truth_rois(config: GenConfig) -> list[tuple[SpotSpec, tuple[int, int, int, int]]]:
    """根据光点位置给出建议 ROI（半开区间），ROI 至少 11x11。"""
    out = []
    for spot in config.spots:
        half = max(6, int(np.ceil(3.2 * spot.sigma)))
        x0 = max(0, int(np.floor(spot.cx)) - half)
        y0 = max(0, int(np.floor(spot.cy)) - half)
        x1 = min(config.width, int(np.ceil(spot.cx)) + half + 1)
        y1 = min(config.height, int(np.ceil(spot.cy)) + half + 1)
        out.append((spot, (x0, y0, x1, y1)))
    return out
