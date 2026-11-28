"""毫米 / 像素单位换算。

拼版规格内部一律以毫米存储（物理尺寸），渲染和导出时按 DPI 换算成像素。
预览缩放只作用于 QGraphicsView，不参与这里的换算，因此预览比例不会
改变打样页的实际像素尺寸。
"""

from __future__ import annotations

MM_PER_INCH = 25.4


def mm_to_px(mm: float, dpi: int) -> int:
    """毫米转像素，四舍五入到整数像素。"""
    return round(float(mm) * dpi / MM_PER_INCH)


def px_to_mm(px: float, dpi: int) -> float:
    """像素转毫米。"""
    return float(px) * MM_PER_INCH / dpi


def mm_to_px_float(mm: float, dpi: int) -> float:
    """毫米转像素（保留小数，用于测量错位量时减少取整误差）。"""
    return float(mm) * dpi / MM_PER_INCH
