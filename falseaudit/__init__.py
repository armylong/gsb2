"""falseaudit —— 探头误报复核抽样的生产时间口径校正工具。

把带已知抽查几率的人工复核样本, 用 Horvitz–Thompson 覆盖加权还原到实际生产
时间上的误报率与误报时长, 处理跨轮/双人复核重叠、意见分歧争议量、未抽到
工况识别与不确定区间。全部核心功能仅依赖 Python 标准库。
"""

__version__ = "1.0.0"

from .engine import analyze_tables, analyze_files, AnalyzeError

__all__ = ["analyze_tables", "analyze_files", "AnalyzeError", "__version__"]
