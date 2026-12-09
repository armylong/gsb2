"""题述"线上纯 Python 原型"的忠实重建: :class:`NaivePrototypeEngine`。

它与 :class:`sensor_window.reference.ReferenceWindowEngine` / C++ 内核执行
**完全相同的统计口径与告警状态机**(同一窗口边界、同一分位数定义、同一连续
越限规则), 区别只在工程形态:

* 窗口用 ``deque`` 保序淘汰(口径所必需);
* 为了"实时维护高精度分位数", 每个事件都用 ``bisect.insort`` 把值插入
  一个有序 list, 淘汰时再 ``bisect_left + pop`` 删除 —— 单次插入/删除都是
  O(窗口长度) 的列表搬移, 百万级事件下这正是纯 Python 原型耗时数十秒、
  内存随窗口对象膨胀的来源;
* 分位数直接从有序 list 按 type-7 插值读取(与最终 ``sorted()`` 结果同序)。

本类同时是性能基准的正式纯 Python 基线(``scripts/benchmark.py`` 的 30x 门
对照对象), 也可用于独立的口径交叉验证。它不是故意写慢的稻草人: 所有操作
都是该类原型最自然的直白写法, 且结果与高性能模块逐条/逐值对齐。
"""

from __future__ import annotations

import math
from bisect import bisect_left, insort
from collections import deque
from typing import Any, Iterable, Optional, Sequence

from .spec import Alert, GroupStats, RunResult, quantile_linear, validate_config

__all__ = ["NaivePrototypeEngine"]


class _ProtoGroup:
    __slots__ = (
        "keys", "win", "ordered", "wm", "total_seen", "n",
        "sum", "streak", "has_low", "has_high", "low", "high",
    )

    def __init__(self, keys, has_low, has_high, low, high):
        self.keys = keys
        self.win: deque[tuple[float, float]] = deque()
        self.ordered: list[float] = []   # 持续维护的有序窗口值(高精度分位数)
        self.wm = -math.inf
        self.total_seen = 0
        self.n = 0
        self.sum = 0.0
        self.streak = 0
        self.has_low = has_low
        self.has_high = has_high
        self.low = low
        self.high = high


class NaivePrototypeEngine:
    """线上纯 Python 原型风格的滑动窗口引擎(逐事件维护有序分位结构)。"""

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
        self._groups: dict[tuple[str, ...], _ProtoGroup] = {}
        self._order: list[tuple[str, ...]] = []
        self._alerts: list[Alert] = []
        self._event_count = 0

    def reset(self) -> None:
        self._groups.clear()
        self._order.clear()
        self._alerts.clear()
        self._event_count = 0

    def _get_group(self, keys: tuple[str, ...]) -> _ProtoGroup:
        g = self._groups.get(keys)
        if g is None:
            lim = self.limits.get(keys) if self.limits else None
            if lim is not None:
                lo, hi = lim
                g = _ProtoGroup(keys, lo is not None, hi is not None,
                                lo if lo is not None else 0.0,
                                hi if hi is not None else 0.0)
            else:
                g = _ProtoGroup(keys, self.low is not None, self.high is not None,
                                self.low if self.low is not None else 0.0,
                                self.high if self.high is not None else 0.0)
            self._groups[keys] = g
            self._order.append(keys)
        return g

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

            # 淘汰: deque 队首按时间戳扫描, 同时从有序 list 删除对应值。
            while g.win and g.win[0][0] < cut:
                _old_ts, old_v = g.win[0]
                g.win.popleft()
                pos = bisect_left(g.ordered, old_v)
                # 重复值时 bisect_left 命中其中一个等价位置, 多重集语义不变。
                g.ordered.pop(pos)
                g.n -= 1
                g.sum -= old_v

            g.win.append((ts, v))
            insort(g.ordered, v)   # O(窗口长度) 的有序维护 —— 原型的主要开销
            g.n += 1
            g.sum += v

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
                        index=index, group=keys, ts=ts, value=v,
                        side=side, threshold=threshold, streak=g.streak,
                    ))
            else:
                g.streak = 0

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
            # ordered 始终有序, 直接做 type-7 插值。
            qvals = tuple(quantile_linear(g.ordered, q) for q in qs)
            stats.append(GroupStats(
                group=keys, count=g.n, total_seen=g.total_seen,
                mean=mean, variance=variance, std=std, quantiles=qvals,
            ))
        return RunResult(groups=tuple(stats), alerts=tuple(self._alerts),
                         event_count=self._event_count)

    def run(self, events: Iterable[Any]) -> RunResult:
        self.process(events)
        return self.snapshot()
