"""WAV 读写: 保留源采样率与位深, 不做重采样, 不引入块对齐偏移."""

from __future__ import annotations

import os
import struct
from dataclasses import dataclass

import numpy as np

# 常见 WAV 格式码
FMT_PCM = 0x0001
FMT_FLOAT = 0x0003
FMT_EXTENSIBLE = 0xFFFE


class WavError(Exception):
    pass


@dataclass
class WavData:
    samples: np.ndarray  # shape (frames, channels), dtype float64, 范围约 [-1, 1]
    sample_rate: int
    source_path: str = ""
    source_format: int = FMT_PCM
    source_bits: int = 16
    source_channels: int = 1
    source_subformat: int = 0  # WAVE_FORMAT_EXTENSIBLE 时的真实格式码

    @property
    def frames(self) -> int:
        return self.samples.shape[0]

    @property
    def channels(self) -> int:
        return self.samples.shape[1]

    @property
    def duration(self) -> float:
        return self.frames / float(self.sample_rate)


def _read_wave_scipy(path: str) -> WavData:
    from scipy.io import wavfile

    try:
        rate, data = wavfile.read(path, mmap=False)
    except Exception as exc:  # scipy 对某些格式会抛 ValueError / struct.error
        raise WavError(f"无法读取 WAV: {exc}") from exc

    if data.dtype == np.uint8:
        x = (data.astype(np.float64) - 128.0) / 128.0
        bits, fmt = 8, FMT_PCM
    elif data.dtype == np.int16:
        x = data.astype(np.float64) / 32768.0
        bits, fmt = 16, FMT_PCM
    elif data.dtype == np.int32:
        # scipy 对 24bit 也返回 int32 (左对齐), 对 32bit PCM 返回完整 int32
        x = data.astype(np.float64) / 2147483648.0
        bits, fmt = 32, FMT_PCM
    elif data.dtype == np.float32:
        x = data.astype(np.float64)
        bits, fmt = 32, FMT_FLOAT
    elif data.dtype == np.float64:
        x = data.astype(np.float64)
        bits, fmt = 64, FMT_FLOAT
    else:
        raise WavError(f"不支持的采样格式: {data.dtype}")

    if x.ndim == 1:
        x = x[:, None]
    return WavData(
        samples=np.ascontiguousarray(x),
        sample_rate=int(rate),
        source_path=path,
        source_format=fmt,
        source_bits=bits,
        source_channels=x.shape[1],
    )


def _parse_riff_header(path: str) -> dict:
    """读取 RIFF/WAVE 头, 拿到真实格式码以及 24bit 等信息 (scipy 会隐藏这些)."""
    info = {"format": FMT_PCM, "bits": 16, "subformat": 0, "extensible": False}
    with open(path, "rb") as fh:
        head = fh.read(12)
        if len(head) < 12 or head[:4] not in (b"RIFF", b"RIFX") or head[8:12] != b"WAVE":
            raise WavError("不是 RIFF/WAVE 文件")
        while True:
            chunk = fh.read(8)
            if len(chunk) < 8:
                break
            cid, size = chunk[:4], struct.unpack("<I", chunk[4:])[0]
            if cid == b"fmt ":
                body = fh.read(size)
                if len(body) < 16:
                    raise WavError("fmt 块不完整")
                tag, _ch, _rate, _brate, align, bits = struct.unpack("<HHIIHH", body[:16])
                info["bits"] = bits
                if tag == FMT_EXTENSIBLE and len(body) >= 40:
                    sub = struct.unpack("<H", body[24:26])[0]
                    info["format"] = sub
                    info["subformat"] = sub
                    info["extensible"] = True
                else:
                    info["format"] = tag
                # 24bit 立体声等情况下可依据 block align 校正
                if tag == FMT_PCM and bits == 0 and align:
                    info["bits"] = align // max(1, _ch) * 8
                fh.seek(size + (size & 1), os.SEEK_CUR)
            else:
                fh.seek(size + (size & 1), os.SEEK_CUR)
    return info


