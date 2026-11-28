"""边界场景: 无坏点静态视频不应产生候选, 空表导出不报错。"""

import subprocess
import tempfile
from pathlib import Path

import cv2
import numpy as np

from badpixel.detect import analyze_video
from badpixel.export import export_video
from badpixel.model import DefectTable
from badpixel.video import probe, read_frame


def _make_static_video(path: Path, frames: int = 24) -> Path:
    w, h, fps = 160, 120, 24
    rng = np.random.default_rng(7)
    base = np.clip(np.linspace(40, 200, w)[None, :].repeat(h, 0)
                   + rng.integers(-4, 5, (h, w)), 0, 255).astype(np.uint8)
    raw = Path(tempfile.mkdtemp()) / "static.raw"
    with open(raw, "wb") as f:
        for _ in range(frames):
            f.write(cv2.cvtColor(base, cv2.COLOR_GRAY2BGR).tobytes())
    cmd = [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
        "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{w}x{h}",
        "-framerate", str(fps), "-i", str(raw),
        "-c:v", "libx264", "-crf", "12", "-pix_fmt", "yuv420p", str(path),
    ]
    subprocess.run(cmd, check=True, capture_output=True)
    return path


def test_clean_video_has_no_candidates(tmp_path):
    p = _make_static_video(tmp_path / "clean.mp4")
    defects, objects, highlights, meta, indices = analyze_video(str(p))
    assert defects == []
    assert meta.frame_count == 24
    assert len(indices) == 24


def test_export_empty_table(tmp_path):
    p = _make_static_video(tmp_path / "clean2.mp4")
    meta = probe(p)
    table = DefectTable(str(p), meta.width, meta.height, meta.frame_count, meta.fps)
    out = tmp_path / "clean_fixed.mkv"
    export_video(table, out)
    assert probe(out).frame_count == meta.frame_count
    # 空表导出与源逐像素一致 (无损)
    a, b = read_frame(p, 10), read_frame(out, 10)
    assert np.array_equal(a, b)
