"""数据结构与工程持久化测试（不依赖 Qt）。"""

from __future__ import annotations

import numpy as np

from spotmeasure.models import (
    FitSettings,
    GenConfig,
    RegionRecord,
    RegionResult,
    Roi,
    SpotSpec,
)


def test_roi_clip_and_validity():
    assert Roi(-3, -2, 70, 90).clipped(64, 64) == Roi(0, 0, 64, 64)
    assert Roi(10, 10, 5, 40).is_valid() is False
    assert Roi(0, 0, 1, 1).is_valid()


def test_gen_config_roundtrip():
    cfg = GenConfig(
        height=32, width=48,
        spots=[SpotSpec(1.5, 2.5, 80.0, 2.0)],
        background=(10.0, 0.1, 0.2), noise_sigma=1.5,
        saturation_level=200.0, seed=3,
    )
    back = GenConfig.from_dict(cfg.to_dict())
    assert back.height == 32 and back.width == 48
    assert back.spots[0].cx == 1.5
    assert back.saturation_level == 200.0


def test_region_result_json_safe_nan():
    settings = FitSettings()
    roi = Roi(0, 0, 5, 5)
    # 构造一个带 NaN 统计量的失败结果，确认 NaN 被转成 None
    from spotmeasure.fitter import analyze_region

    img = np.zeros((4, 4), dtype=np.uint8)
    result = analyze_region(img, Roi(0, 0, 2, 2), settings)
    rec = RegionRecord(region_id="r1", name="区域1", roi=roi, settings=settings, result=result)
    import json

    text = json.dumps(rec.to_dict(), ensure_ascii=False)
    assert "NaN" not in text
    back = RegionRecord.from_dict(json.loads(text))
    assert back.roi.x1 == 5
    assert back.result is not None and back.result.recommendation == "failed"


def test_fit_settings_roundtrip_ignores_unknown_keys():
    s = FitSettings.from_dict({"n_bootstrap": 12, "unknown_field": 1})
    assert s.n_bootstrap == 12
    assert not hasattr(s, "unknown_field")


def test_successful_result_roundtrip_preserves_values():
    from spotmeasure.fitter import analyze_region
    from spotmeasure.synthetic import preset_well_separated, generate_image

    img = generate_image(preset_well_separated())
    result = analyze_region(img, Roi(8, 10, 56, 54), FitSettings(n_bootstrap=10))
    import json
    import math

    text = json.dumps(result.to_dict(), ensure_ascii=False)
    assert "NaN" not in text
    back = RegionResult.from_dict(json.loads(text))
    assert back.recommendation == "two_spot"
    assert len(back.two.spots) == 2
    # 数值保真
    for a, b in zip(result.two.spots, back.two.spots):
        assert math.isclose(a.cx, b.cx, abs_tol=1e-12)
        assert math.isclose(a.amplitude, b.amplitude, abs_tol=1e-12)
    assert math.isfinite(back.f_statistic)
    assert math.isclose(back.f_statistic, result.f_statistic, rel_tol=1e-12)
