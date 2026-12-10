"""calcheck —— 校准记录核对工具。

只依赖 Python 标准库；核心统计全部是流式、可合并（mergeable）的
加权充分统计量，任意分片 / 任意合并顺序得到的结论在浮点舍入范围内一致。

公开入口：
    from calcheck import CheckState, analyze_file, finalize_report
"""

from .accum import (
    CompensatedSum,
    PairMoments,
    UniMoments,
    FingerprintSet64,
    safe_correlation,
)
from .analyze import CheckState, analyze_file, analyze_iterable, finalize_report
from .ingest import ParsedRow, iter_records, detect_columns, DEFAULT_ALIASES

__version__ = "1.0.0"

__all__ = [
    "__version__",
    "CompensatedSum",
    "PairMoments",
    "UniMoments",
    "FingerprintSet64",
    "safe_correlation",
    "CheckState",
    "analyze_file",
    "analyze_iterable",
    "finalize_report",
    "ParsedRow",
    "iter_records",
    "detect_columns",
    "DEFAULT_ALIASES",
]
