"""导出: 帧数/时间轴不变、音轨保留、与预览坐标一致、非目标像素不动。"""

import subprocess

import numpy as np

from badpixel.detect import analyze_video
from badpixel.export import export_video
from badpixel.model import DefectTable, PixelDefect
from badpixel.repair import repair_frame
from badpixel.video import probe, read_frame


def _confirm_all(sample_path) -> DefectTable:
    defects, objects, highlights, meta, _ = analyze_video(str(sample_path))
    table = DefectTable(
        source_path=str(sample_path), width=meta.width, height=meta.height,
        frame_count=meta.frame_count, fps=meta.fps,
        objects=objects, highlights=highlights,
    )
    for d in defects:
        d.status = "confirmed"
        table.add(d)
    return table


def test_export_preserves_timeline_and_audio(sample_path, tmp_path):
    table = _confirm_all(sample_path)
    out = tmp_path / "fixed.mp4"
    export_video(table, out)

    src_meta = probe(sample_path)
    out_meta = probe(out)
    assert out_meta.frame_count == src_meta.frame_count
    assert abs(out_meta.fps - src_meta.fps) < 0.01
    assert out_meta.width == src_meta.width and out_meta.height == src_meta.height
    assert out_meta.has_audio is True
    assert out_meta.audio_codec == "aac"
    # 时长不允许被裁短超过一帧
    assert out_meta.duration >= src_meta.duration - 1.0 / src_meta.fps


def test_export_audio_content_matches(sample_path, tmp_path):
    table = _confirm_all(sample_path)
    out = tmp_path / "fixed.mp4"
    export_video(table, out)

    def pcm(path):
        proc = subprocess.run(
            ["ffmpeg", "-v", "error", "-i", str(path), "-f", "s16le",
             "-ac", "1", "-ar", "44100", "-"],
            capture_output=True, check=True,
        )
        return np.frombuffer(proc.stdout, dtype=np.int16)

    a, b = pcm(sample_path), pcm(out)
    # AAC 重编码/拷贝会有少量延迟, 样本数应基本一致 (末尾声音没被切掉)
    assert abs(len(a) - len(b)) < 44100 * 0.05
    # 信号能量处于同一量级, 没有变成静音
    assert np.sqrt(np.mean(b.astype(float) ** 2)) > 0.05 * np.sqrt(np.mean(a.astype(float) ** 2))


def test_export_without_audio_stream(no_audio_sample, tmp_path):
    defects, _, _, meta, _ = analyze_video(str(no_audio_sample))
    table = DefectTable(str(no_audio_sample), meta.width, meta.height,
                        meta.frame_count, meta.fps)
    for d in defects[:2]:
        d.status = "confirmed"
        table.add(d)
    out = tmp_path / "fixed_na.mp4"
    export_video(table, out)
    assert probe(out).has_audio is False


def test_exported_pixels_match_preview(sample_path, tmp_path):
    """导出文件里目标点的修复值与 GUI 预览 (repair_frame) 一致 (考虑编码误差)。"""
    table = _confirm_all(sample_path)
    out = tmp_path / "fixed2.mp4"
    export_video(table, out)

    targets = [(d.x, d.y) for d in table.target_points()]
    for idx in (0, 35, 71):
        src = read_frame(sample_path, idx)
        preview, _ = repair_frame(src, table)
        exported = read_frame(out, idx)
        for (x, y) in targets:
            assert np.max(np.abs(preview[y, x].astype(int) - exported[y, x].astype(int))) <= 12


def test_non_target_pixels_unchanged(sample_path, tmp_path):
    """确认表外的像素不被修理逻辑触碰 (FFV1 无损导出, 逐像素精确核对)。"""
    table = _confirm_all(sample_path)
    out = tmp_path / "fixed3.mkv"
    export_video(table, out)
    baseline = tmp_path / "baseline.mkv"
    empty = DefectTable(str(sample_path), table.width, table.height,
                        table.frame_count, table.fps)
    export_video(empty, baseline)

    targets = {(d.x, d.y) for d in table.target_points()}
    repaired = read_frame(out, 40)
    control = read_frame(baseline, 40)
    diff = np.abs(repaired.astype(int) - control.astype(int)).max(axis=2)
    ys, xs = np.where(diff > 0)
    changed = set(zip(xs.tolist(), ys.tolist()))
    # 允许目标点 8 邻域内的连带变化, 其余位置修理前后必须完全一致
    near = set()
    for (x, y) in targets:
        for dy in range(-1, 2):
            for dx in range(-1, 2):
                near.add((x + dx, y + dy))
    assert not (changed - near), f"目标外像素被改动: {sorted(changed - near)[:5]}"


def test_export_cancel(sample_path, tmp_path):
    table = _confirm_all(sample_path)
    out = tmp_path / "cancel.mp4"
    import pytest
    with pytest.raises(RuntimeError):
        export_video(table, out, cancel_cb=lambda: True)


def test_manual_only_table_exports(sample_path, tmp_path):
    meta = probe(sample_path)
    table = DefectTable(str(sample_path), meta.width, meta.height,
                        meta.frame_count, meta.fps)
    table.add(PixelDefect(x=160, y=40, kind="unknown", status="manual",
                          total_frames=meta.frame_count))
    out = tmp_path / "manual.mp4"
    export_video(table, out)
    assert probe(out).frame_count == meta.frame_count
