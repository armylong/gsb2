"""端到端: 检测 -> 人工裁决 -> 导出 -> 重新打开核对坐标一致。"""

import numpy as np

from badpixel.detect import analyze_video
from badpixel.export import export_video
from badpixel.model import DefectTable
from badpixel.repair import repair_frame
from badpixel.video import probe, read_frame


def _build_confirmed_table(sample_path, reject_one: bool = True):
    defects, objects, highlights, meta, _ = analyze_video(str(sample_path))
    table = DefectTable(
        source_path=str(sample_path), width=meta.width, height=meta.height,
        frame_count=meta.frame_count, fps=meta.fps,
        objects=objects, highlights=highlights,
    )
    for i, d in enumerate(defects):
        # 模拟人工: 否决第一个候选, 其余确认
        d.status = "rejected" if (reject_one and i == 0) else "confirmed"
        table.add(d)
    return table


def test_reopen_exported_file_matches_preview(sample_path, tmp_path):
    table = _build_confirmed_table(sample_path)
    out = tmp_path / "reopen_check.mkv"  # 无损, 精确核对
    export_video(table, out)

    # 重新打开导出文件
    meta_out = probe(out)
    assert meta_out.frame_count == table.frame_count
    assert meta_out.has_audio

    targets = sorted((d.x, d.y) for d in table.target_points())
    rejected = [d.key for d in table.points_by_status(("rejected",))]

    # 开头、结尾、以及反光经过的变化帧 (帧 40)
    for idx in (0, 40, 71):
        src = read_frame(sample_path, idx)
        preview, _ = repair_frame(src, table)
        reopened = read_frame(out, idx)
        for (x, y) in targets:
            assert np.array_equal(preview[y, x], reopened[y, x]), (
                f"帧{idx} 坐标({x},{y}) 预览与导出不一致"
            )
        # 被否决的点保持原值, 没有被擦
        for (x, y) in rejected:
            assert np.array_equal(reopened[y, x], src[y, x])


def test_export_rerun_identical_coordinates(sample_path, tmp_path):
    """同一张确认表导出两次, 修理坐标的值必须稳定一致。"""
    table = _build_confirmed_table(sample_path, reject_one=False)
    out1 = tmp_path / "run1.mkv"
    out2 = tmp_path / "run2.mkv"
    export_video(table, out1)
    export_video(table, out2)
    targets = [(d.x, d.y) for d in table.target_points()]
    for idx in (0, 36, 71):
        f1, f2 = read_frame(out1, idx), read_frame(out2, idx)
        for (x, y) in targets:
            assert np.array_equal(f1[y, x], f2[y, x])


def test_full_pipeline_through_project_file(sample_path, tmp_path):
    """工程落盘再载入, 导出结果与内存表一致。"""
    table = _build_confirmed_table(sample_path)
    proj = tmp_path / "proj.json"
    table.save(proj)
    reloaded = DefectTable.load(proj)
    assert {(d.x, d.y) for d in reloaded.target_points()} == \
           {(d.x, d.y) for d in table.target_points()}

    out_a = tmp_path / "a.mkv"
    out_b = tmp_path / "b.mkv"
    export_video(table, out_a)
    export_video(reloaded, out_b)
    targets = [(d.x, d.y) for d in table.target_points()]
    f_a, f_b = read_frame(out_a, 20), read_frame(out_b, 20)
    for (x, y) in targets:
        assert np.array_equal(f_a[y, x], f_b[y, x])