def load_wav(path: str) -> WavData:
    if not os.path.isfile(path):
        raise WavError(f"文件不存在: {path}")
    if os.path.getsize(path) < 44:
        raise WavError("文件太小, 不是有效的 WAV")
    wav = _read_wave_scipy(path)
    try:
        info = _parse_riff_header(path)
        wav.source_format = info["format"]
        wav.source_bits = info["bits"] or wav.source_bits
        wav.source_subformat = info["subformat"]
    except WavError:
        pass
    # 24bit PCM 的样本在 int32 中左对齐 8 位, scipy 已按 2^31 归一; 这里保持原值.
    if wav.source_bits == 24 and wav.source_format == FMT_PCM:
        # 让"满刻度"判断保持一致: 24bit 最大值 2^23-1 对应 int32 的 2^31 量级
        pass
    if wav.frames == 0:
        raise WavError("WAV 没有音频数据")
    if wav.channels not in (1, 2):
        raise WavError("目前只支持单声道或立体声")
    return wav


# ---------------------------------------------------------------- 写出


def _encode(samples: np.ndarray, fmt: int, bits: int) -> bytes:
    """samples: (frames, channels) float, 已裁剪到 [-1, 1]."""
    if fmt == FMT_FLOAT:
        if bits == 64:
            return samples.astype("<f8").tobytes()
        return samples.astype("<f4").tobytes()

    if bits == 8:
        q = np.clip(np.rint(samples * 127.0 + 128.0), 0, 255).astype(np.uint8)
        return q.tobytes()
    if bits == 16:
        q = np.clip(np.rint(samples * 32767.0), -32768, 32767).astype("<i2")
        return q.tobytes()
    if bits == 24:
        q = np.clip(np.rint(samples * 8388607.0), -8388608, 8388607).astype(np.int32)
        flat = q.reshape(-1)
        out = np.empty(flat.size * 3, dtype=np.uint8)
        out[0::3] = (flat & 0xFF).astype(np.uint8)
        out[1::3] = ((flat >> 8) & 0xFF).astype(np.uint8)
        out[2::3] = ((flat >> 16) & 0xFF).astype(np.uint8)
        return out.tobytes()
    if bits == 32:
        q = np.clip(np.rint(samples * 2147483647.0), -2147483648, 2147483647).astype("<i4")
        return q.tobytes()
    raise WavError(f"不支持的位深: {bits}")


def write_wav(path: str, samples: np.ndarray, sample_rate: int, fmt: int = FMT_PCM, bits: int = 16) -> None:
    """按源格式写出, 采样率原样写入, 不改变帧数."""
    if samples.ndim == 1:
        samples = samples[:, None]
    channels = samples.shape[1]
    if fmt not in (FMT_PCM, FMT_FLOAT):
        fmt = FMT_PCM
    if fmt == FMT_FLOAT and bits not in (32, 64):
        bits = 32
    if fmt == FMT_PCM and bits not in (8, 16, 24, 32):
        bits = 16

    payload = _encode(np.asarray(samples, dtype=np.float64), fmt, bits)
    block_align = channels * (bits // 8)
    byte_rate = sample_rate * block_align

    extensible = channels > 2 or bits == 24
    if extensible:
        # 扩展头, 保证 24bit/多声道被正确识别
        sub = FMT_PCM if fmt == FMT_PCM else FMT_FLOAT
        guid_tail = b"\x00\x00\x00\x00\x10\x00\x80\x00\x00\xaa\x00\x38\x9b\x71"
        fmt_body = struct.pack(
            "<HHIIHHHHI", FMT_EXTENSIBLE, channels, sample_rate, byte_rate,
            block_align, bits, 22, bits, 0,
        ) + struct.pack("<H", sub) + guid_tail
    else:
        fmt_body = struct.pack("<HHIIHH", fmt, channels, sample_rate, byte_rate, block_align, bits)

    chunks = [b"fmt " + struct.pack("<I", len(fmt_body)) + fmt_body]
    data_chunk = b"data" + struct.pack("<I", len(payload)) + payload
    if len(payload) & 1:
        data_chunk += b"\x00"
    chunks.append(data_chunk)
    body = b"WAVE" + b"".join(chunks)
    riff = b"RIFF" + struct.pack("<I", len(body)) + body

    tmp = path + ".part"
    with open(tmp, "wb") as fh:
        fh.write(riff)
    os.replace(tmp, path)


def describe_format(wav: WavData) -> str:
    names = {FMT_PCM: "PCM", FMT_FLOAT: "浮点"}
    kind = names.get(wav.source_format, f"格式 0x{wav.source_format:04X}")
    ch = "单声道" if wav.channels == 1 else "立体声"
    return f"{kind} · {wav.source_bits} bit · {wav.sample_rate} Hz · {ch}"
