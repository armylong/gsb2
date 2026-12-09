"""纯 Python 参考口径实现 (权威 oracle)。

这是任务描述中"线上纯 Python 原型"的可执行、可核对版本: 代码刻意保持直白,
不做任何向量化或原生加速, 每个操作都与 :mod:`sensor_window._core` 的 C++
内核按相同顺序执行, 因此两者在同一事件流上应给出逐条一致的告警和
(在严格容差内、实践中通常逐位相同的)统计值。

也可以单独使用本模块: 它只依赖标准库, 行为确定、可复现。
"""

from __future__ import annotations

import math
from collections import deque
from typing import Any, Iterable, Optional, Sequence

from .spec import (
    Alert,
    Event,
    GroupStats,
    RunResult,
    quantile_linear,
    validate_config,
)

__all__ = ["ReferenceWindowEngine"]


class _GroupState:
    __slots__ = (
        "keys", "win", "wm", "total_seen", "n", "sum", "sumsq",
        "streak", "has_low", "has_high", "low", "high",
    )

    def __init__(self, keys: tuple, has_low: bool, has_high: bool,
                 low: float, high: float):
        self.keys = keys
        self.win: deque[tuple[float, float]] = deque()
        self.wm: float = -math.inf
        self.total_seen = 0
        self.n = 0
        self.sum = 0.0
        self.sumsq = 0.0
        self.streak = 0
        self.has_low = has_low
        self.has_high = has_high
        self.low = low
        self.high = high


class ReferenceWindowEngine:
    """纯 Python 滑动窗口统计 + 连续越限告警引擎。

    参数与 :class:`sensor_window.fast.FastWindowEngine` 完全一致。
    支持分批 :meth:`process` (跨批次全局事件下标与告警状态连续),
    任意时刻 :meth:`snapshot` 取回当前结果。
    """

    def __init__(
        self,
        window_sec: float = 60.0,
        quantiles: Sequence[float] = (0.5, 0.9, 0.95, 0.99),
        low: Optional[float] = None,
        high: Optional[float] = None,
        consecutive: int = 3,
        limits: Optional[dict] = None,
    ) -> None:
        (self.window_sec, self.quantiles, self.low, self.high,
         self.consecutive, self.limits) = validate_config(
            window_sec, quantiles, low, high, consecutive, limits
        )
        self._groups: dict[tuple[str, ...], _GroupState] = {}
        self._order: list[tuple[str, ...]] = []
        self._alerts: list[Alert] = []
        self._event_count = 0

    # -- 状态管理 -----------------------------------------------------------

    def reset(self) -> None:
        self._groups.clear()
        self._order.clear()
        self._alerts.clear()
        self._event_count = 0

    def _get_group(self, keys: tuple[str, ...]) -> _GroupState:
        g = self._groups.get(keys)
        if g is None:
            lim = self.limits.get(keys) if self.limits else None
            if lim is not None:
                lo, hi = lim
                g = _GroupState(keys, lo is not None, hi is not None,
                                lo if lo is not None else 0.0,
                                hi if hi is not None else 0.0)
            else:
                g = _GroupState(keys, self.low is not None, self.high is not None,
                                self.low if self.low is not None else 0.0,
                                self.high if self.high is not None else 0.0)
            self._groups[keys] = g
            self._order.append(keys)
        return g

    # -- 主热路径(刻意与 C++ handle_event 同构) ------------------------------

    def process(self, events: Iterable[Any]) -> None:
        W = self.window_sec
        K = self.consecutive
        for ev in events:
            ts, keys, value = ev
            if not isinstance(keys, tuple):
                keys = tuple(keys)
            ts = float(ts)
            v = float(value)
            if not math.isfinite(ts) or not math.isfinite(v):
                raise ValueError("timestamp and value must be finite numbers")

            g = self._get_group(keys)
            index = self._event_count
            self._event_count += 1

            g.total_seen += 1
            if math.isinf(g.wm):
                g.wm = ts
            elif ts > g.wm:
                g.wm = ts
            cut = g.wm - W
            while g.win and g.win[0][0] < cut:
                old_ts, old_v = g.win[0]
                g.win.popleft()
                g.n -= 1
                g.sum -= old_v
                g.sumsq -= old_v * old_v

            g.win.append((ts, v))
            g.n += 1
            g.sum += v
            g.sumsq += v * v

            breach = False
            side = ""
            threshold = 0.0
            if g.has_high and v > g.high:
                breach = True
                side = "high"
                threshold = g.high
            elif g.has_low and v < g.low:
                breach = True
                side = "low"
                threshold = g.low

            if breach:
                g.streak += 1
                if g.streak == K:
                    self._alerts.append(Alert(
                        index=index,
                        group=keys,
                        ts=ts,
                        value=v,
                        side=side,
                        threshold=threshold,
                        streak=g.streak,
                    ))
            else:
                g.streak = 0

    # -- 结果取回 ------------------------------------------------------------

    def snapshot(self) -> RunResult:
        stats: list[GroupStats] = []
        qs = self.quantiles
        for keys in self._order:
            g = self._groups[keys]
            if g.n == 0:
                stats.append(GroupStats(
                    group=keys, count=0, total_seen=g.total_seen,
                    mean=None, variance=None, std=None,
                    quantiles=(None,) * len(qs),
                ))
                continue

            mean = g.sum / g.n
            acc = 0.0
            for _ts, v in g.win:
                d = v - mean
                acc += d * d
            variance = acc / g.n
            std = math.sqrt(variance)

            values = [v for _ts, v in g.win]
            values.sort()
            qvals = tuple(quantile_linear(values, q) for q in qs)

            stats.append(GroupStats(
                group=keys,
                count=g.n,
                total_seen=g.total_seen,
                mean=mean,
                variance=variance,
                std=std,
                quantiles=qvals,
            ))

        return RunResult(groups=tuple(stats), alerts=tuple(self._alerts),
                         event_count=self._event_count)

    def run(self, events: Iterable[Any]) -> RunResult:
        """处理整批事件并返回最终结果(最常用的一站式入口)。"""
        self.process(events)
        return self.snapshot()
