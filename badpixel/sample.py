"""生成验证用合成样片。

样片内容 (320x240, 25fps, 72 帧 ≈ 2.88s)
-----------------------------------------
- 渐变背景 + 固定噪声纹理
- 移动反光: 亮圆斑从左到右滑过 (每像素只短暂出现 -> 应进移动高光, 不进坏点)
- 正常固定小物件: 3x3 暗块 + 4x4 亮块 (持续异常但面积大 -> 应进固定物体, 不进坏点)
- 真坏点: 左边缘热点、右边缘暗点、右边缘相邻双热点、内部热点
- 左上角 8x4 宏块烧入帧号 (灰度位模式, 走 luma 平面, 抗 yuv420 色度抽样),
  供 seek 精确性测试
- 音轨: 440/660Hz 交替正弦, 覆盖整段时长 (含末尾 0.1s), 用于验证声音不被切掉
"""

from __future__ import annotations

import subprocess
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

import cv2
import numpy as np

# 帧号宏块几何 (宽8位 x 高4行, 起点 x=2,y=2, 避开边缘坏点)
MARKER_X0, MARKER_Y0, MARKER_W, MARKER_H = 2, 2, 8, 4


def encode_frame_index(frame: np.ndarray, index: int) -> None:
    """把帧号 (0..255) 按位写进 8x4 灰度宏块: 亮=1, 暗=0, 4 行冗余。"""
    for bit in range(MARKER_W):
        val = 255 if (index >> bit) & 1 else 20
        frame[MARKER_Y0:MARKER_Y0 + MARKER_H, MARKER_X0 + bit] = (val, val, val)


def decode_frame_index(frame: np.ndarray) -> int:
    block = frame[MARKER_Y0:MARKER_Y0 + MARKER_H, MARKER_X0:MARKER_X0 + MARKER_W, 0]
    bits = (block.mean(axis=0) > 127).astype(np.uint8)
    return int(sum(int(b) << i for i, b in enumerate(bits)))


@dataclass
class SampleSpec:
    path: str
    width: int
    height: int
    fps: int
    frame_count: int
    defects: dict[tuple[int, int], str] = field(default_factory=dict)   # (x,y) -> hot/dark
    objects: list[tuple[int, int]] = field(default_factory=list)        # 固定物块中心
    highlight_path: tuple = ((40, 180), (280, 180))                      # 反光起止
    has_audio: bool = True
    audio_sample_rate: int = 44100


def _base_frame(w: int, h: int, noise: np.ndarray, t: int) -> np.ndarray:
    """渐变背景 + 固定噪声纹理 + 轻微整体亮度呼吸。"""
    grad = np.linspace(60, 130, w, dtype=np.float32)[None, :].repeat(h, axis=0)
    breathe = 8.0 * np.sin(2 * np.pi * t / 72.0)
    gray = np.clip(grad + noise.astype(np.float32) + breathe, 0, 255)
    return cv2.cvtColor(gray.astype(np.uint8), cv2.COLOR_GRAY2BGR)


def generate_sample(
    out_path: str | Path,
    seed: int = 42,
    with_audio: bool = True,
) -> SampleSpec:
    w, h, fps, n = 320, 240, 25, 72
    out_path = str(out_path)
    rng = np.random.default_rng(seed)
    noise = rng.integers(-6, 7, size=(h, w), dtype=np.int16)

    # 真值定义 (坐标避开左上角帧号宏块 x=2..9, y=2..5)
    defects = {
        (0, 10): "hot",            # 左边缘热点
        (w - 2, h // 2): "dark",   # 右边缘暗点
        (w - 1, 30): "hot",        # 右边缘相邻双热点 (验证不能互相拿值)
        (w - 1, 31): "hot",
        (160, 40): "hot",          # 内部热点
    }
    dark_obj_center = (60, 60)     # 3x3 固定暗物件
    bright_obj_center = (200, 70)  # 4x4 固定亮物件
    objects = [dark_obj_center, bright_obj_center]

    tmp_dir = tempfile.mkdtemp(prefix="badpixel_sample_")
    video_raw = Path(tmp_dir) / "video.raw"
    audio_pcm = Path(tmp_dir) / "audio.pcm"

    with open(video_raw, "wb") as vf:
        for t in range(n):
            frame = _base_frame(w, h, noise, t)

            # 移动反光: 半径 5 的亮圆斑, 每帧移动 ~3.4px
            cx = int(round(40 + (280 - 40) * t / (n - 1)))
            cy = 180
            cv2.circle(frame, (cx, cy), 5, (240, 240, 240), -1)
            cv2.circle(frame, (cx, cy), 2, (255, 255, 255), -1)

            # 固定小物件 (正常内容, 不应被擦)
            x, y = dark_obj_center
            frame[y - 1:y + 2, x - 1:x + 2] = (25, 25, 25)
            x, y = bright_obj_center
            frame[y - 2:y + 2, x - 2:x + 2] = (225, 225, 225)

            # 真坏点: 固定位置、固定极值
            for (dx, dy), kind in defects.items():
                frame[dy, dx] = (255, 255, 255) if kind == "hot" else (0, 0, 0)

            # 帧号宏块 (luma 位模式, 抗 yuv420 抽样)
            encode_frame_index(frame, t)
            vf.write(np.ascontiguousarray(frame).tobytes())

    if with_audio:
        sr = 44100
        t_audio = np.arange(int(round(n / fps * sr))) / sr
        # 0.3s 440Hz / 0.3s 660Hz 交替, 覆盖整段 (含末尾 0.1s)
        tone = np.where((t_audio * 1000 // 300).astype(int) % 2 == 0, 440.0, 660.0)
        pcm = (0.35 * np.sin(2 * np.pi * tone * t_audio) * 32767).astype("<i2")
        audio_pcm.write_bytes(pcm.tobytes())

    cmd = [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
        "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{w}x{h}",
        "-framerate", str(fps), "-i", str(video_raw),
    ]
    if with_audio:
        cmd += ["-f", "s16le", "-ar", str(sr), "-ac", "1", "-i", str(audio_pcm)]
    cmd += [
        "-c:v", "libx264", "-preset", "medium", "-crf", "14",
        "-pix_fmt", "yuv420p",
    ]
    if with_audio:
        cmd += ["-c:a", "aac", "-b:a", "128k", "-shortest"]
    cmd.append(out_path)
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"样片编码失败: {proc.stderr.strip()[:500]}")

    return SampleSpec(
        path=out_path, width=w, height=h, fps=fps, frame_count=n,
        defects=defects, objects=objects, has_audio=with_audio,
        audio_sample_rate=sr if with_audio else 0,
    )
