"""核心拟合的单元测试（不依赖 Qt）。"""

from __future__ import annotations

import math

import numpy as np

from spotmeasure.fitter import (
    analyze_region,
    fit_model,
)
from spotmeasure.models import FitSettings, GenConfig, Roi, SpotSpec
from spotmeasure.synthetic import (
    preset_close_pair,
    preset_edge_spot,
    preset_saturated,
    preset_uncertain_weak,
    preset_well_separated,
    generate_image,
)


def _settings(**kw) -> FitSettings:
    base = dict(n_bootstrap=30, bootstrap_seed=11)
    base.update(kw)
    return FitSettings(**base)


def test_well_separated_recovers_truth_and_prefers_two():
    cfg = preset_well_separated()
    img = generate_image(cfg)
    # 包住两颗的大 ROI
    roi = Roi(8, 10, 56, 54)
    result = analyze_region(img, roi, _settings())

    assert result.one.success and result.two.success
    assert result.recommendation == "two_spot"

    fitted = sorted(result.two.spots, key=lambda s: s.cx)
    truth = sorted(cfg.spots, key=lambda s: s.cx)
    for sp, t in zip(fitted, truth):
        assert math.hypot(sp.cx - t.cx, sp.cy - t.cy) < 0.35
        assert abs(sp.amplitude - t.amplitude) / t.amplitude < 0.15
        assert abs(sp.sigma - t.sigma) / t.sigma < 0.2

    # 子像素中心：真值含小数时结果也应落在非整数位置
    assert any(abs(sp.cx - round(sp.cx)) > 1e-3 for sp in fitted)


def test_subpixel_center():
    cfg = GenConfig(
        height=40, width=40,
        spots=[SpotSpec(cx=17.37, cy=20.62, amplitude=90.0, sigma=2.1)],
        background=(15.0, 0.0, 0.0), noise_sigma=1.0, seed=9,
    )
    img = generate_image(cfg)
    result = analyze_region(img, Roi(6, 9, 29, 32), _settings(bootstrap_seed=9))
    sp = result.one.spots[0]
    assert math.hypot(sp.cx - 17.37, sp.cy - 20.62) < 0.25
    assert abs(sp.sigma - 2.1) / 2.1 < 0.15
    # 中心确实落在像素之间
    assert abs(sp.cx - round(sp.cx)) > 0.1


def test_close_pair_is_flagged_uncertain_or_two_with_reasons():
    cfg = preset_close_pair()
    img = generate_image(cfg)
    result = analyze_region(img, Roi(18, 20, 46, 46), _settings())
    # 不允许悄悄只按分数定结论：必须给出原因
    assert result.reasons
    if result.recommendation == "two_spot":
        assert result.two.success
        sep = math.hypot(
            result.two.spots[0].cx - result.two.spots[1].cx,
            result.two.spots[0].cy - result.two.spots[1].cy,
        )
        assert sep < 4.5
    else:
        assert result.recommendation in ("ambiguous", "one_spot")
        # 两颗读数仍被保留
        assert result.two is not None and result.two.success


def test_uncertain_weak_is_not_confident_two_spot():
    cfg = preset_uncertain_weak()
    img = generate_image(cfg)
    result = analyze_region(img, Roi(18, 20, 46, 45), _settings())
    assert result.recommendation in ("ambiguous", "one_spot")
    assert any(
        r in result.reasons
        for r in ("f_not_significant", "improvement_small", "bootstrap_collapse",
                  "bootstrap_center_drift", "unresolved", "low_amplitude",
                  "bic_not_support")
    )


def test_edge_spot_center_stays_near_image():
    cfg = preset_edge_spot()
    img = generate_image(cfg)
    # ROI 直接贴左边界
    roi = Roi(0, 18, 12, 42)
    result = analyze_region(img, roi, _settings())
    assert result.one.success
    sp = result.one.spots[0]
    # 中心可轻微越界，但绝不能跑到远离画幅的位置
    assert sp.cx > -1.0
    assert abs(sp.cy - 30.0) < 0.6
    assert abs(sp.cx - 1.4) < 0.6


