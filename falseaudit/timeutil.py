"""时间解析与常用统计分位。

输入时间字段支持三种写法:

* 数字 (int/float/数字字符串): 自 Unix 纪元起的秒数;
* ISO 8601 / ``YYYY-MM-DD HH:MM:SS`` (可带 ``Z`` 或时区偏移);
* 裸 ``HH:MM:SS``: 当作当天 0 点起的秒数 (适合班表)。

不带时区的字符串按 UTC 处理, 保证不同机器、不同时区跑出同一结果。
内部统一用 ``float`` 秒表示; 整数秒数据的加减在 2^53 以内精确。
"""

from __future__ import annotations

import datetime as _dt
import math
import re
from typing import Union

Number = Union[int, float]

_BARE_CLOCK = re.compile(r"^\s*(\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?\s*$")


class TimeParseError(ValueError):
    pass


def parse_time(value, *, field: str = "time") -> float:
    """把各种时间写法解析成秒 (float)。"""
    if value is None:
        raise TimeParseError(f"{field} 为空")
    if isinstance(value, bool):
        raise TimeParseError(f"{field} 不能是布尔值: {value!r}")
    if isinstance(value, (int, float)):
        return float(value)
    if not isinstance(value, str):
        raise TimeParseError(f"{field} 类型不支持: {type(value)!r}")
    s = value.strip()
    if not s:
        raise TimeParseError(f"{field} 为空字符串")

    # 纯数字 -> epoch 秒
    try:
        return float(s)
    except ValueError:
        pass

    # 裸钟点 HH:MM:SS
    m = _BARE_CLOCK.match(s)
    if m:
        hh, mm, ss = m.group(1), m.group(2), m.group(3) or "0"
        return int(hh) * 3600 + int(mm) * 60 + float(ss)

    # ISO / "YYYY-MM-DD HH:MM:SS"
    txt = s
    if txt.endswith("Z"):
        txt = txt[:-1] + "+00:00"
    try:
        dt = _dt.datetime.fromisoformat(txt)
    except ValueError as exc:
        raise TimeParseError(f"{field} 无法解析时间 {value!r}: {exc}") from exc
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=_dt.timezone.utc)
    return dt.timestamp()


def format_time(seconds: float, *, iso: bool = True) -> str:
    """把秒格式化成 ISO UTC 字符串 (报告里给人看)。"""
    dt = _dt.datetime.fromtimestamp(float(seconds), tz=_dt.timezone.utc)
    if iso:
        return dt.strftime("%Y-%m-%dT%H:%M:%S") + "Z"
    return dt.strftime("%Y-%m-%d %H:%M:%S")


def _norm_cdf(x: float) -> float:
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def z_value(confidence: float) -> float:
    """置信水平对应的双侧正态分位 (用 erf 二分求逆, 全精度)。"""
    if not 0.5 < confidence < 1.0:
        raise ValueError(f"confidence 必须在 (0.5, 1) 之间, 收到 {confidence}")
    target = 1.0 - (1.0 - confidence) / 2.0
    lo, hi = 0.0, 10.0
    for _ in range(80):
        mid = (lo + hi) / 2.0
        if _norm_cdf(mid) < target:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2.0
