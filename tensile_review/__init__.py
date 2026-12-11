"""机械拉力读数复核：区间删失数据的正态模型估计。

观测类型：
- exact    精确读数（点值）
- interval 四舍五入得到的读数区间 [lower, upper]
- left     只知低于下限（低于量程下限，左删失）
- right    只知高于上限（超量程，右删失）
- missing  无观测（与有界观测严格区分，不进入似然）
"""

from .observations import Observation
from .likelihood import log_cdf_diff, log_standard_pdf, observation_loglik, total_loglik
from .fit import FitResult, fit
from .report import Record, material_report
from .io import load_csv, write_csv

__all__ = [
    "Observation",
    "log_cdf_diff",
    "log_standard_pdf",
    "observation_loglik",
    "total_loglik",
    "FitResult",
    "fit",
    "Record",
    "material_report",
    "load_csv",
    "write_csv",
]
