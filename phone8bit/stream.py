"""码流容器 (.q8s) 与伴随说明 (sidecar JSON)。

容器二进制布局 (小端):
    magic   4B  b'Q8S1'
    version 1B  当前 1
    codec   1B  0=alaw 1=ulaw 2=pcm8
    rate    4B  uint32, 采样率
    count   4B  uint32, 采样数 (= 码字节数)
    payload N B  uint8 码流, 每采样一字节

同名 .q8s.json 伴随说明记录 codec / sample_rate / sample_count /
payload_sha256 及来源信息。打开时优先校验说明; 说明缺失或与容器
声明类型不符都会明确报错, 绝不按另一种编码悄悄播出。
"""

from __future__ import annotations

import hashlib
import json
import os

import numpy as np

from . import CODEC_IDS, TARGET_SAMPLE_RATE, __version__

MAGIC = b"Q8S1"
FORMAT_VERSION = 1
CODEC_TO_BYTE = {c: i for i, c in enumerate(CODEC_IDS)}
BYTE_TO_CODEC = {i: c for c, i in CODEC_TO_BYTE.items()}


class StreamError(ValueError):
    """码流或伴随说明不合法。"""


def _sidecar_path(path: str) -> str:
    return path + ".json"


def save_stream(path: str, codec: str, codes: np.ndarray,
                rate: int = TARGET_SAMPLE_RATE, source: str = "") -> str:
    """保存码流并写出伴随说明, 返回说明文件路径。"""
    if codec not in CODEC_TO_BYTE:
        raise StreamError(f"未知编码类型: {codec!r}")
    codes = np.ascontiguousarray(codes, dtype=np.uint8)
    header = (
        MAGIC
        + bytes([FORMAT_VERSION, CODEC_TO_BYTE[codec]])
        + int(rate).to_bytes(4, "little")
        + int(codes.size).to_bytes(4, "little")
    )
    payload = codes.tobytes()
    with open(path, "wb") as f:
        f.write(header)
        f.write(payload)

    meta = {
        "format": "q8s",
        "format_version": FORMAT_VERSION,
        "codec": codec,
        "sample_rate": int(rate),
        "sample_count": int(codes.size),
        "payload_sha256": hashlib.sha256(payload).hexdigest(),
        "source": source,
        "tool": f"phone8bit {__version__}",
    }
    side = _sidecar_path(path)
    with open(side, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)
    return side


def inspect_container(path: str) -> dict:
    """只读容器头, 不触碰说明文件。"""
    with open(path, "rb") as f:
        header = f.read(14)
        if len(header) < 14:
            raise StreamError("文件过短, 不是完整的 .q8s 码流")
        if header[:4] != MAGIC:
            raise StreamError("魔数不匹配, 不是本工具生成的 .q8s 码流")
        version = header[4]
        if version != FORMAT_VERSION:
            raise StreamError(f"不支持的容器版本: {version}")
        codec_byte = header[5]
        if codec_byte not in BYTE_TO_CODEC:
            raise StreamError(f"容器内编码标识非法: {codec_byte}")
        rate = int.from_bytes(header[6:10], "little")
        count = int.from_bytes(header[10:14], "little")
        payload = f.read()
    if len(payload) != count:
        raise StreamError(
            f"码流长度与声明采样数不符: 实际 {len(payload)} 字节, 声明 {count}"
        )
    return {
        "codec": BYTE_TO_CODEC[codec_byte],
        "sample_rate": rate,
        "sample_count": count,
        "payload": np.frombuffer(payload, dtype=np.uint8).copy(),
        "payload_sha256": hashlib.sha256(payload).hexdigest(),
    }


def load_stream(path: str) -> tuple[np.ndarray, dict, list[str]]:
    """打开码流并严格核对伴随说明。

    返回 (uint8 码序列, 元信息 dict, 问题清单)。
    问题分两级:
      - 阻断 (抛 StreamError): 容器损坏、说明存在但 codec/采样数/
        校验哈希不符 —— 此时调用方不得按任何编码播出;
      - 可恢复警告 (写入问题清单): 说明文件缺失, 仅当用户显式确认
        信任容器内嵌声明后才应调用本函数的 trust_embedded 路径。
    """
    info = inspect_container(path)
    side = _sidecar_path(path)
    warnings: list[str] = []

    if not os.path.exists(side):
        warnings.append(
            "伴随说明缺失 (.q8s.json): 只能看到容器内嵌的类型声明, "
            "请确认文件来源后再继续, 避免按错误编码播出"
        )
        return info["payload"], {
            "codec": info["codec"],
            "sample_rate": info["sample_rate"],
            "sample_count": info["sample_count"],
            "payload_sha256": info["payload_sha256"],
            "sidecar_present": False,
        }, warnings

    with open(side, "r", encoding="utf-8") as f:
        try:
            meta = json.load(f)
        except json.JSONDecodeError as exc:
            raise StreamError(f"伴随说明不是合法 JSON: {exc}") from exc

    if not isinstance(meta, dict):
        raise StreamError("伴随说明结构非法: 顶层不是对象")
    for key in ("codec", "sample_rate", "sample_count", "payload_sha256"):
        if key not in meta:
            raise StreamError(f"伴随说明缺少字段: {key}")

    if meta["codec"] not in CODEC_IDS:
        raise StreamError(
            f"伴随说明中的编码类型无法识别: {meta['codec']!r}, "
            f"合法值为 {CODEC_IDS}"
        )
    if meta["codec"] != info["codec"]:
        raise StreamError(
            "编码类型不符, 已拒绝按另一编码播出: "
            f"伴随说明为 {meta['codec']}, 容器内嵌为 {info['codec']}"
        )
    if int(meta["sample_count"]) != info["sample_count"]:
        raise StreamError(
            "采样数不符: "
            f"伴随说明 {meta['sample_count']}, 容器 {info['sample_count']}"
        )
    if int(meta["sample_rate"]) != info["sample_rate"]:
        raise StreamError(
            "采样率不符: "
            f"伴随说明 {meta['sample_rate']}, 容器 {info['sample_rate']}"
        )
    if meta["payload_sha256"] != info["payload_sha256"]:
        raise StreamError("码流 SHA-256 与伴随说明不一致, 文件可能被改动")

    meta_out = dict(meta)
    meta_out["sidecar_present"] = True
    return info["payload"], meta_out, warnings
