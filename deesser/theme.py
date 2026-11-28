"""深色主题色板. 颜色全程引用角色名, 不散落十六进制值."""

from __future__ import annotations

from PySide6.QtGui import QColor

SURFACE = "#1a1a19"       # 图表底色
PAGE = "#0d0d0d"          # 页面底色
PANEL = "#141413"         # 面板底色
INK = "#f0efec"
INK_2 = "#c3c2b7"
MUTED = "#898781"
GRID = "#2c2c2a"
AXIS = "#383835"
BORDER = "#2c2c2a"

# 分类色: 固定顺序, 不循环
SERIES = {
    "blue": "#3987e5",
    "orange": "#d95926",
    "aqua": "#199e70",
    "yellow": "#c98500",
    "magenta": "#d55181",
    "violet": "#9085e9",
    "red": "#e66767",
}

# 角色映射 (已用色板校验器在 #1a1a19 深色底上验证)
WAVE = "#6f6e67"            # 波形主体 (非数据系列, 用中性色)
WAVE_SELECTED = "#b5b3a9"
WAVE_PROTECTED = SERIES["yellow"]   # 保护区里的波形
HF = SERIES["blue"]         # 目标高频活动
TILT = SERIES["aqua"]       # 高频/低频谱密度差 (全频事件在此塌到 0)
FULL = SERIES["violet"]     # 全频活动 (仅出现在读数, 不作为第二坐标轴)
GR = SERIES["orange"]       # 压低量
REMOVED = SERIES["magenta"] # 被压掉的部分
REJECTED = MUTED            # 被判为宽频而放行的帧
TRIGGER = SERIES["orange"]   # 触发起点
PLAYHEAD = "#f0efec"
SELECTION = "#2a527e"       # 选中区间的底色 (蓝的低饱和步)

# 状态色 (固定, 不与分类色混用)
GOOD = "#0ca30c"
WARNING = "#fab219"
SERIOUS = "#ec835a"
CRITICAL = "#d03b3b"


def q(hex_color: str, alpha: int = 255) -> QColor:
    c = QColor(hex_color)
    c.setAlpha(alpha)
    return c
