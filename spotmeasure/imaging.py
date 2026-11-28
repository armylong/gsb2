"""图像 IO 与显示辅助。"""

from __future__ import annotations

import numpy as np
from PySide6.QtGui import QImage


def load_grayscale(path: str) -> np.ndarray:
    """读取灰度图为二维数组。真 16 位返回 uint16，否则返回 uint8。"""
    img = QImage(path)
    if img.isNull():
        raise ValueError(f"无法读取图像: {path}")
    gray = img.convertToFormat(QImage.Format_Grayscale16)
    w, h = gray.width(), gray.height()
    arr16 = np.frombuffer(bytes(gray.constBits()), dtype="<u2").reshape(h, w).copy()
    # 8 位图被 Qt 转成 Grayscale16 时会把字节复制到高低字节（v -> v*257），
    # 表现为每个值高低字节相等；真 16 位图一般不满足该规律。
    hi, lo = arr16 >> 8, arr16 & 0x00FF
    if np.array_equal(hi, lo):
        return hi.astype(np.uint8)
    return arr16


def to_qimage(gray: np.ndarray, lo: float | None = None, hi: float | None = None) -> QImage:
    """二维灰度数组转 8 位 QImage，按 [lo, hi] 线性拉伸。"""
    g = np.asarray(gray, dtype=float)
    finite = g[np.isfinite(g)]
    if finite.size == 0:
        finite = np.zeros(1)
    if lo is None:
        lo = float(finite.min())
    if hi is None:
        hi = float(finite.max())
    if hi <= lo:
        hi = lo + 1.0
    u8 = (np.clip((g - lo) / (hi - lo), 0.0, 1.0) * 255.0 + 0.5).astype(np.uint8)
    h, w = u8.shape
    return QImage(u8.data, w, h, w, QImage.Format_Grayscale8).copy()


def residual_to_qimage(residual: np.ndarray, vmax: float | None = None) -> QImage:
    """残差用蓝-白-红发散配色，对称量程：正残差(数据更亮)→红，负→蓝。"""
    r = np.asarray(residual, dtype=float)
    if vmax is None:
        finite = r[np.isfinite(r)]
        vmax = float(np.abs(finite).max()) if finite.size else 1.0
    vmax = max(vmax, 1e-9)
    t = np.clip(r / vmax, -1.0, 1.0)
    a = (255.0 * (1.0 - np.abs(t))).astype(np.uint8)
    h, w = r.shape
    rgb = np.empty((h, w, 3), dtype=np.uint8)
    rgb[..., 0] = np.where(t > 0, 255, a)   # R
    rgb[..., 1] = a                          # G
    rgb[..., 2] = np.where(t < 0, 255, a)   # B
    return QImage(rgb.data, w, h, 3 * w, QImage.Format_RGB888).copy()
