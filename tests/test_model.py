"""工程模型: 增删改查与 JSON 往返。"""

import json

import pytest

from badpixel.model import DefectTable, PixelDefect


def make_table():
    return DefectTable("video.mp4", 320, 240, frame_count=72, fps=25)


def test_add_get_remove():
    t = make_table()
    d = PixelDefect(x=1, y=2, kind="hot", status="candidate", support=60, total_frames=72)
    t.add(d)
    assert t.get(1, 2).kind == "hot"
    assert t.target_points() == []  # 候选不修复
    d.status = "confirmed"
    assert [p.key for p in t.target_points()] == [(1, 2)]
    t.remove(1, 2)
    assert t.get(1, 2) is None


def test_out_of_bounds_rejected():
    t = make_table()
    with pytest.raises(ValueError):
        t.add(PixelDefect(x=320, y=0))
    with pytest.raises(ValueError):
        t.add(PixelDefect(x=0, y=240))


def test_manual_point_roundtrip(tmp_path):
    t = make_table()
    t.add(PixelDefect(x=9, y=9, kind="unknown", status="manual",
                      support=0, total_frames=72, note="手动补点",
                      inactive_segments=[[0, 10], [50, 71]]))
    t.objects = [{"kind": "hot", "area": 9, "bbox": [1, 2, 3, 4],
                  "centroid": [2.5, 3.5], "support_ratio": 0.9}]
    t.highlights = [{"frame_start": 1, "frame_end": 3, "frame_count": 3,
                     "bbox": [0, 0, 5, 5], "centroid": [2.0, 2.0],
                     "max_delta": 80.0, "weight": 12}]
    p = tmp_path / "proj.json"
    t.save(p)
    loaded = DefectTable.load(p)
    assert loaded.width == 320 and loaded.frame_count == 72
    d = loaded.get(9, 9)
    assert d.status == "manual" and d.note == "手动补点"
    assert d.inactive_segments == [[0, 10], [50, 71]]
    assert loaded.objects[0]["area"] == 9
    assert loaded.highlights[0]["weight"] == 12


def test_json_is_utf8_and_serializable(tmp_path):
    t = make_table()
    t.add(PixelDefect(x=1, y=1, note="边缘坏点"))
    p = tmp_path / "p.json"
    t.save(p)
    raw = p.read_text(encoding="utf-8")
    assert "边缘坏点" in raw
    json.loads(raw)  # 合法 JSON


def test_donor_excluded_set():
    t = make_table()
    t.add(PixelDefect(x=1, y=1, status="confirmed"))
    t.add(PixelDefect(x=2, y=1, status="candidate"))
    t.add(PixelDefect(x=3, y=1, status="manual"))
    t.add(PixelDefect(x=4, y=1, status="rejected"))
    excluded = t.donor_excluded_coords()
    assert {(1, 1), (2, 1), (3, 1)} <= excluded
    assert (4, 1) not in excluded
