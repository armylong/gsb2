"""三种八位量化编码的纯 numpy 实现。

- alaw : G.711 A 律压扩 (欧洲/中国电话网)
- ulaw : G.711 μ 律压扩 (北美/日本电话网, μ=255)
- pcm8 : 八位等间距均匀量化 (对照用, 量化阶 256)

输入/输出统一为 16 bit 有符号 PCM (int16), 码统一为 uint8。
alaw/ulaw 的标量参考实现取 ITU-T G.711 经典算法, 启动时一次性构造
65536 项编码表与 256 项解码表; verify_fixed 会用标准库 audioop 对
全部 65536 个输入做逐值比对 (Python 3.13 以下可用)。
"""

from __future__ import annotations

import numpy as np

from . import CODEC_IDS

BIAS = 0x84       # μ 律偏置 132
ULAW_CLIP = 32635
ALAW_CLIP = 32635
# A 律段号阈值: |p| >= THRESH[seg-1] 进入第 seg 段
ALAW_THRESH = (256, 512, 1024, 2048, 4096, 8192, 16384, 32768)

# ---- 标量参考实现 (仅用于建表) -------------------------------------------


def _linear2ulaw(pcm: int) -> int:
    """G.711 μ 律编码 (与标准库 audioop 全 65536 输入逐值一致)。

    G.711 对负半轴有非对称取整: 取幅度时 |p|+3 再统一加 BIAS,
    使负输入的判决边界相对正输入平移半步; 正值直接加 BIAS。
    """
    sign = 0
    if pcm < 0:
        pcm = -pcm + 3
        sign = 0x80
    if pcm > ULAW_CLIP:
        pcm = ULAW_CLIP
    pcm += BIAS
    exponent = 7
    mask = 0x4000
    while exponent > 0 and (pcm & mask) == 0:
        exponent -= 1
        mask >>= 1
    mantissa = (pcm >> (exponent + 3)) & 0x0F
    return (~(sign | (exponent << 4) | mantissa)) & 0xFF


def _ulaw2linear(u: int) -> int:
    u = (~u) & 0xFF
    sign = u & 0x80
    exponent = (u >> 4) & 0x07
    mantissa = u & 0x0F
    t = ((mantissa << 3) + BIAS) << exponent
    t -= BIAS
    return -t if sign else t


def _linear2alaw(pcm: int) -> int:
    """G.711 A 律编码 (与标准库 audioop 全 65536 输入逐值一致)。

    两个容易写错的细节:
      - 异或前正值置符号位 (0x80)、负值清零;
      - 负半轴在精确判决边界不进位, 做法是取 |p|-1 后再走与正值
        相同的截断流程 (G.711 非对称取整)。
    mantissa 取段内有效位的高 4 位: seg0 为 p>>4, 其后为 p>>(seg+3)。
    """
    if pcm >= 0:
        sign = 0x80
        p = pcm
    else:
        sign = 0
        p = -pcm - 1
    if p > ALAW_CLIP:
        p = ALAW_CLIP

    segment = 0
    while segment < 7 and p >= ALAW_THRESH[segment]:
        segment += 1
    if segment == 0:
        mantissa = (p >> 4) & 0x0F
    else:
        mantissa = (p >> (segment + 3)) & 0x0F
    return ((sign | (segment << 4) | mantissa) ^ 0x55) & 0xFF


def _alaw2linear(a: int) -> int:
    a ^= 0x55
    segment = (a >> 4) & 0x07
    t = (a & 0x0F) << 4
    if segment == 0:
        t += 8
    elif segment == 1:
        t += 0x108
    else:
        t += 0x108
        t <<= segment - 1
    return t if (a & 0x80) else -t


def _linear2pcm8(pcm: int) -> int:
    # 中平 (mid-tread) 均匀量化: 电平为 256 的整数倍, 0 本身是一个量化电平
    code = int(round(128.0 + pcm / 256.0))
    if code < 0:
        code = 0
    elif code > 255:
        code = 255
    return code


