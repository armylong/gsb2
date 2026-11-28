"""四条音轨叠合的波形视图。

- 上半区画原音包络与三条恢复波形 (按列 min/max 降采样);
- 共享一条播放头, 点击/拖动任意位置即 seek 到对应采样;
- 右半区当前采样附近画量化阶梯, 直观显示相邻码间隔。
"""

from __future__ import annotations

import numpy as np
from PySide6.QtCore import Qt, Signal
from PySide6.QtGui import QColor, QPainter, QPen
from PySide6.QtWidgets import QWidget

TRACK_COLORS = {
    "original": QColor(220, 220, 220),
    "alaw": QColor(96, 165, 250),
    "ulaw": QColor(255, 159, 64),
    "pcm8": QColor(120, 220, 140),
}

TRACK_PRETTY = {
    "original": "原音",
    "alaw": "A律",
    "ulaw": "μ律",
    "pcm8": "等间距",
}


class WaveformView(QWidget):
    seekRequested = Signal(int)

    def __init__(self, parent=None):
        super().__init__(parent)
        self._tracks: dict[str, np.ndarray] = {}
        self._order = ("original", "alaw", "ulaw", "pcm8")
        self._position = 0
        self._selected = 0
        self._highlight = "alaw"
        self.setMinimumHeight(260)
        self.setMouseTracking(True)
        self._dragging = False

    def set_data(self, tracks: dict[str, np.ndarray]) -> None:
        self._tracks = {
            k: np.ascontiguousarray(v, dtype=np.int16) for k, v in tracks.items()
        }
        self._position = 0
        self._selected = 0
        self.update()

    def set_position(self, sample_index: int) -> None:
        self._position = int(sample_index)
        self.update()

    def set_selected(self, sample_index: int) -> None:
        self._selected = int(sample_index)
        self.update()

    def set_highlight(self, codec: str) -> None:
        self._highlight = codec
        self.update()

    def length(self) -> int:
        ref = self._tracks.get("original")
        return ref.size if ref is not None else 0

    # ---- 绘制 -------------------------------------------------------------

    def paintEvent(self, event):  # noqa: N802
        painter = QPainter(self)
        painter.fillRect(self.rect(), QColor(24, 26, 30))
        if self.length() == 0:
            painter.setPen(QColor(150, 150, 150))
            painter.drawText(self.rect(), Qt.AlignmentFlag.AlignCenter, "尚未载入音频")
            return

        w = self.width()
        env_h = int(self.height() * 0.62)
        mid = env_h // 2
        self._draw_grid(painter, w, env_h, mid)

        # 原音包络打底, 恢复轨只高亮当前选中的编码, 其余淡化, 避免遮挡
        original = self._tracks.get("original")
        if original is not None:
            color = QColor(TRACK_COLORS["original"])
            color.setAlpha(70)
            self._draw_envelope(painter, original, w, mid, color)

        for name in self._order:
            if name == "original":
                continue
            data = self._tracks.get(name)
            if data is None:
                continue
            color = QColor(TRACK_COLORS[name])
            color.setAlpha(235 if name == self._highlight else 55)
            pen_w = 1.4 if name == self._highlight else 1.0
            self._draw_band(painter, data, w, mid, color, pen_w)

        # 零电平线
        painter.setPen(QPen(QColor(90, 90, 90), 1))
        painter.drawLine(0, mid, w, mid)

        self._draw_legend(painter, w)

        # 播放头与选中采样
        self._draw_marker(painter, self._position, w, QColor(255, 255, 255), 1.4)
        self._draw_marker(painter, self._selected, w, QColor(255, 210, 90), 1.0)

        self._draw_ladder(painter, env_h)

    def _draw_grid(self, painter: QPainter, w: int, h: int, mid: int) -> None:
        painter.setPen(QPen(QColor(45, 48, 54), 1, Qt.PenStyle.DotLine))
        for frac in (0.25, 0.5, 0.75):
            y = int(mid - mid * frac)
            painter.drawLine(0, y, w, y)
            y2 = int(mid + mid * frac)
            painter.drawLine(0, y2, w, y2)

    def _col_bounds(self, col: int, w: int, n: int) -> tuple[int, int]:
        start = int(np.floor(col * n / w))
        end = int(np.ceil((col + 1) * n / w))
        return start, max(start + 1, min(end, n))

    def _draw_envelope(self, painter, data, w, mid, color) -> None:
        n = data.size
        painter.setPen(QPen(color, 1))
        scale = mid / 32768.0
        for col in range(w):
            s, e = self._col_bounds(col, w, n)
            chunk = data[s:e]
            hi = int(chunk.max() * scale) + mid
            lo = int(chunk.min() * scale) + mid
            painter.drawLine(col, lo, col, hi)

    def _draw_band(self, painter, data, w, mid, color, pen_w=1.1) -> None:
        """恢复轨用 min/max 窄带画, 避免长序列被均值抹平。"""
        n = data.size
        painter.setPen(QPen(color, pen_w))
        scale = mid / 32768.0
        for col in range(w):
            s, e = self._col_bounds(col, w, n)
            chunk = data[s:e]
            hi = int(chunk.max() * scale) + mid
            lo = int(chunk.min() * scale) + mid
            painter.drawLine(col, lo, col, hi)

    def _draw_legend(self, painter, w: int) -> None:
        x = w - 12
        painter.setFont(painter.font())
        for name in reversed(self._order):
            color = QColor(TRACK_COLORS[name])
            if name != "original":
                color.setAlpha(235 if name == self._highlight else 90)
            text = TRACK_PRETTY[name]
            if name == self._highlight:
                text += " (高亮)"
            tw = painter.fontMetrics().horizontalAdvance(text)
            x_end = x
            x_start = x_end - tw - 14
            painter.fillRect(x_start, 6, 10, 10, color)
            painter.setPen(QColor(210, 210, 210))
            painter.drawText(x_start + 14, 15, text)
            x = x_start - 18

    def _draw_marker(self, painter, index, w, color, width) -> None:
        if self.length() == 0:
            return
        x = int(index / self.length() * w)
        painter.setPen(QPen(color, width))
        painter.drawLine(x, 0, x, int(self.height() * 0.62))

    def _draw_ladder(self, painter, top: int) -> None:
        """下半区: 选中采样附近 ±8 点的量化阶梯 (当前编码轨)。"""
        data = self._tracks.get(self._highlight)
        original = self._tracks.get("original")
        if data is None or original is None:
            return
        n = data.size
        lo = max(0, self._selected - 8)
        hi = min(n, self._selected + 9)
        ladder_h = self.height() - top
        painter.fillRect(0, top, self.width(), ladder_h, QColor(20, 22, 26))
        painter.setPen(QColor(140, 140, 140))
        painter.drawText(
            6, top + 14,
            f"选中索引 {self._selected} 附近量化阶梯 (±8 采样, 高亮: {self._highlight})",
        )

        span = hi - lo
        if span < 2:
            return
        cell_w = self.width() / span
        scale = (ladder_h - 30) / (2 * 32768.0)

        def y_of(v) -> int:
            return top + 18 + int((32768 - int(v)) * scale)

        painter.setPen(QPen(QColor(110, 110, 110), 1, Qt.PenStyle.DashLine))
        painter.drawLine(0, y_of(0), self.width(), y_of(0))

        painter.setPen(QPen(TRACK_COLORS["original"], 1.4))
        for k in range(lo, hi):
            x = int((k - lo) * cell_w)
            painter.drawLine(x, y_of(original[k]), x + int(cell_w), y_of(original[k]))

        painter.setPen(QPen(TRACK_COLORS[self._highlight], 1.8))
        for k in range(lo, hi):
            x0 = int((k - lo) * cell_w)
            x1 = int((k - lo + 1) * cell_w)
            y = y_of(data[k])
            painter.drawLine(x0, y, x1, y)
            if k > lo:
                painter.drawLine(x0, y_of(data[k - 1]), x0, y)

    # ---- 交互 -------------------------------------------------------------

    def _index_from_x(self, x: int) -> int:
        if self.length() == 0:
            return 0
        return int(np.clip(x / max(1, self.width()) * self.length(),
                           0, self.length() - 1))

    def mousePressEvent(self, event):  # noqa: N802
        if event.button() == Qt.MouseButton.LeftButton and self.length():
            self._dragging = True
            idx = self._index_from_x(event.position().x())
            self.seekRequested.emit(idx)

    def mouseMoveEvent(self, event):  # noqa: N802
        if self._dragging and self.length():
            idx = self._index_from_x(event.position().x())
            self.seekRequested.emit(idx)

    def mouseReleaseEvent(self, event):  # noqa: N802
        self._dragging = False
