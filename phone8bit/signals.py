"""输入准备: WAV 读取、高采样率线性重采样、自生成弱强样音、WAV 保存。

全工具只处理一份“准备好的输入”: 加载或生成后统一转成 8 kHz、单声道、
int16, 试听/波形/导出/统计全部引用同一份数组, 避免各环节口径不一致。
"""

from __future__ import annotations

import wave

import numpy as np

from . import TARGET_SAMPLE_RATE


class SignalError(ValueError):
    """音频文件无法按本工具支持的格式解析。"""


# ---- WAV 读取 --------------------------------------------------------------


def _read_wav_raw(path: str) -> tuple[np.ndarray, int, int]:
    """返回 (交错字节解释后的一维样本数组, 采样率, 位宽/格式标记)。

    直接解析 RIFF 头以支持 8/16/24/32 bit PCM 与 IEEE float32,
    不依赖第三方库。
    """
    with open(path, "rb") as f:
        buf = f.read()
    if len(buf) < 44 or buf[:4] != b"RIFF" or buf[8:12] != b"WAVE":
        raise SignalError("不是 RIFF/WAVE 文件")

    pos = 12
    fmt = None
    data = None
    while pos + 8 <= len(buf):
        chunk_id = buf[pos:pos + 4]
        chunk_size = int.from_bytes(buf[pos + 4:pos + 8], "little")
        body = pos + 8
        if chunk_id == b"fmt ":
            fmt = buf[body:body + min(chunk_size, 40)]
        elif chunk_id == b"data":
            data = buf[body:body + chunk_size]
            # 找到 data 后即可停止, 后续元信息本工具不需要
            break
        pos = body + chunk_size + (chunk_size & 1)

    if fmt is None or data is None:
        raise SignalError("WAV 缺少 fmt 或 data 块")

    audio_format = int.from_bytes(fmt[0:2], "little")
    channels = int.from_bytes(fmt[2:4], "little")
    sample_rate = int.from_bytes(fmt[4:8], "little")
    bits = int.from_bytes(fmt[14:16], "little")

    if channels < 1:
        raise SignalError("声道数非法")
    if audio_format == 1:  # PCM
        if bits == 8:
            samples = (np.frombuffer(data, dtype=np.uint8).astype(np.int16) - 128) * 256
        elif bits == 16:
            samples = np.frombuffer(data, dtype="<i2").astype(np.int16)
        elif bits == 24:
            raw = np.frombuffer(data, dtype=np.uint8).reshape(-1, 3)
            as32 = (raw[:, 0].astype(np.int32)
                    | (raw[:, 1].astype(np.int32) << 8)
                    | (raw[:, 2].astype(np.int32) << 16))
            as32 = np.where(as32 & 0x800000, as32 | ~0xFFFFFF, as32)
            samples = (as32 >> 8).astype(np.int16)
        elif bits == 32:
            samples = (np.frombuffer(data, dtype="<i4").astype(np.int64) >> 16).astype(np.int16)
        else:
            raise SignalError(f"不支持的 PCM 位宽: {bits} bit")
    elif audio_format == 3 and bits == 32:  # IEEE float32
        floats = np.frombuffer(data, dtype="<f4").astype(np.float64)
        samples = float_to_int16(floats)
    else:
        raise SignalError(
            f"不支持的 WAV 格式 (format={audio_format}, bits={bits}), "
            "仅支持 PCM 8/16/24/32 bit 与 float32"
        )

    if samples.size % channels:
        raise SignalError("data 块长度与声道数不匹配")
    if channels > 1:
        samples = samples.reshape(-1, channels).mean(axis=1).astype(np.int16)
    return np.ascontiguousarray(samples), sample_rate, bits


def float_to_int16(x: np.ndarray) -> np.ndarray:
    """float [-1, 1] 归一化到 int16, 超幅削顶。"""
    x = np.asarray(x, dtype=np.float64)
    scaled = np.rint(x * 32768.0)
    np.clip(scaled, -32768, 32767, out=scaled)
    return scaled.astype(np.int16)


def resample_linear(x: np.ndarray, src_rate: int, dst_rate: int) -> np.ndarray:
    """线性插值重采样 (整数倍或非整数倍都适用), 保持端点对齐。"""
    if src_rate == dst_rate:
        return x.astype(np.int16, copy=True)
    if src_rate <= 0 or dst_rate <= 0:
        raise SignalError("采样率非法")
    x = x.astype(np.float64)
    n_src = x.size
    n_dst = int(round(n_src * dst_rate / src_rate))
    if n_dst == 0:
        return np.zeros(0, dtype=np.int16)
    positions = np.arange(n_dst, dtype=np.float64) * (src_rate / dst_rate)
    idx0 = np.floor(positions).astype(np.int64)
    np.clip(idx0, 0, n_src - 2, out=idx0)
    frac = positions - idx0
    out = x[idx0] * (1.0 - frac) + x[idx0 + 1] * frac
    return np.rint(out).astype(np.int16)


def load_wav(path: str) -> tuple[np.ndarray, int, int]:
    """读取并准备输入。

    返回 (准备好的 8 kHz mono int16, 原始采样率, 原始位宽)。
    """
    samples, src_rate, bits = _read_wav_raw(path)
    prepared = resample_linear(samples, src_rate, TARGET_SAMPLE_RATE)
    return prepared, src_rate, bits


# ---- 自生成弱强样音 --------------------------------------------------------


def make_demo(duration: float = 1.6, rate: int = TARGET_SAMPLE_RATE) -> np.ndarray:
    """生成一段连着弱声和强声的确定性样音。

    前半 600 Hz 弱音 (约 -30 dBFS), 后半 320 Hz 强音 (约 -3 dBFS),
    中间 8 ms 交叉淡化, 全程无随机量, 每次生成完全一致, 方便回归对照。
    """
    n = int(round(duration * rate))
    t = np.arange(n, dtype=np.float64) / rate
    half = n // 2
    weak = 0.032 * np.sin(2 * np.pi * 600.0 * t)
    strong = 0.707 * np.sin(2 * np.pi * 320.0 * t)
    fade = min(int(0.008 * rate), half // 2)
    sig = weak.copy()
    ramp = np.linspace(0.0, 1.0, 2 * fade, dtype=np.float64)
    sig[half - fade:half + fade] = (
        weak[half - fade:half + fade] * (1.0 - ramp)
        + strong[half - fade:half + fade] * ramp
    )
    sig[half + fade:] = strong[half + fade:]
    return float_to_int16(sig)


# ---- WAV 保存 --------------------------------------------------------------


def save_wav(path: str, samples: np.ndarray, rate: int = TARGET_SAMPLE_RATE) -> None:
    samples = np.ascontiguousarray(samples, dtype=np.int16)
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(samples.tobytes())