def _pcm82linear(code: int) -> int:
    return (code - 128) * 256


# ---- 查表向量化接口 --------------------------------------------------------

_ENC = {}  # codec -> np.ndarray[65536] uint8
_DEC = {}  # codec -> np.ndarray[256] int16
_PREV_CODE = {}   # 按电平排序后的前一个码
_NEXT_CODE = {}


def _build_tables() -> None:
    enc_funcs = {"alaw": _linear2alaw, "ulaw": _linear2ulaw, "pcm8": _linear2pcm8}
    dec_funcs = {"alaw": _alaw2linear, "ulaw": _ulaw2linear, "pcm8": _pcm82linear}

    for codec in CODEC_IDS:
        enc = np.empty(65536, dtype=np.uint8)
        for pcm in range(-32768, 32768):
            enc[pcm & 0xFFFF] = enc_funcs[codec](pcm)
        dec = np.empty(256, dtype=np.int16)
        for code in range(256):
            dec[code] = dec_funcs[codec](code)
        _ENC[codec] = enc
        _DEC[codec] = dec

        # μ 律有正零/负零两个码解到同一电平 (0), 因此邻居要在
        # “严格不同的电平”之间取, 不能直接用 argsort 的相邻项
        order = np.argsort(dec, kind="stable")
        sorted_levels = dec[order]
        unique_levels, first_idx = np.unique(sorted_levels, return_index=True)
        rank = np.searchsorted(unique_levels, dec)
        prev_code = np.full(256, -1, dtype=np.int16)
        next_code = np.full(256, -1, dtype=np.int16)
        for code in range(256):
            r = int(rank[code])
            if r > 0:
                prev_code[code] = order[first_idx[r - 1]]
            if r < unique_levels.size - 1:
                next_code[code] = order[first_idx[r + 1]]
        _PREV_CODE[codec] = prev_code
        _NEXT_CODE[codec] = next_code


_build_tables()


def encode(codec: str, pcm: np.ndarray) -> np.ndarray:
    """int16 序列 -> uint8 码序列。"""
    if codec not in _ENC:
        raise ValueError(f"未知编码类型: {codec!r}, 可选 {CODEC_IDS}")
    pcm = np.ascontiguousarray(pcm, dtype=np.int16)
    return _ENC[codec][pcm.view(np.uint16)]


def decode(codec: str, codes: np.ndarray) -> np.ndarray:
    """uint8 码序列 -> int16 恢复序列。"""
    if codec not in _DEC:
        raise ValueError(f"未知编码类型: {codec!r}, 可选 {CODEC_IDS}")
    codes = np.ascontiguousarray(codes, dtype=np.uint8)
    return _DEC[codec][codes]


def decode_level(codec: str, code: int) -> int:
    """单个码的恢复电平。"""
    return int(_DEC[codec][code & 0xFF])


def adjacent_info(codec: str, code: int) -> dict:
    """返回该码在电平轴上的相邻码与量化间隔。

    注意 alaw/ulaw 的码值经过翻转/异或, 数值上相邻的码在电平轴上
    并不相邻, 因此这里一律按解码电平排序来取邻居。
    """
    code &= 0xFF
    dec = _DEC[codec]
    level = int(dec[code])
    prev_c = int(_PREV_CODE[codec][code])
    next_c = int(_NEXT_CODE[codec][code])
    lower_level = int(dec[prev_c]) if prev_c >= 0 else None
    upper_level = int(dec[next_c]) if next_c >= 0 else None
    return {
        "code": code,
        "level": level,
        "prev_code": prev_c if prev_c >= 0 else None,
        "next_code": next_c if next_c >= 0 else None,
        "lower_level": lower_level,
        "upper_level": upper_level,
        "step_below": None if lower_level is None else level - lower_level,
        "step_above": None if upper_level is None else upper_level - level,
    }


def all_levels(codec: str) -> np.ndarray:
    """256 个码按码序对应的解码电平 (绘图/核对用)。"""
    return _DEC[codec].copy()
