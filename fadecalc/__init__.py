"""fadecalc — 材料房样片失色概率估计工具。

模型
----
约定曝晒周期划分为 m 个独立同分布的时段，每时段曝晒强度 X 取自该配方登记的
强度分布（加权支撑点）。周期累计剂量 D = slot_seconds * sum(X_t)。
某块样板的失色边界为 T（剂量单位），该样板在周期内失色当且仅当 D > T。
配方的失色概率 P = E[ 1{D > T} ]，其中 T 按该配方全部样板的经验分布取值。

估计方法
--------
* 每条条失色边界用指数倾斜（exponential tilting）构造重要抽样提议，
  所有边界的倾斜提议组成等权混合提议，一次采样复用于全部边界；
  混合中恒含以该边界自身为目标的组件，因此任何可达边界的估计恒为正，
  即使真实概率低于 1e-6。
* 结构性零（最大可能剂量仍低于全部边界）报告精确 0，不用小数垫替；
  结构性一（最小可能剂量高于全部边界）报告精确 1。
* 强度分布退化为单点时剂量为确定值，失色比例给精确 Clopper-Pearson 区间。
* 不确定范围 = 样板重抽样（bootstrap）区间向两侧各扩展 1.96 倍蒙特卡洛标准差。
* 估计完全由输入内容的规范化哈希决定：与录入顺序、分批方式、强度/剂量
  单位选择无关（换算到 SI 基准后按 12 位有效数字规范化）。
"""

from .model import Formula, Period, parse_config, merge_configs
from .core import estimate_formula, FormulaResult
from .report import format_report, results_to_json

__all__ = [
    "Formula",
    "Period",
    "parse_config",
    "merge_configs",
    "estimate_formula",
    "FormulaResult",
    "format_report",
    "results_to_json",
]

__version__ = "0.1.0"
