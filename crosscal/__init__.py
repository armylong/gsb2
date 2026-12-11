"""crosscal —— 交叉测温记录的加权最小二乘校准。

公共接口：
    solve_arrays : 内存数组入口（测试 / 合成数据）
    solve_csv    : 流式 CSV 入口（百万级读数，内存受限）
    CrossCalResult : 结果对象，位置差 / 表偏移 / 漂移不确定度 / 可估性
    make_readings, random_crossover : 合成已知真值数据
    nightly_zeroing : 旧报告的"每晚归零"对照方法
"""

from .engine import CrossCalResult, solve_arrays, Contrast
from .io_csv import solve_csv
from .synthetic import make_readings, random_crossover
from .legacy import nightly_zeroing

__all__ = [
    "CrossCalResult",
    "Contrast",
    "solve_arrays",
    "solve_csv",
    "make_readings",
    "random_crossover",
    "nightly_zeroing",
]
