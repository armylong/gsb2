"""本地验证：用内置样例的已知中心/亮度/宽度核对拟合误差，并检查不确定情形。

用法：
    .venv/bin/python -m scripts.validate
退出码 0 表示所有硬性断言通过。
"""

from __future__ import annotations

import math
import sys

from spotmeasure.fitter import analyze_region, spot_separation
from spotmeasure.models import FitSettings, Roi, SpotSpec
from spotmeasure.synthetic import (
    PRESETS,
    generate_image,
    preset_close_pair,
    preset_edge_spot,
    preset_saturated,
    preset_uncertain_weak,
    preset_well_separated,
)

# 误差容忍（基于噪声 ~1.5-2 灰度、像素级采样的合理上限）
TOL_CENTER = 0.4       # px
TOL_AMP_REL = 0.18
TOL_SIGMA_REL = 0.25


def _match_spots(truth: list[SpotSpec], fitted) -> list[tuple[SpotSpec, object]]:
    pairs = []
    used = set()
    for t in truth:
        best, best_d = None, float("inf")
        for j, sp in enumerate(fitted):
            if j in used:
                continue
            d = math.hypot(sp.cx - t.cx, sp.cy - t.cy)
            if d < best_d:
                best, best_d = j, d
        if best is not None:
            used.add(best)
            pairs.append((t, fitted[best]))
    return pairs


def _check_pair(label: str, t: SpotSpec, sp) -> list[str]:
    errs = []
    dc = math.hypot(sp.cx - t.cx, sp.cy - t.cy)
    amp_rel = abs(sp.amplitude - t.amplitude) / t.amplitude
    sig_rel = abs(sp.sigma - t.sigma) / t.sigma
    print(
        f"  {label}: 中心=({sp.cx:7.3f},{sp.cy:7.3f}) 真值=({t.cx:6.2f},{t.cy:6.2f}) "
        f"Δ中心={dc:5.3f}px | 幅度={sp.amplitude:7.2f} (真值{t.amplitude:6.1f}, "
        f"相对误差{amp_rel:5.1%}) | σ={sp.sigma:5.3f} (真值{t.sigma:4.2f}, "
        f"相对误差{sig_rel:5.1%})"
    )
    if dc > TOL_CENTER:
        errs.append(f"{label} 中心误差 {dc:.3f}px 超过 {TOL_CENTER}px")
    if amp_rel > TOL_AMP_REL:
        errs.append(f"{label} 幅度相对误差 {amp_rel:.1%} 超过 {TOL_AMP_REL:.0%}")
    if sig_rel > TOL_SIGMA_REL:
        errs.append(f"{label} σ 相对误差 {sig_rel:.1%} 超过 {TOL_SIGMA_REL:.0%}")
    return errs


def validate_well_separated() -> list[str]:
    print("\n[1] 间距够大的两颗 —— 期望判两颗，读数接近真值")
    cfg = preset_well_separated()
    img = generate_image(cfg)
    result = analyze_region(img, Roi(8, 10, 56, 54), FitSettings(n_bootstrap=40))
    print(f"  结论: {result.recommendation}，原因: {result.reasons}")
    assert result.recommendation == "two_spot", "间距足够大却未判两颗"
    errors = []
    for label, (t, sp) in zip(("光点A", "光点B"), _match_spots(cfg.spots, result.two.spots)):
        errors += _check_pair(label, t, sp)
    print(f"  两颗中心间距 {spot_separation(result):.2f} px，F={result.f_statistic:.2f}，p={result.f_pvalue:.4g}")
    return errors


def validate_edge_spot() -> list[str]:
    print("\n[2] 贴边光点 —— ROI 贴边，中心不应跑到画幅外很远")
    cfg = preset_edge_spot()
    img = generate_image(cfg)
    result = analyze_region(img, Roi(0, 18, 12, 42), FitSettings(n_bootstrap=40))
    print(f"  结论: {result.recommendation}，标记: {result.one.flags}")
    errors = _check_pair("贴边光点", cfg.spots[0], result.one.spots[0])
    sp = result.one.spots[0]
    if sp.cx < -1.0:
        errors.append(f"贴边光点中心越界过多: cx={sp.cx:.2f}")
    if "center_at_bound" in result.one.flags:
        errors.append("贴边光点中心被搜索边界钉住，信息可能不足")
    return errors


def validate_saturated() -> list[str]:
    print("\n[3] 饱和光点 —— 忽略饱和像素后估计")
    cfg = preset_saturated()
    img = generate_image(cfg)
    result = analyze_region(
        img, Roi(10, 14, 38, 42),
        FitSettings(n_bootstrap=40, saturation_level=cfg.saturation_level, ignore_saturated=True),
    )
    print(f"  结论: {result.recommendation}，饱和像素数: {result.one.n_saturated}")
    assert result.one.n_saturated > 0, "样例未产生饱和像素"
    assert "saturated_ignored" in result.one.flags
    errors = _check_pair("饱和主光点", cfg.spots[0], result.one.spots[0])
    return errors


def validate_close_pair() -> list[str]:
    print("\n[4] 靠得很近的两颗 —— 期望提示不确定（或谨慎判两颗并附原因），读数仍保留")
    cfg = preset_close_pair()
    img = generate_image(cfg)
    result = analyze_region(img, Roi(18, 20, 46, 46), FitSettings(n_bootstrap=40))
    print(f"  结论: {result.recommendation}")
    for r in result.reasons:
        print(f"    原因: {r}")
    assert result.two.success, "两颗读数必须保留"
    assert result.reasons, "结论必须附带判定原因"
    if result.recommendation == "two_spot":
        print("  注：本组噪声实现下证据勉强足够，已要求原因可追溯")
        sep = spot_separation(result)
        print(f"  两颗中心间距 {sep:.2f} px")
        assert sep < 4.5
    else:
        assert result.recommendation in ("ambiguous", "one_spot")
    return []


def validate_uncertain_weak() -> list[str]:
    print("\n[5] 暗弱近邻 —— 期望明确提示不确定")
    cfg = preset_uncertain_weak()
    img = generate_image(cfg)
    result = analyze_region(img, Roi(18, 20, 46, 45), FitSettings(n_bootstrap=40))
    print(f"  结论: {result.recommendation}")
    for r in result.reasons:
        print(f"    原因: {r}")
    assert result.recommendation in ("ambiguous", "one_spot"), "暗弱近邻不应自信判两颗"
    return []


def main() -> int:
    print("spotmeasure 本地验证（真值来自合成配置，非拟合输出）")
    print("内置样例：")
    for key, (label, factory) in PRESETS.items():
        cfg = factory()
        print(f"  - {key}: {label}（{len(cfg.spots)} 光点, 图 {cfg.width}x{cfg.height}）")

    errors = []
    errors += validate_well_separated()
    errors += validate_edge_spot()
    errors += validate_saturated()
    errors += validate_close_pair()
    errors += validate_uncertain_weak()

    print("\n" + "=" * 60)
    if errors:
        print("验证未通过：")
        for e in errors:
            print(f"  ✗ {e}")
        return 1
    print("全部硬性误差与不确定判定检查通过 ✓")
    return 0


if __name__ == "__main__":
    sys.exit(main())
