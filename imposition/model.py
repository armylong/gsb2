"""拼版数据模型：页面规格、放置矩形、卡片记录与问题标记。"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Optional


class FlipMode(str, Enum):
    """翻纸方式。

    LONG_EDGE  —— 沿纸的长边翻（横向翻页，类似左/右装订的书）。
    SHORT_EDGE —— 沿纸的短边翻（纵向翻页，类似挂历从上往下翻）。
    """

    LONG_EDGE = "long_edge"
    SHORT_EDGE = "short_edge"

    @property
    def label(self) -> str:
        return "沿长边翻" if self is FlipMode.LONG_EDGE else "沿短边翻"


class Issue(str, Enum):
    MISSING_FRONT = "缺正面"
    MISSING_BACK = "缺背面"
    SIZE_MISMATCH = "尺寸不合"
    BLEED_INSUFFICIENT = "出血不够"
    BLEED_OVERLAP = "出血重叠"


@dataclass(frozen=True)
class PageSpec:
    """一页打样纸的物理规格，单位均为毫米。"""

    page_w: float
    page_h: float
    margin: float          # 四周留边
    gap: float             # 裁切间距（相邻成品框之间的留白中缝）
    trim_w: float          # 单张卡片成品宽
    trim_h: float          # 单张卡片成品高
    bleed: float           # 要求的出血宽度
    columns: int
    rows: int
    dpi: int = 300

    @property
    def artwork_w(self) -> float:
        return self.trim_w + 2 * self.bleed

    @property
    def artwork_h(self) -> float:
        return self.trim_h + 2 * self.bleed

    @property
    def slot_pitch_x(self) -> float:
        """相邻槽位原点（含出血的图框左上角）的横向步距。"""
        return self.artwork_w + self.gap

    @property
    def slot_pitch_y(self) -> float:
        return self.artwork_h + self.gap

    def flip_axis_is_vertical(self) -> bool:
        """翻转轴是否为竖轴。

        沿长边翻时，长边方向就是转轴方向：横版纸长边水平 -> 竖轴；
        竖版纸长边竖直 -> 横轴。沿短边翻则相反。
        """
        long_edge_horizontal = self.page_w >= self.page_h
        if long_edge_horizontal:
            return True  # 长边水平 -> 沿长边翻 = 绕竖轴
        return False     # 长边竖直 -> 沿长边翻 = 绕横轴


@dataclass(frozen=True)
class Placement:
    """一个槽位在某一面页上的几何位置，单位毫米，页面坐标（左上原点）。"""

    slot: int
    artwork_box: tuple[float, float, float, float]   # x0, y0, x1, y1 含出血
    trim_box: tuple[float, float, float, float]      # 实际裁切框
    rotated_back: bool
    """该背面放置是否相对正面图做了 180° 旋转（短边翻时为 True）。"""

    @property
    def artwork_origin(self) -> tuple[float, float]:
        return self.artwork_box[0], self.artwork_box[1]

    @property
    def trim_center(self) -> tuple[float, float]:
        x0, y0, x1, y1 = self.trim_box
        return (x0 + x1) / 2, (y0 + y1) / 2


@dataclass
class CardRecord:
    """一张编号小卡的载入状态。槽位编号即卡号，缺卡也保留编号。"""

    card_id: int
    front_path: Optional[str] = None
    back_path: Optional[str] = None
    front_size: Optional[tuple[int, int]] = None   # 像素 (w, h)
    back_size: Optional[tuple[int, int]] = None
    issues: list[Issue] = field(default_factory=list)

    @property
    def missing_front(self) -> bool:
        return self.front_path is None

    @property
    def missing_back(self) -> bool:
        return self.back_path is None
