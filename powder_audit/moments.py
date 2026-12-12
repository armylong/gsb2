"""粉末配料 / 班报记录的高精度统计不变量分析包。

核心设计
--------
所有仪表读数在本地记录里都是**整数刻度**（可能带极大的原点偏移，
例如临时配重 ``10_000_000_000_000_000``）。本包不在累加阶段使用
float64，而是用 Python 任意精度整数保存充分统计量::

    n, S1[c]   = Σ z_c
    S2[c]      = Σ z_c^2
    S11[c,d]   = Σ z_c z_d

由此得到的中心化交叉量同样是精确整数::

    C(c,d) = n·Σ z_c z_d − (Σ z_c)(Σ z_d)
           = n·Σ (z_c − mean_c)(z_d − mean_d)

偏相关可以完全用这些整数的行列式表达（见 :mod:`powder_audit.partial`），
从根上消除“大原点 + 短温区”下的灾难性抵消，也保证任意切分班报后
合并累加与全批一次读取逐位一致。

仅依赖 Python 3.10+ 标准库。
"""

from __future__ import annotations

from dataclasses import dataclass
from fractions import Fraction
from typing import Iterable, Mapping, Sequence

#: 分析通道的标准顺序。deviation 是落料偏差 = reading_b - reading_a（逐行整数差）。
CHANNELS: tuple[str, ...] = (
    "humidity",      # 湿度计整数刻度读数
    "temperature",   # 温度传感器整数刻度读数（共同影响因子）
    "reading_a",     # 一号秤：配料秤读数（总权重来源）
    "reading_b",     # 二号秤：落料秤读数
    "deviation",     # 落料偏差 = reading_b - reading_a
)

#: 报告里需要对外给出的四个原始通道（deviation 为派生通道）。
RAW_CHANNELS: tuple[str, ...] = (
    "humidity",
    "temperature",
    "reading_a",
    "reading_b",
)


class MomentAccumulator:
    """单组（一个配方 / 一份班报 / 一个班次）的整数充分统计量累加器。

    内存与样本数无关：只保存 ``O(k^2)`` 个整数，``k`` 为通道数。
    两个累加器可以直接 :meth:`merge`，这是“拆成多份班报再合并”的
    数学基础——合并结果与一次性读全量完全相同（整数加法结合律）。
    """

    __slots__ = ("channels", "index", "n", "s1", "sxx")

    def __init__(self, channels: Sequence[str] = CHANNELS) -> None:
        self.channels: tuple[str, ...] = tuple(channels)
        self.index: dict[str, int] = {c: i for i, c in enumerate(self.channels)}
        self.n: int = 0
        self.s1: list[int] = [0] * len(self.channels)
        # sxx[(i,j)] 当 i<=j：Σ z_i z_j；对角线即 Σ z_i^2。
        self.sxx: dict[tuple[int, int], int] = {
            (i, j): 0
            for i in range(len(self.channels))
            for j in range(i, len(self.channels))
        }

    # ------------------------------------------------------------------ add
    def add_values(self, values: Sequence[int]) -> None:
        """加入一行按 :attr:`channels` 顺序排列的整数值。"""
        if len(values) != len(self.channels):
            raise ValueError(
                f"通道数不匹配: 期望 {len(self.channels)}, 得到 {len(values)}"
            )
        self.n += 1
        ch = self.channels
        for i in range(len(ch)):
            zi = int(values[i])
            self.s1[i] += zi
            self.sxx[(i, i)] += zi * zi
            for j in range(i + 1, len(ch)):
                self.sxx[(i, j)] += zi * int(values[j])

    def add_mapping(self, row: Mapping[str, int]) -> None:
        """加入一行 ``{通道名: 整数}``。"""
        self.add_values([int(row[c]) for c in self.channels])

    def merge(self, other: "MomentAccumulator") -> "MomentAccumulator":
        """把另一个同通道累加器的充分统计量并入本累加器（原地）。"""
        if self.channels != other.channels:
            raise ValueError("只能合并通道定义完全相同的累加器")
        self.n += other.n
        for i in range(len(self.channels)):
            self.s1[i] += other.s1[i]
        for key, val in other.sxx.items():
            self.sxx[key] += val
        return self

    def merged(self, other: "MomentAccumulator") -> "MomentAccumulator":
        """返回合并后的新累加器，不修改自身。"""
        out = MomentAccumulator(self.channels)
        out.merge(self)
        out.merge(other)
        return out

    @classmethod
    def merge_many(cls, accs: Iterable["MomentAccumulator"]) -> "MomentAccumulator | None":
        """合并多个班报累加器；空序列返回 ``None``。"""
        result: MomentAccumulator | None = None
        for acc in accs:
            if result is None:
                result = MomentAccumulator(acc.channels)
            result.merge(acc)
        return result

    # ------------------------------------------------------------- moments
    def _pair_sum(self, u: str, v: str) -> int:
        i, j = self.index[u], self.index[v]
        if i > j:
            i, j = j, i
        return self.sxx[(i, j)]

    def sum1(self, c: str) -> int:
        return self.s1[self.index[c]]

    def sum_sq(self, c: str) -> int:
        i = self.index[c]
        return self.sxx[(i, i)]

    def centered_cross(self, u: str, v: str) -> int:
        """精确中心化交叉量 ``C(u,v)=n·Σuv−Σu·Σv``。

        等于 ``n·Σ(u-mean_u)(v-mean_v)``，全程整数、无抵消误差。
        """
        return self.n * self._pair_sum(u, v) - self.sum1(u) * self.sum1(v)

    def mean_exact(self, c: str) -> Fraction:
        """均值的精确有理数 ``Σz / n``。"""
        return Fraction(self.sum1(c), self.n)

    def variance_exact(self, c: str) -> Fraction:
        """总体方差的精确有理数 ``C(c,c) / n^2``。"""
        return Fraction(self.centered_cross(c, c), self.n * self.n)

    def snapshot(self) -> dict[str, object]:
        """供调试 / 逐位比对的整数快照。"""
        return {
            "channels": list(self.channels),
            "n": self.n,
            "s1": dict(zip(self.channels, self.s1)),
            "sxx": {
                f"{self.channels[i]}*{self.channels[j]}": v
                for (i, j), v in self.sxx.items()
            },
        }


@dataclass(frozen=True)
class ChannelScale:
    """整数刻度 → 工程单位的换算: ``eng = (raw - origin_ticks) * tick``。

    ``tick`` 用字符串保存十进制有理数（如 ``"0.001"``），避免浮点
    在元数据层面引入误差；需要精确运算时用 :meth:`tick_fraction`。
    """

    unit: str
    tick: str = "1"
    origin_ticks: int = 0

    def tick_fraction(self) -> Fraction:
        return Fraction(self.tick)

    def to_engineering_mean(self, mean_ticks: Fraction) -> Fraction:
        return (mean_ticks - Fraction(self.origin_ticks)) * self.tick_fraction()

    def to_engineering_std(self, std_ticks: Fraction) -> Fraction:
        # 原点平移不影响波动，只有刻度倍率起作用。
        return std_ticks * self.tick_fraction()
