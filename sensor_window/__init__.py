"""sensor_window —— 海量多维传感器滑动窗口统计与连续越限告警的本地高性能模块。

公开入口:
    >>> from sensor_window import FastWindowEngine, ReferenceWindowEngine, run_pipeline
    >>> events = [(1.0, ("dev-01", "temp"), 23.5), ...]
    >>> result = run_pipeline(events, window_sec=60.0, consecutive=3,
    ...                       high=30.0, low=18.0)
    >>> result.groups[0].mean, result.groups[0].quantiles
    >>> result.alerts

* :class:`FastWindowEngine` —— C++17 原生内核, 生产/回放高性能路径;
* :class:`ReferenceWindowEngine` —— 纯标准库参考口径, 用于差分对齐与审计;
* :func:`run_pipeline` / :func:`run_columnar` —— 一站式入口;
* :mod:`sensor_window.data` —— 确定性百万级混合数据集;
* :mod:`sensor_window.alignment` —— 严格差分比对器。

零第三方运行时依赖; 构建扩展仅需 Python 头文件与 clang++/g++ (见 scripts/build.sh)。
"""

from .spec import (
    Alert,
    Event,
    GroupStats,
    RunResult,
    quantile_linear,
    validate_config,
)
from .reference import ReferenceWindowEngine
from .baseline import NaivePrototypeEngine
from .alignment import AlignmentReport, compare_results, assert_aligned

__version__ = "1.0.0"

try:
    from .fast import (
        FastWindowEngine,
        core_available,
        run_columnar,
        run_pipeline,
    )
    _FAST_IMPORT_ERROR = None
except Exception as _exc:  # 扩展未构建时, 纯 Python 参考仍可导入使用
    FastWindowEngine = None  # type: ignore[assignment]
    core_available = lambda: False  # type: ignore[assignment]
    run_columnar = None  # type: ignore[assignment]
    run_pipeline = None  # type: ignore[assignment]
    _FAST_IMPORT_ERROR = _exc

__all__ = [
    "__version__",
    "Event",
    "Alert",
    "GroupStats",
    "RunResult",
    "quantile_linear",
    "validate_config",
    "ReferenceWindowEngine",
    "NaivePrototypeEngine",
    "FastWindowEngine",
    "run_pipeline",
    "run_columnar",
    "core_available",
    "compare_results",
    "assert_aligned",
    "AlignmentReport",
]
