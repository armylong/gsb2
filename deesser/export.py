"""导出与对齐校验.

导出时原样写入源采样率、源位深、源声道数, 不做任何重采样或补零.
对齐校验用归一化互相关估计处理前后整体偏移, 正常情况下应为 0 样本.
"""

from __future__ import annotations

import numpy as np
from scipy.signal import fftconvolve

from .audio_io import FMT_FLOAT, WavData, write_wav


def save_processed(path: str, wav: WavData, samples: np.ndarray) -> dict:
    """按源格式写出, 返回校验信息."""
    x = np.asarray(samples, dtype=np.float64)
    if x.ndim == 1:
        x = x[:, None]
    if x.shape[1] != wav.channels:
        raise ValueError("导出声道数与源文件不一致")
    fmt = wav.source_format if wav.source_format in (FMT_FLOAT, 1) else 1
    bits = wav.source_bits
    if fmt == FMT_FLOAT:
        bits = 32 if bits not in (32, 64) else bits
    elif bits not in (8, 16, 24, 32):
        bits = 16
    write_wav(path, x, wav.sample_rate, fmt=fmt, bits=bits)
    return verify_export(path, wav, x)


def _mono(x: np.ndarray) -> np.ndarray:
    x = np.asarray(x, dtype=np.float64)
    if x.ndim > 1:
        return x.mean(axis=1)
    return x


def alignment_lag(original: np.ndarray, processed: np.ndarray, max_samples: int = 400_000) -> int:
    """估计 processed 相对 original 的样本偏移 (正数表示延后).

    取能量最大的一段做归一化互相关; 因为处理链是零相位的, 正确结果应为 0.
    """
    a = _mono(original)
    b = _mono(processed)
    n = min(a.size, b.size)
    if n < 32:
        return 0
    a = a[:n]
    b = b[:n]
    # 选能量最高的窗口
    if n > max_samples:
        win = 4096
        energy = np.convolve(a * a + b * b, np.ones(win), mode="valid")
        start = int(np.argmax(energy))
        start = max(0, min(start - max_samples // 4, n - max_samples))
        a = a[start:start + max_samples]
        b = b[start:start + max_samples]
    a = a - a.mean()
    b = b - b.mean()
    na = float(np.sqrt(np.sum(a * a)))
    nb = float(np.sqrt(np.sum(b * b)))
    if na < 1e-12 or nb < 1e-12:
        return 0
    a = a / na
    b = b / nb
    corr = fftconvolve(a, b[::-1], mode="full")
    center = a.size - 1
    lag = int(np.argmax(corr) - center)
    # 只在 ±64 样本内寻找, 避免把重复节拍误认成偏移
    lo = max(0, center - 64)
    hi = min(corr.size, center + 65)
    lag = int(np.argmax(corr[lo:hi]) + lo - center)
    return lag


def verify_export(path: str, wav: WavData, samples: np.ndarray) -> dict:
    from .audio_io import load_wav

    out = load_wav(path)
    info = {
        "sample_rate": out.sample_rate,
        "source_rate": wav.sample_rate,
        "frames": out.frames,
        "source_frames": wav.frames,
        "channels": out.channels,
        "source_channels": wav.channels,
        "format": f"{out.source_format}/{out.source_bits}",
        "rate_ok": out.sample_rate == wav.sample_rate,
        "frames_ok": out.frames == wav.frames,
        "channels_ok": out.channels == wav.channels,
        "lag_samples": alignment_lag(wav.samples, out.samples),
        "path": path,
    }
    return info
