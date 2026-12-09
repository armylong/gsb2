"""C++ 高性能内核的 Python 包装。

:class:`FastWindowEngine` 与 :class:`sensor_window.reference.ReferenceWindowEngine`
拥有完全相同的构造参数与 ``process / snapshot / run / reset`` 接口, 产出同一种
:class:`~sensor_window.spec.RunResult`。

内核是随包编译的 CPython C++ 扩展 ``sensor_window._core``(源码在 ``src/core.cpp``,
用 ``scripts/build.sh`` 构建, 无第三方依赖)。设置环境变量
``SENSOR_WINDOW_CORE=_core_asan`` 可切换到 ASan/UBSan 调试构建。

另有 :func:`run_columnar` 列式零拷贝入口, 面向 ``array('d')/array('i')``
等紧凑列, 适合百万级数据的最低开销 / 最低内存回放。
"""

from __future__ import annotations

import importlib
import os
from typing import Any, Mapping, Optional, Sequence

from .spec import (
    Alert,
    GroupStats,
    RunResult,
    validate_config,
)

__all__ = ["FastWindowEngine", "run_pipeline", "run_columnar", "core_available", "CORE_NAME"]

CORE_NAME = os.environ.get("SENSOR_WINDOW_CORE", "_core")


def _load_core():
    return importlib.import_module(f"{__package__}.{CORE_NAME}")


try:
    _core = _load_core()
    CORE_AVAILABLE = True
    CORE_IMPORT_ERROR: Optional[BaseException] = None
except Exception as exc:  # 未构建扩展时给出可操作的报错
    _core = None  # type: ignore[assignment]
    CORE_AVAILABLE = False
    CORE_IMPORT_ERROR = exc


def core_available() -> bool:
    """返回原生内核是否已成功加载。"""
    return CORE_AVAILABLE


def _require_core():
    if not CORE_AVAILABLE:
        raise RuntimeError(
            "sensor_window 原生内核未构建或加载失败。请先运行: bash scripts/build.sh\n"
            f"原始导入错误: {CORE_IMPORT_ERROR!r}"
        ) from CORE_IMPORT_ERROR
    return _core


class FastWindowEngine:
    """C++ 加速的滑动窗口统计 + 连续越限告警引擎(接口与参考实现一致)。"""

    def __init__(
        self,
        window_sec: float = 60.0,
        quantiles: Sequence[float] = (0.5, 0.9, 0.95, 0.99),
        low: Optional[float] = None,
        high: Optional[float] = None,
        consecutive: int = 3,
        limits: Optional[Mapping[tuple[str, ...], tuple[Optional[float], Optional[float]]]] = None,
    ) -> None:
        (w, qs, lo, hi, k, norm_limits) = validate_config(
            window_sec, quantiles, low, high, consecutive, limits
        )
        core = _require_core()
        self._quantiles = qs
        self._core = core.Engine(w, qs, lo, hi, k, norm_limits)

    def process(self, events: Sequence[Any]) -> None:
        """送入一批行式事件 ``(ts, keys_tuple, value)`` / :class:`~sensor_window.spec.Event`。"""
        self._core.process(events)

    def snapshot(self) -> RunResult:
        groups_raw, alerts_raw = self._core.snapshot()
        groups = tuple(
            GroupStats(
                group=gt,
                count=int(count),
                total_seen=int(total_seen),
                mean=mean,
                variance=variance,
                std=stddev,
                quantiles=tuple(qvals),
            )
            for (gt, count, total_seen, mean, variance, stddev, qvals) in groups_raw
        )
        alerts = tuple(
            Alert(
                index=int(index),
                group=gt,
                ts=ts,
                value=value,
                side=side,
                threshold=threshold,
                streak=int(streak),
            )
            for (index, gt, ts, value, side, threshold, streak) in alerts_raw
        )
        return RunResult(groups=groups, alerts=alerts,
                         event_count=int(self._core.event_count()))

    def run(self, events: Sequence[Any]) -> RunResult:
        """处理整批事件并返回结果。"""
        self.process(events)
        return self.snapshot()

    def reset(self) -> None:
        self._core.reset()


def run_pipeline(
    events: Sequence[Any],
    window_sec: float = 60.0,
    quantiles: Sequence[float] = (0.5, 0.9, 0.95, 0.99),
    low: Optional[float] = None,
    high: Optional[float] = None,
    consecutive: int = 3,
    limits: Optional[Mapping[tuple[str, ...], tuple[Optional[float], Optional[float]]]] = None,
) -> RunResult:
    """一站式: 构造 :class:`FastWindowEngine`、处理全部事件、取回结果。"""
    return FastWindowEngine(
        window_sec=window_sec,
        quantiles=quantiles,
        low=low,
        high=high,
        consecutive=consecutive,
        limits=limits,
    ).run(events)


def run_columnar(
    ts: Any,
    gids: Any,
    values: Any,
    key_table: Sequence[tuple[str, ...]],
    window_sec: float = 60.0,
    quantiles: Sequence[float] = (0.5, 0.9, 0.95, 0.99),
    low: Optional[float] = None,
    high: Optional[float] = None,
    consecutive: int = 3,
    limits: Optional[Mapping[tuple[str, ...], tuple[Optional[float], Optional[float]]]] = None,
) -> RunResult:
    """列式快路径。

    ``ts`` / ``values`` 为 ``array('d')`` 或其它可导出 double 缓冲的序列
    (也接受 float 列表); ``gids`` 为 ``array('i')/array('q')`` 或 int 列表;
    ``key_table[gid]`` 是该 gid 对应的分组键元组。其余配置同 :func:`run_pipeline`。
    """
    engine = FastWindowEngine(
        window_sec=window_sec,
        quantiles=quantiles,
        low=low,
        high=high,
        consecutive=consecutive,
        limits=limits,
    )
    engine._core.process_columns(ts, gids, values, key_table)
    return engine.snapshot()
