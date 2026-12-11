"""输入记录与工位状态的数据定义。

一条作品在某个工位上被切成若干编号连续的"小段"(segment), 每段有一个
原始作品编号 ``seq_no``。批量上传时这些小段可能乱序到达、局部重叠(同一
``seq_no`` 被重复上报)、夹杂填充位置或真正的停机。本模块把这些输入统一
成紧凑的内部表示, 并定义批量引擎为每个在途工位保存的状态。
"""

from __future__ import annotations

import enum
from dataclasses import dataclass

import numpy as np


class Kind(enum.IntEnum):
    """小段的性质。"""

    NORMAL = 0  # 真实加工小段
    FILL = 1  # 填充位置: 没有真实加工, 跳过, 不产出概率
    STOP = 2  # 真正停机: 该段是停机边界, 历史链在此断开


class Flag(enum.IntFlag):
    """结果位标记。"""

    NONE = 0
    MISSING_HISTORY = 1 << 0  # 缺关键历史, 概率不可信
    FILL = 1 << 1  # 填充位置(无输出)
    STOP_BOUNDARY = 1 << 2  # 停机边界, 链从下一段重新开始
    CONFIRMED = 1 << 3  # 本段经过工序确认点(硬标签)
    DUPLICATE = 1 << 4  # 重复上报, 结果沿用首次上报


@dataclass
class SegmentRecord:
    """一条小段上报。

    features 与 emission 至少给出一个: 给特征时由模型计算发射概率,
    直接给 emission 时跳过特征层(用于外部已算好发射概率的高速路径)。
    批量预计算发射概率时会就地写回 ``emission`` 字段, 故为可变 dataclass。
    """

    station: object  # 工位标识(槽位号或工位号)
    seq_no: int  # 原始作品编号, 在同一工位生命周期内唯一递增
    generation: int = 0  # 槽位代次: 释放后重新占用时 +1, 隔离前后两个工位
    kind: int = Kind.NORMAL
    features: np.ndarray | None = None
    emission: np.ndarray | None = None
    confirm: int | None = None  # 工序确认点: 给定的硬标签(隐状态下标)


@dataclass(frozen=True)
class SegmentResult:
    """一个小段的最终判断。"""

    station: object
    seq_no: int
    probs: np.ndarray  # (K,) 各工序后验概率; 填充位置为空数组
    flags: int
    generation: int = 0  # 槽位代次, 区分同槽位的不同工位生命周期

    @property
    def missing_history(self) -> bool:
        return bool(self.flags & Flag.MISSING_HISTORY)

    @property
    def confirmed(self) -> bool:
        return bool(self.flags & Flag.CONFIRMED)


@dataclass
class StationState:
    """批量引擎中单个工位生命周期的紧凑状态。

    内存刻意保持 O(在途工位数 × K), 不保存整条历史链: 马尔可夫性意味着
    只需当前信念 ``belief`` 就足以向后推进。未最终化的乱序缺口放在
    ``pending`` 字典里, 补齐后尽快弹出并回收。
    """

    station: object
    generation: int  # 同一槽位被释放后重新占用时, 代次递增
    K: int
    belief: np.ndarray  # (K,) 已最终化到的最后一段的后验
    frontier: int = -1  # 已最终化(无缺口)的最大 seq_no
    # 链状态三态: None=从未开工(首段正常启动); False=历史丢失(停机后/中途
    # 接入, 下一段标 MISSING_HISTORY); True=链连续中。
    started: bool | None = None
    pending: dict | None = None  # seq_no -> 待处理小段载荷(dict)
    tentative: dict | None = None  # seq_no -> 缺口期临时 SegmentResult
    n_results: int = 0  # 已产出结果计数(诊断用)

    def __post_init__(self) -> None:
        if self.pending is None:
            self.pending = {}
        if self.tentative is None:
            self.tentative = {}


def one_hot(label: int, K: int) -> np.ndarray:
    """确认点用的独热信念。"""
    v = np.zeros(K, dtype=np.float64)
    v[int(label)] = 1.0
    return v
