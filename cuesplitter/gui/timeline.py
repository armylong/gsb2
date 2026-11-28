"""一根统一时间尺控件。

横向坐标同时承载三种刻度信息 (需求 2):
  * 上方: CUE 表时间 (MM:SS:FF) 与轨号标记;
  * 中部: 原子段着色 (lead / pregap / body) 与所属输出文件;
  * 下方: 采样帧位置 + 全卷秒刻度。
播放头是一根独立红线, 拖动它改变的是 *源 WAV 帧位置*, 与拆法无关,
所以从 body 拖进 pregap 时归属标注跟着段走、声音位置不跳。
"""

from __future__ import annotations

from PySide6.QtCore import Qt, Signal, QRectF, QPointF
from PySide6.QtGui import QColor, QFont, QPainter, QPen, QBrush, QPolygonF
from PySide6.QtWidgets import QWidget

from ..model import (
    REGION_LEAD,
    REGION_PREGAP,
    SplitPlan,
    format_frame_clock,
)

COLOR_LEAD = QColor(120, 120, 130, 70)
COLOR_PREGAP = QColor(240, 170, 60, 90)
COLOR_BODY = QColor(70, 150, 220, 55)
COLOR_DROP = QColor(90, 90, 90, 35)
BORDER_PREGAP = QColor(210, 130, 30)
BORDER_START = QColor(30, 110, 200)
COLOR_PLAYHEAD = QColor(210, 40, 40)


class TimelineRuler(QWidget):
    positionChanged = Signal(int)       # 用户点击/拖动请求跳转
    selectionChanged = Signal(object)   # 当前帧归属信息 (Position)

    PAD = 18
    ROW_H = 64

    def __init__(self, parent=None):
        super().__init__(parent)
        self.setMinimumHeight(self.ROW_H + 46)
        self.setMouseTracking(True)
        self._plan: SplitPlan | None = None
        self._total = 1
        self._rate = 44100
        self._playhead = 0
        self._dragging = False
        self._cue_points: list[tuple[int, str, QColor]] = []
        self.setCursor(Qt.CursorShape.PointingHandCursor)

    def set_model(
        self,
        plan: SplitPlan,
        cue_points: list[tuple[int, str, QColor]],
        rate: int,
    ) -> None:
        self._plan = plan
        self._total = max(1, plan.total_frames)
        self._cue_points = cue_points
        self._rate = rate
        self.update()

    def set_playhead(self, frame: int) -> None:
        self._playhead = max(0, min(frame, self._total))
        self.update()

    def playhead(self) -> int:
        return self._playhead

    # ---- 坐标换算 -----------------------------------------------------
    def _track_rect(self) -> QRectF:
        return QRectF(self.PAD, 22, self.width() - 2 * self.PAD, self.ROW_H)

    def frame_to_x(self, frame: int) -> float:
        r = self._track_rect()
        return r.left() + frame / self._total * r.width()

    def x_to_frame(self, x: float) -> int:
        r = self._track_rect()
        if r.width() <= 0:
            return 0
        frac = (x - r.left()) / r.width()
        return int(round(max(0.0, min(1.0, frac)) * self._total))

    # ---- 绘制 ---------------------------------------------------------
    def paintEvent(self, event):  # noqa: N802
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        r = self._track_rect()

        # 背景
        p.fillRect(r, QColor(30, 32, 38))
        p.setPen(QPen(QColor(90, 95, 105), 1))
        p.drawRect(r)

        if self._plan is not None:
            self._paint_regions(p, r)
            self._paint_grid(p, r)
            self._paint_cue_points(p, r)

        # 播放头 (最后画, 压在最上层)
        x = self.frame_to_x(self._playhead)
        p.setPen(QPen(COLOR_PLAYHEAD, 2))
        p.drawLine(int(x), int(r.top()) - 6, int(x), int(r.bottom()) + 14)
        p.setBrush(COLOR_PLAYHEAD)
        p.setPen(Qt.PenStyle.NoPen)
        p.drawPolygon(self._triangle(x, r.top() - 10))
        p.end()

    def _triangle(self, cx: float, top: float) -> QPolygonF:
        return QPolygonF(
            [QPointF(cx - 5, top), QPointF(cx + 5, top), QPointF(cx, top + 7)]
        )

    def _paint_regions(self, p: QPainter, r: QRectF) -> None:
        for reg in self._plan.regions:
            x0 = self.frame_to_x(reg.start)
            x1 = self.frame_to_x(reg.end)
            if reg.target_index is None:
                brush = QBrush(COLOR_DROP)
            elif reg.kind == REGION_LEAD:
                brush = QBrush(COLOR_LEAD)
            elif reg.kind == REGION_PREGAP:
                brush = QBrush(COLOR_PREGAP)
            else:
                brush = QBrush(COLOR_BODY)
            p.fillRect(QRectF(x0, r.top(), max(1.0, x1 - x0), r.height()), brush)
            if reg.kind == REGION_PREGAP:
                p.setPen(QPen(BORDER_PREGAP, 1, Qt.PenStyle.DashLine))
                p.drawLine(int(x0), int(r.top()), int(x0), int(r.bottom()))

    def _paint_grid(self, p: QPainter, r: QRectF) -> None:
        # 选约 8~12 条网格线, 取整秒
        target = 10
        span_s = self._total / self._rate
        step_s = max(1, round(span_s / target))
        font = QFont()
        font.setPointSize(8)
        p.setFont(font)
        p.setPen(QPen(QColor(110, 115, 125), 1))
        frame_step = step_s * self._rate
        f = 0
        while f <= self._total:
            x = self.frame_to_x(f)
            p.drawLine(int(x), int(r.bottom()), int(x), int(r.bottom()) + 5)
            p.drawText(
                QRectF(x - 45, r.bottom() + 6, 90, 14),
                Qt.AlignmentFlag.AlignCenter,
                format_frame_clock(f, self._rate)[:8],
            )
            f += frame_step

    def _paint_cue_points(self, p: QPainter, r: QRectF) -> None:
        font = QFont()
        font.setPointSize(8)
        p.setFont(font)
        for frame, label, color in self._cue_points:
            x = self.frame_to_x(frame)
            p.setPen(QPen(color, 2))
            p.drawLine(int(x), int(r.top()) - 4, int(x), int(r.bottom()))
            p.save()
            p.translate(x + 2, r.top() + 2)
            p.setPen(QPen(QColor(235, 235, 240)))
            p.drawText(0, 9, label)
            p.restore()

    # ---- 鼠标交互 -----------------------------------------------------
    def mousePressEvent(self, event):  # noqa: N802
        if event.button() == Qt.MouseButton.LeftButton:
            self._dragging = True
            self._emit_seek(event.position().x())

    def mouseMoveEvent(self, event):  # noqa: N802
        if self._dragging:
            self._emit_seek(event.position().x())

    def mouseReleaseEvent(self, event):  # noqa: N802
        self._dragging = False

    def _emit_seek(self, x: float) -> None:
        frame = self.x_to_frame(x)
        self._playhead = frame
        self.positionChanged.emit(frame)
        self.update()
