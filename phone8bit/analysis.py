"""误差分析: 单采样核对、分段统计、恢复值再编码核对。"""

from __future__ import annotations

import numpy as np

from .g711 import decode, encode


def sample_record(codec: str, original: np.ndarray, codes: np.ndarray,
                  recovered: np.ndarray, index: int) -> dict:
    """某一采样的原值/八位码/恢复值/误差完整记录。"""
    n = original.size
    if n == 0:
        raise IndexError("输入为空")
    if index < 0 or index >= n:
        raise IndexError(f"采样索引越界: {index}, 有效范围 0..{n - 1}")
    return {
        "index": index,
        "original": int(original[index]),
        "code": int(codes[index]),
        "recovered": int(recovered[index]),
        "error": int(recovered[index]) - int(original[index]),
        "abs_error": abs(int(recovered[index]) - int(original[index])),
    }


def error_stats(original: np.ndarray, recovered: np.ndarray) -> dict:
    """一段范围内的误差统计 (电平单位为 int16 幅值)。"""
    original = original.astype(np.int64)
    recovered = recovered.astype(np.int64)
    err = recovered - original
    abs_err = np.abs(err)
    n = err.size
    if n == 0:
        return {"count": 0}
    return {
        "count": int(n),
        "mean_abs": float(abs_err.mean()),
        "rms": float(np.sqrt((err.astype(np.float64) ** 2).mean())),
        "max_abs": int(abs_err.max()),
        "max_abs_index": int(abs_err.argmax()),
        "mean_signed": float(err.mean()),
        "nonzero": int(np.count_nonzero(err)),
    }


def split_weak_strong(original: np.ndarray, threshold: int = 2048) -> tuple[np.ndarray, np.ndarray]:
    """按原音幅度绝对值分弱/强两段掩码 (默认阈值约 -24 dBFS)。"""
    amp = np.abs(original.astype(np.int32))
    weak = amp < threshold
    return weak, ~weak


def segment_stats(original: np.ndarray, recovered: np.ndarray,
                  threshold: int = 2048) -> dict:
    """弱段、强段分开统计, 并附零附近与满幅样本数。"""
    weak_mask, strong_mask = split_weak_strong(original, threshold)
    out = {"threshold": threshold, "weak": None, "strong": None}
    if weak_mask.any():
        out["weak"] = error_stats(original[weak_mask], recovered[weak_mask])
    if strong_mask.any():
        out["strong"] = error_stats(original[strong_mask], recovered[strong_mask])

    amp = np.abs(original.astype(np.int32))
    out["near_zero_count"] = int(np.count_nonzero(amp <= 128))
    out["near_full_count"] = int(np.count_nonzero(amp >= 32000))
    out["weak_count"] = int(weak_mask.sum())
    out["strong_count"] = int(strong_mask.sum())
    return out


def reencode_check(codec: str, recovered: np.ndarray,
                   first_codes: np.ndarray) -> dict:
    """对恢复值再编码, 核对哪些码发生变化。

    G.711 与本工具的均匀量化都是幂等的 (落在同一判决区间内的输入
    必然回到同一码), 正常情况下 changed 应为空; 非空即说明码流被
    外部改动或实现有缺陷。
    """
    second = encode(codec, recovered)
    first = np.ascontiguousarray(first_codes, dtype=np.uint8)
    changed_mask = second != first
    changed_idx = np.flatnonzero(changed_mask)
    changes = [
        {
            "index": int(i),
            "first_code": int(first[i]),
            "second_code": int(second[i]),
            "recovered_level": int(recovered[i]),
        }
        for i in changed_idx
    ]
    return {
        "codec": codec,
        "total": int(first.size),
        "changed_count": int(changed_mask.sum()),
        "changes": changes,
        "idempotent": not changes,
    }


def full_roundtrip(codec: str, original: np.ndarray) -> dict:
    """一次编码-解码的完整结果, 供 UI/CLI 共用。"""
    codes = encode(codec, original)
    recovered = decode(codec, codes)
    return {
        "codec": codec,
        "codes": codes,
        "recovered": recovered,
        "stats": error_stats(original, recovered),
        "segments": segment_stats(original, recovered),
        "reencode": reencode_check(codec, recovered, codes),
    }
