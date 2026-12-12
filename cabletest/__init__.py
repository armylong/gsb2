"""电缆绝缘击穿试验两厂商记录合并比对工具。

核心口径（语义约定）见 README.md 与各模块 docstring：
- 记录字段：厂商 / 试片批次 / 试验等级(湿度档) / 试片编号 / 施加值 / 是否到上限才停 / 可靠性权重。
- 同一试片重复测量：任一记录为击穿(未到上限停机)则取击穿值中最小者；
  全部到上限停机则取停机值中最大者；权重取各记录最大值。
- 到上限才停 = 右删失(censored=True)，不是击穿读数。
"""

from .records import Record, UNIT_FACTORS, CANONICAL_UNIT
from .collector import Collector
from .compare import compare, Report

__all__ = [
    "Record",
    "UNIT_FACTORS",
    "CANONICAL_UNIT",
    "Collector",
    "compare",
    "Report",
]

__version__ = "0.1.0"
