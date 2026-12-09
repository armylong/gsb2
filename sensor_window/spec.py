"""公共数据结构与口径定义。

本模块只依赖 Python 标准库。纯 Python 参考实现 (:mod:`sensor_window.reference`)
与 C++ 高性能内核 (:mod:`sensor_window.fast`) 都产出这里定义的 :class:`RunResult`,
因此差分对齐可以直接逐字段比较。

口径(权威定义, 两套实现严格一致)
--------------------------------
* 事件 ``Event(ts, keys, value)`` 按输入列表顺序处理; ``keys`` 是一个或多个
  分组维度组成的元组, 整个元组作为一个分组键。
* 每个分组维护长度 ``window_sec`` 的滑动时间窗口。维护组内水位
  ``wm = 已见最大 ts``; 每次事件先更新水位, 再从**到达顺序队首**淘汰所有满足
  ``entry.ts < wm - window_sec`` 的条目(边界 ``==`` 保留, 即窗口覆盖
  ``[wm-W, wm]``)。时间戳微幅乱序(抖动远小于 W)下, 队首扫描与事件时间窗口
  等价; 该定义同时对任意乱序给出确定、可复现的结果。
* 均值用维护式 ``sum / n``; 方差用窗口内两趟中心化
  ``sum((v-mean)^2) / n``(总体方差, 非负、无灾难性抵消); ``std = sqrt(var)``。
  求和/平方和的加减顺序在两套实现中逐操作一致。
* 分位数采用与 NumPy ``linear``(type-7) 相同的定义: 排序后位置
  ``h = q*(n-1)``, ``qval = x[floor(h)] + frac*(x[floor(h)+1]-x[floor(h)])``。
* 告警为"连续越限 episode 触发": 事件严格满足 ``v > high`` 或 ``v < low`` 记为
  越限; 组内连续越限计数 +1, 当计数**恰好等于** ``consecutive`` 时产出一条
  :class:`Alert`(每个连续越限段只告警一次); 遇到任一未越限事件计数清零。
  支持按分组键配置 ``limits`` 覆盖全局阈值。
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any, Mapping, NamedTuple, Optional, Sequence, Tuple

__all__ = [
    "Event",
    "Alert",
    "GroupStats",
    "RunResult",
    "QuantileTuple",
    "validate_config",
    "quantile_linear",
    "normalize_limits",
]

QuantileTuple = Tuple[float, ...]
LimitPair = Tuple[Optional[float], Optional[float]]
LimitsMap = Mapping[Tuple[str, ...], LimitPair]


class Event(NamedTuple):
    """一条传感器事件: 时间戳(秒, float), 分组键元组, 测量值。

    用 NamedTuple 而非 dataclass: 它本身就是元组, C++ 热路径可以直接按元组
    字段解析, 无需逐属性反射; 同时保留 ``.ts / .keys / .value`` 可读属性。
    """

    ts: float
    keys: Tuple[str, ...]
    value: float


@dataclass(frozen=True)
class Alert:
    """一条连续越限告警明细。"""

    index: int                 # 事件在整个输入流中的 0-based 全局下标(跨批次连续)
    group: Tuple[str, ...]     # 分组键
    ts: float                  # 触发事件的时间戳
    value: float              # 触发事件的测量值
    side: str                 # "high" / "low"
    threshold: float           # 命中的阈值
    streak: int                # 触发时连续越限计数(= 配置的 consecutive)

    def as_tuple(self) -> Tuple[Any, ...]:
        return (self.index, self.group, self.ts, self.value,
                self.side, self.threshold, self.streak)


@dataclass(frozen=True)
class GroupStats:
    """一个分组在某次快照时刻的窗口统计。窗口为空时统计字段为 None。"""

    group: Tuple[str, ...]
    count: int                       # 当前窗口内条目数
    total_seen: int                  # 该组累计接收事件数(含已淘汰)
    mean: Optional[float]
    variance: Optional[float]        # 总体方差
    std: Optional[float]
    quantiles: Tuple[Optional[float], ...]  # 与配置 quantiles 顺序对齐


@dataclass(frozen=True)
class RunResult:
    """一次处理/快照取回的全部结果: 分组统计(按首次出现顺序) + 告警(按触发顺序)。"""

    groups: Tuple[GroupStats, ...] = field(default_factory=tuple)
    alerts: Tuple[Alert, ...] = field(default_factory=tuple)
    event_count: int = 0

    def alert_keys(self) -> Tuple[Tuple[Any, ...], ...]:
        """便于逐条精确比对的告警元组序列。"""
        return tuple(a.as_tuple() for a in self.alerts)


def quantile_linear(sorted_values: Sequence[float], q: float) -> float:
    """type-7 线性插值分位数(与 C++ ``quantile_linear`` 逐操作一致)。

    调用方必须传入已升序排列的序列且非空。
    """
    n = len(sorted_values)
    if n == 1:
        return sorted_values[0]
    h = q * (n - 1)
    lo = math.floor(h)
    frac = h - lo
    if lo + 1 >= n:
        return sorted_values[-1]
    x0 = sorted_values[lo]
    x1 = sorted_values[lo + 1]
    return x0 + frac * (x1 - x0)


def _finite_number(x: Any, name: str, *, allow_none: bool = False) -> Optional[float]:
    if x is None:
        if allow_none:
            return None
        raise ValueError(f"{name} 不能为 None")
    if isinstance(x, bool):
        raise ValueError(f"{name} 必须是数值, 不能是 bool")
    try:
        f = float(x)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{name} 必须是数值, 得到 {x!r}") from exc
    if not math.isfinite(f):
        raise ValueError(f"{name} 必须是有限数, 得到 {x!r}")
    return f


def normalize_quantiles(quantiles: Sequence[float]) -> Tuple[float, ...]:
    qs = tuple(quantiles)
    for q in qs:
        qf = _finite_number(q, "quantile")
        if not 0.0 <= qf <= 1.0:
            raise ValueError(f"分位数必须在 [0, 1] 内, 得到 {q!r}")
    return qs


def normalize_limits(limits: Optional[LimitsMap]) -> Optional[dict]:
    """把 ``{键: (low, high)}`` 归一化为键为 tuple、值为 (float|None, float|None) 的 dict。"""
    if limits is None:
        return None
    if not isinstance(limits, Mapping):
        raise TypeError("limits 必须是 dict/mapping: {分组键元组: (low, high)}")
    out: dict = {}
    for key, pair in limits.items():
        if not isinstance(key, tuple):
            raise TypeError("limits 的键必须是分组键元组, 如 ('dev-01', 'temp')")
        if len(pair) != 2:
            raise ValueError(f"limits[{key!r}] 必须是 (low, high) 二元组")
        low = _finite_number(pair[0], "limits.low", allow_none=True)
        high = _finite_number(pair[1], "limits.high", allow_none=True)
        if low is not None and high is not None and low >= high:
            raise ValueError(f"limits[{key!r}] 的 low 必须严格小于 high")
        out[key] = (low, high)
    return out


def validate_config(
    window_sec: float,
    quantiles: Sequence[float],
    low: Optional[float],
    high: Optional[float],
    consecutive: int,
    limits: Optional[LimitsMap],
) -> Tuple[float, Tuple[float, ...], Optional[float], Optional[float], int, Optional[dict]]:
    """校验并归一化引擎配置, 返回归一化后的参数。"""
    w = _finite_number(window_sec, "window_sec")
    assert w is not None
    if w <= 0.0:
        raise ValueError("window_sec 必须是正数")
    qs = normalize_quantiles(quantiles)
    lo = _finite_number(low, "low", allow_none=True)
    hi = _finite_number(high, "high", allow_none=True)
    if lo is not None and hi is not None and lo >= hi:
        raise ValueError("low 必须严格小于 high")
    if isinstance(consecutive, bool) or not isinstance(consecutive, int):
        raise ValueError("consecutive 必须是正整数")
    if consecutive < 1:
        raise ValueError("consecutive 必须 >= 1")
    norm_limits = normalize_limits(limits)
    return w, qs, lo, hi, consecutive, norm_limits
