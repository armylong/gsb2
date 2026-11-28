"""视频层: 元数据、seek 精确性、连续帧读取。"""

import numpy as np

from badpixel.sample import decode_frame_index
from badpixel.video import probe, read_frame, read_frames


def test_probe_metadata(sample_path):
    meta = probe(sample_path)
    assert meta.width == 320 and meta.height == 240
    assert meta.fps == 25
    assert meta.frame_count == 72
    assert meta.has_audio is True
    assert meta.audio_codec == "aac"


def test_probe_no_audio(no_audio_sample):
    meta = probe(no_audio_sample)
    assert meta.has_audio is False


def test_seek_frame_index_exact(sample_path):
    """帧号宏块必须与请求帧号一致 (seek 精确性, 覆盖短跳转与长跳转)。"""
    meta = probe(sample_path)
    for idx in (0, 1, 2, 11, 17, 36, 71):
        frame = read_frame(sample_path, idx, fps=meta.fps)
        assert decode_frame_index(frame) == idx


def test_neighborhood_read(sample_path):
    frames = read_frames(sample_path, 10, 3)
    assert len(frames) == 3
    got = [decode_frame_index(f) for f in frames]
    assert got == [10, 11, 12]


def test_read_past_end_returns_available(sample_path):
    frames = read_frames(sample_path, 70, 5)
    assert len(frames) == 2


def test_frame_shapes(sample_path):
    frame = read_frame(sample_path, 0)
    assert frame.shape == (240, 320, 3)
    assert frame.dtype == np.uint8
