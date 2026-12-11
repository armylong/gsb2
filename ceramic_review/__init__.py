"""陶瓷色差多检台复核程序（ceramic_review）。

模块划分
--------
- ``labels``   : 合格/退回、正常/色差等词表归一化，标签重命名不变量的基础
- ``mathutil`` : Beta 分位数、Wilson / Clopper-Pearson 区间、随机数等纯函数
- ``io``       : CSV / JSONL 宽表（每片一行、每台一列）与长表（每片每台一行）流式读取
- ``accum``    : 流式充分统计量引擎（颜色 × 检台对 × 2×2 计数），支持分批录入与状态落盘
- ``sampling`` : 分层抽查方案与逆概率权重
- ``analysis`` : 同意程度分解、漏报率加权估计、三类一致状态、颜色集中度、自助区间
- ``calibrate``: 已知真值的高/低色差比例场景拟合与 2 个百分点校验
- ``synthetic``: 可复现的演示数据 / 校准场景生成器
- ``report``   : Markdown / JSON / CSV 报告渲染
- ``cli``      : 命令行入口

只依赖 Python 标准库，Python >= 3.10。
"""

__version__ = "1.0.0"

from .labels import LabelVocab, DEFAULT_DECISION_ALIASES, DEFAULT_TRUTH_ALIASES
from .accum import Accumulator, AuditPiece
from .sampling import SamplingDesign, StratumPlan
from .analysis import run_analysis, AnalysisResult
from .calibrate import CalibrationModel, fit_calibration, validate_model

__all__ = [
    "__version__",
    "LabelVocab",
    "DEFAULT_DECISION_ALIASES",
    "DEFAULT_TRUTH_ALIASES",
    "Accumulator",
    "AuditPiece",
    "SamplingDesign",
    "StratumPlan",
    "run_analysis",
    "AnalysisResult",
    "CalibrationModel",
    "fit_calibration",
    "validate_model",
]