def test_saturated_ignored_still_estimates_center():
    cfg = preset_saturated()
    img = generate_image(cfg)
    roi = Roi(10, 14, 38, 42)
    level = cfg.saturation_level

    ignored = analyze_region(img, roi, _settings(ignore_saturated=True, saturation_level=level))
    included = analyze_region(img, roi, _settings(ignore_saturated=False, saturation_level=level))

    assert ignored.two.n_saturated > 0 or ignored.one.n_saturated > 0
    assert ignored.one.success
    sp = ignored.one.spots[0]
    assert math.hypot(sp.cx - 24.0, sp.cy - 28.0) < 0.8

    # 忽略饱和像素后幅度估计应比强行纳入更接近真实幅度（不被截断压低）
    fit_ignored = ignored.one.spots[0]
    fit_included = included.one.spots[0]
    assert fit_ignored.amplitude >= fit_included.amplitude * 0.9


def test_insufficient_data_fails_gracefully():
    cfg = preset_well_separated()
    img = generate_image(cfg)
    # 2x2 ROI 想拟合两颗（11 个参数），必然信息不足
    result = analyze_region(img, Roi(0, 0, 2, 2), _settings())
    assert result.recommendation == "failed"
    assert result.reasons == ["both_failed"]
    assert result.two.success is False
    assert "insufficient_data" in result.two.flags


def test_background_gradient_is_absorbed():
    cfg = GenConfig(
        height=48, width=48,
        spots=[SpotSpec(cx=24.0, cy=24.0, amplitude=80.0, sigma=2.2)],
        background=(30.0, 0.8, -0.5), noise_sigma=1.2, seed=13,
    )
    img = generate_image(cfg)
    result = analyze_region(img, Roi(10, 10, 38, 38), _settings())
    sp = result.one.spots[0]
    assert math.hypot(sp.cx - 24.0, sp.cy - 24.0) < 0.35
    b0, bx, by = result.one.background
    assert abs(bx - 0.8) < 0.25
    assert abs(by + 0.5) < 0.25


def test_residual_and_model_shapes_match_roi():
    cfg = preset_well_separated()
    img = generate_image(cfg)
    roi = Roi(8, 10, 30, 34)
    fit = fit_model(img, roi, 1, _settings())
    assert fit.model_image.shape == (roi.height, roi.width)
    assert fit.residual.shape == (roi.height, roi.width)
    assert fit.used_mask.shape == (roi.height, roi.width)


def test_center_bounds_prevent_runaway_when_no_peak():
    # 纯噪声平坦场，两颗模型不应把中心甩到远处
    rng = np.random.default_rng(0)
    img = rng.normal(50, 1.0, size=(40, 40))
    result = analyze_region(img, Roi(5, 5, 35, 35), _settings())
    assert result.two.success
    for sp in result.two.spots:
        assert -1.0 <= sp.cx <= 41.0
        assert -1.0 <= sp.cy <= 41.0


def test_single_spot_prefers_one_model():
    cfg = GenConfig(
        height=40, width=40,
        spots=[SpotSpec(cx=20.0, cy=20.0, amplitude=70.0, sigma=2.0)],
        background=(20.0, 0.0, 0.0), noise_sigma=1.2, seed=17,
    )
    img = generate_image(cfg)
    result = analyze_region(img, Roi(8, 8, 32, 32), _settings())
    assert result.recommendation in ("one_spot", "ambiguous")


def test_integer_valued_background_does_not_crash():
    # 背景常数为整数时 clean_image 必须仍是浮点（回归测试）
    cfg = GenConfig(
        height=32, width=32,
        spots=[SpotSpec(cx=16, cy=16, amplitude=50, sigma=2.0)],
        background=(30, 0, 0), noise_sigma=1.0, seed=3,
    )
    img = generate_image(cfg)
    result = analyze_region(img, Roi(6, 6, 26, 26), _settings())
    assert result.one.success


def test_auto_saturation_level_from_integer_dtype():
    cfg = GenConfig(
        height=48, width=48,
        spots=[SpotSpec(cx=24, cy=24, amplitude=80000, sigma=2.2)],
        background=(100, 0, 0), noise_sigma=20, saturation_level=65535.0, seed=1,
    )
    img = generate_image(cfg)
    # 不显式给电平，应按 uint16 满量程自动识别饱和像素
    result = analyze_region(img, Roi(12, 12, 36, 36), _settings(saturation_level=None))
    assert result.one.n_saturated > 0
    assert "saturated_ignored" in result.one.flags
