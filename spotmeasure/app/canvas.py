"""画布组件：显示灰度图、框选 ROI、翻转视图。

场景坐标始终等于原图坐标；翻转/缩放只改视图变换，鼠标位置经
mapToScene 映射回原图，因此框和读数一律保持原图坐标。
"""

from __future__ import annotations

import numpy as np
from PySide6.QtCore import QRectF, Qt, Signal
from PySide6.QtGui import (
    QColor,
    QFont,
    QPainter,
    QPen,
    QPixmap,
    QTransform,
)
from PySide6.QtWidgets import QGraphicsRectItem, QGraphicsScene, QGraphicsView

from ..imaging import to_qimage
from ..labels import RECOMMENDATION_TEXT
from ..models import RegionRecord, Roi
from ..persistence import VERDICT_COLOR

VERDICT_PEN = {k: QPen(v) for k, v in VERDICT_COLOR.items()}
for pen in VERDICT_PEN.values():
    pen.setWidthF(0.0)  #  cosmetic 1px，缩放不改变视觉宽度
    pen.setCosmetic(True)


class ImageCanvas(QGraphicsView):
    roiDrawn = Signal(Roi)
    roiSelected = Signal(str)

    def __init__(self, parent=None):
        super().__init__(parent)
        self._scene = QGraphicsScene(self)
        self.setScene(self._scene)
        self.setRenderHints(QPainter.RenderHint.SmoothPixmapTransform)
        self.setMouseTracking(True)
        self.setTransformationAnchor(QGraphicsView.ViewportAnchor.AnchorUnderMouse)
        self._zoom = 1.0
        self._flip_x = False
        self._flip_y = False
        self._drag_start = None
        self._rubber = None
        self._items: dict[str, dict] = {}
        self._image_shape: tuple[int, int] = (0, 0)
        self._redraw_mode = False

    # --- 图像与变换 -------------------------------------------------------

    def set_image(self, image: np.ndarray):
        self._scene.clear()
        self._items.clear()
        self._image_shape = image.shape
        pix = QPixmap.fromImage(to_qimage(image))
        self._scene.addPixmap(pix)
        self._scene.setSceneRect(0, 0, image.shape[1], image.shape[0])
        self.fitInView(self._scene.sceneRect(), Qt.AspectRatioMode.KeepAspectRatio)
        self._zoom = self.transform().m11()
        self._apply_transform()

    def set_flip(self, flip_x: bool, flip_y: bool):
        self._flip_x, self._flip_y = flip_x, flip_y
        self._apply_transform()

    def set_redraw_mode(self, on: bool):
        """开启后下一次框选更新当前选中区而不是新建。"""
        self._redraw_mode = on
        self.viewport().setCursor(
            Qt.CursorShape.CrossCursor if on else Qt.CursorShape.ArrowCursor
        )

    def _apply_transform(self):
        sx = -self._zoom if self._flip_x else self._zoom
        sy = -self._zoom if self._flip_y else self._zoom
        self.setTransform(QTransform().scale(sx, sy))
        for group in self._items.values():
            self._style_text(group["text"])

    def _style_text(self, text):
        """让场景文字在任意缩放/翻转下都正向且字号恒定。"""
        text.setTransform(
            QTransform().scale(
                (-1.0 if self._flip_x else 1.0) / max(self._zoom, 1e-6),
                (-1.0 if self._flip_y else 1.0) / max(self._zoom, 1e-6),
            )
        )

    def wheelEvent(self, event):
        factor = 1.2 if event.angleDelta().y() > 0 else 1 / 1.2
        self._zoom = float(np.clip(self._zoom * factor, 0.2, 60.0))
        self._apply_transform()

    # --- 框选 -------------------------------------------------------------

    def mousePressEvent(self, event):
        if event.button() == Qt.MouseButton.LeftButton:
            scene_pos = self.mapToScene(event.position().toPoint())
            if self._scene.sceneRect().contains(scene_pos):
                self._drag_start = scene_pos
                self._rubber = QGraphicsRectItem(QRectF(scene_pos, scene_pos))
                pen = QPen(QColor(255, 255, 255))
                pen.setCosmetic(True)
                pen.setStyle(Qt.PenStyle.DashLine)
                self._rubber.setPen(pen)
                self._scene.addItem(self._rubber)
                return
        super().mousePressEvent(event)

    def mouseMoveEvent(self, event):
        if self._drag_start is not None and self._rubber is not None:
            pos = self.mapToScene(event.position().toPoint())
            self._rubber.setRect(QRectF(self._drag_start, pos).normalized())
            return
        super().mouseMoveEvent(event)

    def mouseReleaseEvent(self, event):
        if event.button() == Qt.MouseButton.LeftButton and self._drag_start is not None:
            rect = self._rubber.rect()
            self._scene.removeItem(self._rubber)
            self._rubber = None
            self._drag_start = None
            if rect.width() >= 1 and rect.height() >= 1:
                h, w = self._image_shape
                roi = Roi(
                    x0=int(np.floor(rect.left())),
                    y0=int(np.floor(rect.top())),
                    x1=int(np.ceil(rect.right())),
                    y1=int(np.ceil(rect.bottom())),
                ).clipped(h, w)
                if roi.is_valid():
                    self.roiDrawn.emit(roi)
            return
        # 单击选中已有 ROI
        pos = self.mapToScene(event.position().toPoint())
        for rid, group in self._items.items():
            if group["rect"].sceneBoundingRect().contains(pos):
                self.roiSelected.emit(rid)
                return
        super().mouseReleaseEvent(event)

    # --- ROI 标注 ---------------------------------------------------------

    def update_region(self, rec: RegionRecord, selected: bool = False):
        self.remove_region(rec.region_id)
        verdict = rec.result.recommendation if rec.result else "failed"
        color = VERDICT_COLOR.get(verdict, QColor(200, 200, 200)).lighter(140) if rec.stale \
            else VERDICT_COLOR.get(verdict, QColor(200, 200, 200))
        pen = QPen(color)
        pen.setCosmetic(True)
        pen.setWidthF(2.0 if selected else 1.0)
        rect_item = self._scene.addRect(
            rec.roi.x0, rec.roi.y0, rec.roi.width, rec.roi.height, pen
        )
        rect_item.setZValue(5)

        label = rec.name
        if rec.stale:
            label += "（待重算）"
        elif rec.result:
            label += f" · {RECOMMENDATION_TEXT.get(verdict, verdict)}"
        font = QFont()
        font.setPixelSize(11)
        text = self._scene.addText(label, font)
        text.setDefaultTextColor(color)
        # 场景坐标即原图坐标；文字放在框上方，越界则放框内顶部
        tx, ty = rec.roi.x0, rec.roi.y0 - 11
        if ty < 1:
            ty = rec.roi.y0 + 1
        text.setPos(tx, ty)
        text.setZValue(6)
        self._style_text(text)

        markers = []
        if rec.result is not None:
            markers = self._draw_markers(rec, color)
        self._items[rec.region_id] = {"rect": rect_item, "text": text, "markers": markers}

    def _draw_markers(self, rec: RegionRecord, color: QColor) -> list:
        out = []
        res = rec.result
        fit = None
        if res is not None:
            fit = res.two if res.recommendation == "two_spot" and res.two and res.two.success else res.one
        if fit is None or not fit.success:
            return out
        marker_pen = QPen(color)
        marker_pen.setCosmetic(True)
        marker_pen.setWidthF(1.0)
        for sp in fit.spots:
            l1 = self._scene.addLine(sp.cx - 2.0, sp.cy, sp.cx + 2.0, sp.cy, marker_pen)
            l2 = self._scene.addLine(sp.cx, sp.cy - 2.0, sp.cx, sp.cy + 2.0, marker_pen)
            circle = self._scene.addEllipse(
                sp.cx - sp.sigma, sp.cy - sp.sigma, 2 * sp.sigma, 2 * sp.sigma, marker_pen
            )
            for item in (l1, l2, circle):
                item.setZValue(5)
            out.extend([l1, l2, circle])
        return out

    def remove_region(self, region_id: str):
        group = self._items.pop(region_id, None)
        if group is None:
            return
        for item in [group["rect"], group["text"], *group["markers"]]:
            self._scene.removeItem(item)

    def clear_regions(self):
        for rid in list(self._items):
            self.remove_region(rid)
