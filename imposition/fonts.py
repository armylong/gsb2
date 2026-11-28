"""PIL 字体加载，优先使用系统中文字体，找不到则退回默认位图字体。"""

from __future__ import annotations

from functools import lru_cache
from PIL import ImageFont

_CJK_CANDIDATES = (
    "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/System/Library/Fonts/STHeiti Medium.ttc",
    "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
)


@lru_cache(maxsize=None)
def load_font(size: int):
    """按像素尺寸加载字体；全部候选失败时返回 PIL 默认字体。"""
    for path in _CJK_CANDIDATES:
        try:
            return ImageFont.truetype(path, size)
        except OSError:
            continue
    return ImageFont.load_default()
