"""可点击的打样页视图：把鼠标位置换算成毫米坐标并发出信号。"""

from __future__ import annotations

from PySide6.QtCore import Signal
from PySide6.QtGui import QMouseEvent
from PySide6.QtWidgets import QGraphicsView


class ProofView(QGraphicsView):
    """显示一面打样页；点击时以页面毫米坐标发出 point_clicked。"""

    point_clicked = Signal(str, float, float)

    def __init__(self, side: str, parent=None):
        super().__init__(parent)
        self.side = side
        self.setTransformationAnchor(QGraphicsView.AnchorViewCenter)
        self.setResizeAnchor(QGraphicsView.AnchorViewCenter)
        self.setDragMode(QGraphicsView.ScrollHandDrag)
        self.setRenderHints(self.renderHints())

    def mousePressEvent(self, event: QMouseEvent) -> None:
        if event.button() == 1:  # 左键
            scene_pt = self.mapToScene(event.position().toPoint())
            self.point_clicked.emit(self.side, scene_pt.x(), scene_pt.y())
        super().mousePressEvent(event)

    def wheelEvent(self, event) -> None:
        if event.modifiers().value & 0x04000000:  # Ctrl/Cmd 滚轮缩放
            factor = 1.15 if event.angleDelta().y() > 0 else 1 / 1.15
            self.scale(factor, factor)
            event.accept()
            return
        super().wheelEvent(event)
