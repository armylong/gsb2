"""matching_engine —— 本地高频订单撮合回放引擎。

两个同构实现：
- ReferenceEngine：纯 Python 参考口径，规则权威来源；
- FastEngine：C++17 加速实现，输出与参考引擎逐条一致。
"""

from . import events
from .reference import ReferenceEngine
from .fast import FastEngine

__all__ = ["events", "ReferenceEngine", "FastEngine"]
