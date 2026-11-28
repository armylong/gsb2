"""视频读写层: 一律走 ffmpeg/ffprobe 子进程, 保证帧号与时间轴精确。

解码统一输出 raw bgr24 (与 OpenCV 内存布局一致), 调用方拿到的是 numpy 数组。
不使用 cv2.VideoCapture, 避免某些封装格式 seek 不准、拿不到音轨信息的问题。
"""

from __future__ import annotations

import json
import subprocess
from dataclasses import dataclass
from pathlib import Path

import numpy as np


class FFmpegError(RuntimeError):
    pass


# 同一会话内的元数据缓存: (路径, mtime, size) -> VideoMeta, 避免重复全解码计数
_PROBE_CACHE: dict[tuple, "VideoMeta"] = {}


def _ffmpeg_bin(name: str) -> str:
    return name  # 依赖 PATH, 文档里说明需要安装 ffmpeg


@dataclass
class VideoMeta:
    path: str
    width: int
    height: int
    fps: float
    frame_count: int
    duration: float          # 秒
    has_audio: bool
    pix_fmt: str
    audio_codec: str = ""
    video_codec: str = ""


def probe(path: str | Path) -> VideoMeta:
    """用 ffprobe 读取容器与流信息。

    帧数优先用 -count_frames 的真实解码计数; MKV 等容器的 nb_frames 是
    duration*fps 估算值, 可能与真实帧数差一帧, 只能兜底。
    """
    path = str(path)
    try:
        st = Path(path).stat()
        cache_key = (path, st.st_mtime_ns, st.st_size)
        if cache_key in _PROBE_CACHE:
            return _PROBE_CACHE[cache_key]
    except OSError:
        cache_key = None
    cmd = [
        _ffmpeg_bin("ffprobe"), "-v", "error",
        "-print_format", "json",
        "-show_format", "-show_streams", path,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise FFmpegError(f"ffprobe 失败: {proc.stderr.strip()}")
    info = json.loads(proc.stdout)
    streams = info.get("streams", [])
    vstreams = [s for s in streams if s.get("codec_type") == "video"]
    astreams = [s for s in streams if s.get("codec_type") == "audio"]
    if not vstreams:
        raise FFmpegError("文件里没有视频流")
    v = vstreams[0]
    width, height = int(v["width"]), int(v["height"])

    # fps: r_frame_rate 是按 frame_count/duration 归一化的流帧率, 适合换算帧时间
    num, den = v.get("r_frame_rate", "0/1").split("/")
    fps = float(num) / float(den) if float(den) != 0 else 0.0

    duration = float(info.get("format", {}).get("duration") or v.get("duration") or 0.0)

    # 真实帧数: 完整解码计数 (短视频代价可接受, 长视频只在打开/导出时各一次)
    count_cmd = [
        _ffmpeg_bin("ffprobe"), "-v", "error",
        "-select_streams", "v:0", "-count_frames",
        "-show_entries", "stream=nb_read_frames",
        "-print_format", "json", path,
    ]
    cproc = subprocess.run(count_cmd, capture_output=True, text=True)
    frame_count = 0
    if cproc.returncode == 0:
        try:
            frame_count = int(json.loads(cproc.stdout)["streams"][0]["nb_read_frames"])
        except (KeyError, IndexError, ValueError):
            frame_count = 0
    if frame_count == 0:
        if v.get("nb_frames", "").isdigit():
            frame_count = int(v["nb_frames"])
        elif fps > 0 and duration > 0:
            frame_count = round(duration * fps)

    result = VideoMeta(
        path=path,
        width=width,
        height=height,
        fps=fps,
        frame_count=frame_count,
        duration=duration,
        has_audio=bool(astreams),
        pix_fmt=v.get("pix_fmt", ""),
        audio_codec=astreams[0].get("codec_name", "") if astreams else "",
        video_codec=v.get("codec_name", ""),
    )
    if cache_key is not None:
        _PROBE_CACHE[cache_key] = result
    return result


def _decode_cmd(path: str, ss: float | None = None) -> list[str]:
    cmd = [_ffmpeg_bin("ffmpeg"), "-hide_banner", "-loglevel", "error"]
    if ss is not None and ss > 0:
        # 输入侧 seek 快速定位, 现代 ffmpeg 默认 seek 到关键帧后解码到目标点
        cmd += ["-ss", f"{ss:.6f}"]
    cmd += ["-i", path, "-f", "rawvideo", "-pix_fmt", "bgr24", "-fps_mode", "passthrough", "-"]
    return cmd


class VideoReader:
    """顺序读取原始帧。上下文管理器, 用完务必 close。

    start_frame 的定位策略:
    - 距离开头 <= SEEK_DECODE_LIMIT 帧: 从头顺序解码, 帧号 100% 精确;
    - 远距离: 输入侧 -ss 快速跳到目标时间附近 (现代 ffmpeg 默认 accurate seek,
      会从关键帧解码到目标点), 再继续顺序输出。
    """

    SEEK_DECODE_LIMIT = 12

    def __init__(self, path: str | Path, start_frame: int = 0, fps: float | None = None):
        meta = probe(path)
        self.meta = meta
        self.fps = fps or meta.fps
        self._frame_size = meta.width * meta.height * 3
        start_frame = max(0, start_frame)
        if start_frame > self.SEEK_DECODE_LIMIT and self.fps > 0:
            ss = start_frame / self.fps
            self._proc = subprocess.Popen(
                _decode_cmd(str(path), ss),
                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            )
        else:
            ss = None
            self._proc = subprocess.Popen(
                _decode_cmd(str(path), None),
                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            )
        self._start_frame = start_frame
        self.position = 0 if ss is None else start_frame
        self.closed = False
        if ss is None and start_frame > 0:
            # 短跳转: 丢弃前 start_frame 帧
            for _ in range(start_frame):
                if self._read_exact(self._frame_size) is None:
                    break
            self.position = start_frame

    def read(self) -> np.ndarray | None:
        """返回一帧 BGR uint8 (H, W, 3), 到末尾返回 None。"""
        buf = self._read_exact(self._frame_size)
        if buf is None:
            return None
        frame = np.frombuffer(buf, dtype=np.uint8).reshape(
            self.meta.height, self.meta.width, 3
        ).copy()
        self.position += 1
        return frame

    def _read_exact(self, size: int) -> bytes | None:
        chunks: list[bytes] = []
        remaining = size
        while remaining > 0:
            chunk = self._proc.stdout.read(remaining)
            if not chunk:
                if not chunks:
                    return None
                # 尾部截断帧: 丢弃, 视为结束
                return None
            chunks.append(chunk)
            remaining -= len(chunk)
        return b"".join(chunks)

    def __iter__(self):
        return self

    def __next__(self) -> np.ndarray:
        frame = self.read()
        if frame is None:
            raise StopIteration
        return frame

    def close(self) -> None:
        if self.closed:
            return
        self.closed = True
        try:
            self._proc.stdout.close()
        except Exception:
            pass
        self._proc.terminate()
        try:
            self._proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self._proc.kill()
            self._proc.wait()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()


def read_frames(path: str | Path, start_frame: int, count: int, fps: float | None = None) -> list[np.ndarray]:
    """读取从 start_frame 起的连续 count 帧 (不足则返回实际帧数)。

    供放大检查邻近帧使用: 单次 ffmpeg 进程, 顺序解码, 帧号即索引。
    """
    frames: list[np.ndarray] = []
    with VideoReader(path, start_frame=start_frame, fps=fps) as reader:
        for _ in range(count):
            f = reader.read()
            if f is None:
                break
            frames.append(f)
    return frames


def read_frame(path: str | Path, index: int, fps: float | None = None) -> np.ndarray:
    frames = read_frames(path, index, 1, fps=fps)
    if not frames:
        raise IndexError(f"帧 {index} 超出视频范围")
    return frames[0]
