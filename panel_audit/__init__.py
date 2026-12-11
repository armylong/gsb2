"""饰面板压痕多检台复核工具。

基于捕获-再捕获 (capture-recapture) M_t 模型估计每组压痕总数与未发现数量。
纯标准库实现, 支持流式读取以控制内存峰值。
"""

__all__ = ["model", "ingest", "report", "generate"]
