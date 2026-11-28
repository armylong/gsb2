"""导出修复视频: 逐帧解码 -> 修复 -> 管道喂给 ffmpeg 重编码。

保留什么
--------
- 视频帧数、fps、分辨率完全不变, 因此画面时间轴不变。
- 音频流用 -map 0:a 原样带过: AAC 优先 copy 不重编码, 不支持时转 192k AAC。
- 没有音轨的源不会凭空产生音轨。
"""

from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Callable, Optional

import numpy as np

from .model import DefectTable
from .repair import RepairInfo, build_infos, repair_frame
from .video import VideoReader, probe

ProgressCb = Optional[Callable[[float, str], None]]
CancelCb = Optional[Callable[[], bool]]


def export_video(
    table: DefectTable,
    output_path: str | Path,
    crf: int = 16,
    progress_cb: ProgressCb = None,
    cancel_cb: CancelCb = None,
) -> Path:
    """按确认表导出修复后的视频, 返回输出路径。

    输出封装按扩展名选择:
    - .mkv + 默认存在 .mkv 时用 FFV1 无损 (适合精确核对/中间片)
    - 其余走 H.264/MP4 (yuv420p)
    """
    src = table.source_path
    meta = probe(src)
    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    infos = build_infos(table)
    lossless = output_path.suffix.lower() == ".mkv"

    audio_map = ["-map", "1:a?"] if meta.has_audio else []
    if lossless:
        # FFV1 无损: 测试可做逐像素精确核对, 也适合作为中间片
        video_args = ["-c:v", "ffv1", "-level", "3", "-coder", "1"]
    else:
        video_args = ["-c:v", "libx264", "-preset", "medium",
                      "-crf", str(crf), "-pix_fmt", "yuv420p"]
    if meta.has_audio and meta.audio_codec == "aac":
        audio_args = ["-c:a", "copy"]
    elif meta.has_audio:
        audio_args = ["-c:a", "aac", "-b:a", "192k"]
    else:
        audio_args = []

    cmd = [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
        "-f", "rawvideo", "-pix_fmt", "bgr24",
        "-s", f"{meta.width}x{meta.height}",
        "-framerate", f"{meta.fps}",
        "-i", "pipe:0",
        "-i", src,
        "-map", "0:v:0",
        *audio_map,
        *video_args,
        *audio_args,
    ]
    if not lossless:
        cmd += ["-movflags", "+faststart"]
    cmd.append(str(output_path))
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
    total = max(1, meta.frame_count)
    try:
        with VideoReader(src) as reader:
            i = 0
            while True:
                frame = reader.read()
                if frame is None:
                    break
                fixed, _ = repair_frame(frame, table, infos)
                proc.stdin.write(np.ascontiguousarray(fixed).tobytes())
                i += 1
                if progress_cb and (i % 10 == 0 or i == total):
                    progress_cb(i / total, f"导出 {i}/{total} 帧")
                if cancel_cb and cancel_cb():
                    proc.kill()
                    proc.wait()
                    raise RuntimeError("用户取消导出")
        proc.stdin.close()
        stderr = proc.stderr.read().decode("utf-8", "replace")
        rc = proc.wait()
    except BrokenPipeError:
        stderr = proc.stderr.read().decode("utf-8", "replace")
        proc.wait()
        rc = 1
    if rc != 0:
        raise RuntimeError(f"ffmpeg 导出失败 (rc={rc}): {stderr.strip()[:500]}")
    return output_path


def repair_points_preview(
    frame: np.ndarray, table: DefectTable
) -> tuple[np.ndarray, dict[tuple[int, int], RepairInfo]]:
    """单帧预览入口, 与导出共用同一个 repair_frame, 保证坐标一致。"""
    return repair_frame(frame, table)
