"""PCM WAV 的帧级读取 / 写出。

只用标准库 :mod:`wave` 和 :mod:`struct`, 不引入 numpy。
所有区间都以 *帧* 为单位 (一帧 = nchannels 个采样)。
切片直接拷贝原始 PCM 字节, 因此 16/24/32-bit 整数 PCM 都能无损处理,
写出的文件与源文件位级一致 (同样本区间内字节相同)。
"""

from __future__ import annotations

import struct
import wave
from dataclasses import dataclass
from pathlib import Path

PCM_TAG = 0x0001
FLOAT_TAG = 0x0003
EXTENSIBLE_TAG = 0xFFFE


@dataclass(frozen=True)
class WaveFormat:
    nchannels: int
    sampwidth: int          # 字节/采样: 1, 2, 3, 4
    framerate: int
    nframes: int

    @property
    def frame_size(self) -> int:
        return self.nchannels * self.sampwidth

    @property
    def duration(self) -> float:
        return self.nframes / self.framerate


class WaveReader:
    """随机读取的 WAV 句柄。

    线程注意: :meth:`read_frames` 内部会 seek, 单线程使用 (GUI 主线程 +
    播放器的 QIODevice 线程)。播放器持有自己的实例, 不与导出共用。
    """

    def __init__(self, path: str | Path):
        self.path = Path(path)
        self._wf = wave.open(str(self.path), "rb")
        p = self._wf.getparams()
        if p.comptype != "NONE":
            raise ValueError(f"{self.path.name}: 不支持压缩 WAV ({p.comptype})")
        tag = _sniff_format_tag(self.path)
        if tag == FLOAT_TAG:
            raise ValueError(
                f"{self.path.name}: 浮点 WAV 不在支持范围, "
                "请先转成整数 PCM (16/24/32-bit)"
            )
        self.fmt = WaveFormat(
            nchannels=p.nchannels,
            sampwidth=p.sampwidth,
            framerate=p.framerate,
            nframes=p.nframes,
        )

    def read_frames(self, start: int, count: int) -> bytes:
        """读取半开区间 [start, start+count) 的原始 PCM 字节。

        越界直接抛错 —— 上层分段逻辑不允许悄悄截断, 漏读/重读要能被测出来。
        """
        if start < 0 or count < 0:
            raise ValueError(f"非法区间 start={start} count={count}")
        if start + count > self.fmt.nframes:
            raise ValueError(
                f"读取越过文件末尾: {start}+{count} > {self.fmt.nframes}"
            )
        if count == 0:
            return b""
        self._wf.setpos(start)
        return self._wf.readframes(count)

    def close(self) -> None:
        self._wf.close()

    def __enter__(self) -> "WaveReader":
        return self

    def __exit__(self, *exc) -> None:
        self.close()


def write_wav(
    path: str | Path,
    fmt: WaveFormat,
    chunks: list[bytes] | tuple[bytes, ...],
) -> int:
    """按与源相同的格式写 WAV, 返回写入的帧数。

    ``chunks`` 是若干段原始 PCM 字节 (例如一首歌由前导+主体两段拼成),
    总长必须是帧大小的整数倍。
    """
    total_bytes = 0
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(fmt.nchannels)
        wf.setsampwidth(fmt.sampwidth)
        wf.setframerate(fmt.framerate)
        for chunk in chunks:
            if not chunk:
                continue
            if len(chunk) % fmt.frame_size != 0:
                raise ValueError("数据长度不是整帧, 拒绝写出")
            wf.writeframesraw(chunk)
            total_bytes += len(chunk)
    return total_bytes // fmt.frame_size


def frames_in_bytes(chunks: list[bytes], frame_size: int) -> int:
    total = sum(len(c) for c in chunks)
    if total % frame_size != 0:
        raise ValueError("数据长度不是整帧")
    return total // frame_size


def _sniff_format_tag(path: Path) -> int:
    """读 RIFF 头拿 wFormatTag, 用来识别浮点 WAV。"""
    with open(path, "rb") as fh:
        header = fh.read(4096)
    if len(header) < 12 or header[0:4] != b"RIFF" or header[8:12] != b"WAVE":
        raise ValueError(f"{path.name}: 不是 RIFF/WAVE 文件")
    pos = 12
    tag = PCM_TAG
    while pos + 8 <= len(header):
        chunk_id = header[pos:pos + 4]
        (chunk_size,) = struct.unpack("<I", header[pos + 4:pos + 8])
        if chunk_id == b"fmt ":
            (tag,) = struct.unpack("<H", header[pos + 8:pos + 10])
            break
        pos += 8 + chunk_size + (chunk_size & 1)
    return tag


def pcm16_interleaved(
    data: bytes, fmt: WaveFormat
) -> tuple[bytes, int, int]:
    """把任意整数 PCM 字节转成带符号 16-bit little-endian 交错数据供播放。

    返回 (pcm16_bytes, nchannels, 帧数)。8-bit 是无符号偏移编码,
    24/32-bit 是带符号 little-endian, 统一缩放到 16-bit 量程
    (纯移位, 不做动态处理)。
    """
    sw = fmt.sampwidth
    if sw == 2:
        n = len(data) // 2
        return data[: n * 2], fmt.nchannels, n // fmt.nchannels
    if sw == 1:
        out = bytearray(len(data) * 2)
        for i, b in enumerate(data):
            v = (b - 128) * 256
            struct.pack_into("<h", out, i * 2, max(-32768, min(32767, v)))
        return bytes(out), fmt.nchannels, len(data) // fmt.nchannels
    if sw in (3, 4):
        shift = {3: 8, 4: 16}[sw]
        n_samples = len(data) // sw
        out = bytearray(n_samples * 2)
        for i in range(n_samples):
            raw = data[i * sw:(i + 1) * sw]
            if sw == 3:
                v = int.from_bytes(raw, "little", signed=True) << shift
            else:
                v = int.from_bytes(raw, "little", signed=True) >> shift
            struct.pack_into("<h", out, i * 2, max(-32768, min(32767, v)))
        return bytes(out), fmt.nchannels, n_samples // fmt.nchannels
    raise ValueError(f"不支持的采样宽度 {sw} 字节")
