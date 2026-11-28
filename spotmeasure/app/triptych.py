"""三联图：ROI 内原区域、模型区域与残差，使用同一像素尺度。"""

from __future__ import annotations

import numpy as np
from PySide6.QtCore import Qt
from PySide6.QtGui import QPixmap
from PySide6.QtWidgets import QLabel, QVBoxLayout, QWidget

from ..imaging import residual_to_qimage, to_qimage
from ..models import FitResult, RegionResult, Roi

CELL = 9  # 每个原始像素在三联图中的边长


def _pixel_label(shape: tuple[int, int]) -> QLabel:
    label = QLabel()
    label.setAlignment(Qt.AlignmentFlag.AlignCenter)
    label.setMinimumSize(shape[1] * CELL, shape[0] * CELL)
    label.setStyleSheet("background:#111; border:1px solid #444;")
    return label


class Triptych(QWidget):
    def __init__(self, parent=None):
        super().__init__(parent)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(4, 4, 4, 4)
        self._labels = {}
        self._title = QLabel("请选择或框选一个分析区")
        self._title.setStyleSheet("font-weight:bold;")
        layout.addWidget(self._title)
        row = QWidget()
        from PySide6.QtWidgets import QHBoxLayout

        self._row_layout = QHBoxLayout(row)
        self._row_layout.setContentsMargins(0, 0, 0, 0)
        for key, title in (("data", "原区域"), ("model", "模型区域"), ("residual", "残差")):
            box = QVBoxLayout()
            cap = QLabel(title)
            cap.setAlignment(Qt.AlignmentFlag.AlignCenter)
            img_label = _pixel_label((12, 12))
            box.addWidget(cap)
            box.addWidget(img_label)
            self._labels[key] = img_label
            self._row_layout.addLayout(box)
        layout.addWidget(row)
        self._scale_note = QLabel("")
        self._scale_note.setStyleSheet("color:#888;")
        layout.addWidget(self._scale_note)

    def clear(self, message: str = "请选择或框选一个分析区"):
        self._title.setText(message)
        self._scale_note.setText("")
        for label in self._labels.values():
            label.clear()

    def show_region(self, image: np.ndarray, result: RegionResult):
        roi: Roi = result.roi
        sub = image[roi.y0 : roi.y1, roi.x0 : roi.x1].astype(float)
        pick = result.two if result.recommendation == "two_spot" and result.two and result.two.success else result.one
        if pick is None or not pick.success or pick.model_image is None:
            self.clear("该区域拟合失败，无可显示模型")
            return

        lo = float(np.nanmin(sub))
        hi = float(np.nanmax(sub))
        data_img = to_qimage(sub, lo, hi)
        model_img = to_qimage(pick.model_image, lo, hi)
        vmax = float(np.nanmax(np.abs(pick.residual)))
        resid_img = residual_to_qimage(pick.residual, vmax)

        for key, qimg in (
            ("data", data_img),
            ("model", model_img),
            ("residual", resid_img),
        ):
            pix = QPixmap.fromImage(qimg).scaled(
                roi.width * CELL,
                roi.height * CELL,
                Qt.AspectRatioMode.IgnoreAspectRatio,
                Qt.TransformationMode.FastTransformation,
            )
            self._labels[key].setPixmap(pix)
            self._labels[key].setMinimumSize(roi.width * CELL, roi.height * CELL)

        fit: FitResult = pick
        used = fit.used_mask
        ignored = int((~used).sum()) if used is not None else 0
        self._title.setText(
            f"ROI=({roi.x0},{roi.y0})-({roi.x1},{roi.y1})，"
            f"当前显示：{'两颗' if fit.n_spots == 2 else '一颗'}模型，"
            f"RMSE={fit.rmse:.3f}，R²={fit.r_squared:.4f}"
        )
        note = (
            f"残差对称量程 ±{vmax:.3f}（红=数据更亮，蓝=模型更亮）；"
            f"使用像素 {fit.n_used}/{fit.n_pixels}"
        )
        if ignored:
            note += f"，忽略 {ignored} 个饱和/无效像素"
        self._scale_note.setText(note)
