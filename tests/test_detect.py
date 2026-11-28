"""检测: 真坏点全部命中, 移动物体和固定物件不被当成坏点。"""

from badpixel.detect import DetectParams, analyze_video

# 与 sample.py 的真值保持一致
TRUE_HOT = {(0, 10), (319, 30), (319, 31), (160, 40)}
TRUE_DARK = {(318, 120)}
TRUE_ALL = TRUE_HOT | TRUE_DARK


def test_all_true_defects_detected(sample_path):
    defects, objects, highlights, meta, indices = analyze_video(str(sample_path))
    coords = {d.key for d in defects}
    missing = TRUE_ALL - coords
    assert not missing, f"漏检真坏点: {missing}"
    assert len(indices) == 72


def test_defect_kinds(sample_path):
    defects, *_ = analyze_video(str(sample_path))
    by = {d.key: d for d in defects}
    for k in TRUE_HOT:
        assert by[k].kind == "hot"
    for k in TRUE_DARK:
        assert by[k].kind == "dark"


def test_moving_highlight_not_a_defect(sample_path):
    defects, objects, highlights, *_ = analyze_video(str(sample_path))
    coords = {d.key for d in defects}
    # 反光扫过的整条 y=180 带上不应出现坏点候选
    swept = {(x, 180) for x in range(40, 281)}
    assert not (swept & coords)


def test_highlight_events_recorded(sample_path):
    _, _, highlights, *_ = analyze_video(str(sample_path))
    assert highlights, "移动反光应至少形成一个高光事件"
    ev = highlights[0]
    assert ev["frame_end"] > ev["frame_start"]
    # 反光在 y=180 附近
    assert 170 <= ev["centroid"][1] <= 190


def test_stationary_objects_classified_not_defect(sample_path):
    defects, objects, highlights, *_ = analyze_video(str(sample_path))
    coords = {d.key for d in defects}
    # 3x3 暗物件中心 (60,60), 4x4 亮物件 (200,70)
    object_pixels = {(x, y) for y in (59, 60, 61) for x in (59, 60, 61)}
    object_pixels |= {(x, y) for y in range(68, 72) for x in range(198, 202)}
    assert not (object_pixels & coords), "固定物件像素不应进坏点表"
    assert len(objects) >= 2
    assert all(o["area"] > 4 for o in objects)


def test_support_and_inactive_segments(sample_path):
    defects, *_ = analyze_video(str(sample_path))
    by = {d.key: d for d in defects}
    d = by[(160, 40)]  # 内部热点, 全程异常
    assert d.support == 72
    assert d.inactive_segments == []
    assert d.support_ratio == 1.0
    # 所有候选的 support 都要达到默认占比门限
    for d in defects:
        assert d.support_ratio >= DetectParams().support_ratio_min


def test_sampling_step(sample_path):
    defects, _, _, meta, indices = analyze_video(
        str(sample_path), DetectParams(sample_step=3)
    )
    assert indices == list(range(0, 72, 3))
    coords = {d.key for d in defects}
    assert TRUE_ALL <= coords


def test_cancel_callback(sample_path):
    calls = {"n": 0}

    def cancel():
        calls["n"] += 1
        return calls["n"] > 3

    import pytest
    with pytest.raises(RuntimeError):
        analyze_video(str(sample_path), progress_cb=lambda p, m: None, cancel_cb=cancel)
