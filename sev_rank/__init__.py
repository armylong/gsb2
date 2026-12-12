"""sev_rank —— 工艺照片严重程度成对排序的本机训练与核对程序。

核心保证
--------
1. 数据以稳定 ID（照片 ID / 组 ID / 比较 ID）为键，所有规范顺序都由 ID
   排序得到，与原始文件行序无关。
2. 一轮训练的标量损失与梯度按“规范组序”做唯一一次串行归约；单进程与
   2~4 进程只是把“逐组贡献”的计算放到不同进程，归约顺序完全相同，因此
   每次有效更新的损失 / 更新量 / 参数 / 最终推断在不同进程数下一致。
3. 每轮提交一条哈希链记录并原子落盘 checkpoint；进程中途退出后按轮游标
   恢复，已完成的有效更新不重复。

入口：``python -m sev_rank --help``
"""

import os as _os

# 必须在 import numpy（及其 BLAS 后端）之前设置：每个工作进程只用一个
# BLAS 线程，避免“进程数 × BLAS 线程数”超订；训练的主要开销是逐组的
# 索引 gathers 与逐对元素运算，本来就是单线程友好的。
for _var in (
    "OMP_NUM_THREADS",
    "OPENBLAS_NUM_THREADS",
    "MKL_NUM_THREADS",
    "NUMEXPR_NUM_THREADS",
    "VECLIB_MAXIMUM_THREADS",
):
    _os.environ.setdefault(_var, "1")

__version__ = "1.0.0"

MODEL_KIND = "linear_rank_v1"
ENGINE_KIND = "canonical_group_reduction_v1"
RECORD_VERSION = 1
