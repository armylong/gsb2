"""时间轴视图: 波形 / 高频活动 / 谱密度差 / 压低量 四条泳道.

所有泳道共用一条时间轴, 保护区、选区、播放头贯穿全部泳道, 放大时
看到的压低范围与试听到的处理完全同源 (都来自同一份 render 结果).
"""

from __future__ import annotations

import math

import numpy as np
from PySide6.QtCore import QPointF, QRectF, Qt, Signal
from PySide6.QtGui import (
    QBrush,
    QFont,
    QFontMetrics,
    QPainter,
    QPainterPath,
    QPen,
    QPolygonF,
)
from PySide6.QtWidgets import QSizePolicy, QWidget

from . import theme

LANES = (
    ("wave", 2.2, "波形"),
    ("detect", 2.05, "高频活动"),
    ("tilt", 1.45, "高低频谱密度差"),
    ("gr", 1.85, "压低量"),
)

TIME_STEPS = (0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1.0, 2.0, 5.0, 10.0)


def _fmt_t(t: float, span: float) -> str:
    if span < 0.2:
        return f"{t:.3f}s"
    if span < 2.0:
        return f"{t:.2f}s"
    return f"{t:.1f}s"


class TimelineView(QWidget):
    seekRequested = Signal(float)
    selectionChanged = Signal(float, float)
    selectionCleared = Signal()
    viewChanged = Signal(float, float)
    cursorMoved = Signal(float)
    regionClicked = Signal(int)

    def __init__(self, parent=None):
        super().__init__(parent)
        self.setMinimumHeight(360)
        self.setSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Expanding)
        self.setMouseTracking(True)
        self.setFocusPolicy(Qt.FocusPolicy.StrongFocus)

        self.original: np.ndarray | None = None
        self.processed: np.ndarray | None = None
        self.removed: np.ndarray | None = None
        self.result = None
        self.sample_rate = 48000
        self.regions: list[tuple[float, float]] = []
        self.selected_region: int = -1
        self.view: tuple[float, float] = (0.0, 1.0)
        self.selection: tuple[float, float] | None = None
        self.playhead: float | None = None
        self.cursor: float | None = None
        self.audition_label = "处理声"
        self.mode = "band"

        self._margins = (60, 18, 10, 30)
        self._lane_rects: list[tuple[str, QRectF]] = []
        self._plot_rect = QRectF()
        self._cache_key = None
        self._cache = {}
        self._drag = None  # ("select"|"pan"|"scrub", start_x, start_y, start_t, view0)
        self._press_region = -1
        self._hover_region = -1

    # ------------------------------------------------------------------ 数据
    def set_audio(self, original, processed, removed, result, sample_rate):
        self.original = np.asarray(original)
        self.processed = np.asarray(processed)
        self.removed = np.asarray(removed)
        self.result = result
        self.sample_rate = int(sample_rate)
        self._cache_key = None
        self.update()

    def set_regions(self, regions, selected=-1):
        self.regions = list(regions)
        self.selected_region = selected
        self.update()

    def set_view(self, t0, t1):
        if t1 - t0 < 1e-4:
            t1 = t0 + 1e-4
        self.view = (float(t0), float(t1))
        self._cache_key = None
        self.update()

    def set_selection(self, sel):
        self.selection = sel
        self.update()

    def set_playhead(self, t):
        self.playhead = None if t is None else float(t)
        self.update()

    def set_cursor(self, t):
        self.cursor = t
        self.update()

    # ------------------------------------------------------------------ 工具
    def _plot_x(self, t: float) -> float:
        l, r, _, _ = (self._margins[0], self.width() - self._margins[1], 0, 0)
        v0, v1 = self.view
        if v1 <= v0:
            return l
        return l + (t - v0) / (v1 - v0) * (r - l)

    def _time_at(self, x: float) -> float:
        l = self._margins[0]
        r = self.width() - self._margins[1]
        v0, v1 = self.view
        if r <= l:
            return v0
        frac = (x - l) / (r - l)
        return v0 + frac * (v1 - v0)

    def _fit_view(self):
        if self.result is None:
            return
        self.set_view(0.0, self.result.duration)

    def zoom(self, factor: float, center: float | None = None):
        if self.result is None:
            return
        v0, v1 = self.view
        dur = self.result.duration
        if center is None:
            center = 0.5 * (v0 + v1)
        span = (v1 - v0) * factor
        span = float(np.clip(span, 0.02, dur))
        a = center - (center - v0) * (span / (v1 - v0))
        b = a + span
        if a < 0:
            b -= a
            a = 0
        if b > dur:
            a -= b - dur
            b = dur
        a = max(0.0, a)
        self.set_view(a, b)
        self.viewChanged.emit(a, b)

    # ------------------------------------------------------------------ 事件
    def mousePressEvent(self, ev):
        if self.result is None:
            return
        pos = ev.position()
        button = ev.button()
        l = self._margins[0]
        r = self.width() - self._margins[1]
        ruler_top = self.height() - self._margins[3]
        if button == Qt.MouseButton.MiddleButton:
            self._drag = ("pan", pos.x(), pos.y(), self._time_at(pos.x()), self.view)
            self.setCursor(Qt.CursorShape.ClosedHandCursor)
            return
        if button == Qt.MouseButton.LeftButton:
            if pos.y() >= ruler_top:
                self._drag = ("scrub", pos.x(), pos.y(), self._time_at(pos.x()), self.view)
                self.seekRequested.emit(float(np.clip(self._time_at(pos.x()), 0, self.result.duration)))
                return
            if l <= pos.x() <= r:
                idx = self._region_index_at(self._time_at(pos.x()))
                self._press_region = idx
                if idx >= 0:
                    self.selected_region = idx
                    self.regionClicked.emit(idx)
                    self.update()
                self._drag = ("select", pos.x(), pos.y(), self._time_at(pos.x()), self.view)
        elif button == Qt.MouseButton.RightButton:
            idx = self._region_index_at(self._time_at(pos.x()))
            if idx >= 0:
                self.selected_region = idx
                self.regionClicked.emit(idx)
                self.update()
            else:
                self.selection = None
                self.selectionCleared.emit()
                self.update()

    def mouseMoveEvent(self, ev):
        if self.result is None:
            return
        pos = ev.position()
        if self._drag is not None:
            kind, sx, sy, st, view0 = self._drag
            if kind == "select":
                a = min(st, self._time_at(pos.x()))
                b = max(st, self._time_at(pos.x()))
                a = max(0.0, a)
                b = min(self.result.duration, b)
                self.selection = (a, b) if b - a > 1e-4 else None
                self.update()
                return
            if kind == "pan":
                span = view0[1] - view0[0]
                dt = (sx - pos.x()) / max(1.0, (self.width() - self._margins[0] - self._margins[1])) * span
                a = float(np.clip(view0[0] + dt, 0.0, max(0.0, self.result.duration - span)))
                self.set_view(a, a + span)
                self.viewChanged.emit(a, a + span)
                return
            if kind == "scrub":
                t = float(np.clip(self._time_at(pos.x()), 0, self.result.duration))
                self.playhead = t
                self.seekRequested.emit(t)
                self.update()
                return
        if pos.x() >= self._margins[0]:
            self.cursor = self._time_at(pos.x())
            self.cursorMoved.emit(self.cursor)
            idx = self._region_index_at(self.cursor)
            self._hover_region = idx
            self.setCursor(Qt.CursorShape.PointingHandCursor if idx >= 0 else Qt.CursorShape.CrossCursor)
            self.update()

    def mouseReleaseEvent(self, ev):
        if self._drag is None:
            return
        kind = self._drag[0]
        start_x = self._drag[1]
        clicked_region = self._press_region
        self._drag = None
        self._press_region = -1
        self.unsetCursor()
        if kind == "select":
            if self.selection and self.selection[1] - self.selection[0] > 0.004 and abs(ev.position().x() - start_x) > 2:
                self.selectionChanged.emit(*self.selection)
            elif clicked_region >= 0:
                # 只是点了保护区, 不当作定位
                self.selection = None
                self.update()
            else:
                t = float(np.clip(self._time_at(ev.position().x()), 0, self.result.duration))
                self.selection = None
                self.selectionCleared.emit()
                self.seekRequested.emit(t)
            self.update()

    def leaveEvent(self, ev):
        self.cursor = None
        self._hover_region = -1
        self.cursorMoved.emit(-1.0)
        self.update()

    def wheelEvent(self, ev):
        if self.result is None:
            return
        dy = ev.angleDelta().y()
        if dy == 0:
            return
        if ev.modifiers() & Qt.KeyboardModifier.ShiftModifier:
            v0, v1 = self.view
            span = v1 - v0
            dt = -0.15 * span * (1 if dy > 0 else -1)
            a = float(np.clip(v0 + dt, 0.0, self.result.duration - span))
            self.set_view(a, a + span)
            self.viewChanged.emit(a, a + span)
            return
        factor = 0.84 if dy > 0 else 1.0 / 0.84
        self.zoom(factor, self._time_at(ev.position().x()))

    def doubleClickEvent(self, ev):
        if self.result is None:
            return
        t = float(np.clip(self._time_at(ev.position().x()), 0, self.result.duration))
        self.seekRequested.emit(t)

    # ------------------------------------------------------------------ 命中
    def _region_index_at(self, t: float) -> int:
        for i, (a, b) in enumerate(self.regions):
            if a <= t <= b:
                return i
        return -1

    # ------------------------------------------------------------------ 绘制
    def paintEvent(self, ev):
        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        p.fillRect(self.rect(), theme.q(theme.SURFACE))
        self._layout_lanes()
        self._update_cache()

        # 泳道背景与网格
        for key, rect in self._lane_rects:
            self._paint_lane_background(p, key, rect)
        # 保护区贯穿所有泳道
        self._paint_protection_bands(p)
        # 数据
        for key, rect in self._lane_rects:
            if key == "wave":
                self._paint_wave(p, rect)
            elif key == "detect":
                self._paint_detect(p, rect)
            elif key == "tilt":
                self._paint_tilt(p, rect)
            elif key == "gr":
                self._paint_gr(p, rect)
        # 选区
        self._paint_selection(p)
        # 播放头与光标
        self._paint_playhead(p)
        self._paint_cursor(p)
        self._paint_ruler(p)
        p.end()

    def _layout_lanes(self):
        ml, mr, mt, mb = self._margins
        w = self.width() - ml - mr
        h = self.height() - mt - mb
        self._plot_rect = QRectF(ml, mt, w, h)
        total = sum(wt for _, wt, _ in LANES)
        gap = 8
        avail = h - gap * (len(LANES) - 1) - 24  # 顶部留标题行
        y = mt + 12
        rects = []
        for i, (key, weight, _title) in enumerate(LANES):
            lh = avail * weight / total
            rects.append((key, QRectF(ml, y, w, lh)))
            y += lh + gap
        self._lane_rects = rects

    def _update_cache(self):
        key = (id(self.result), self.width(), self.height(), self.view)
        if key == self._cache_key or self.result is None:
            return
        self._cache_key = key
        npx = max(2, int(self._plot_rect.width()))
        v0, v1 = self.view
        dur = max(1e-9, self.result.duration)
        v0 = float(np.clip(v0, 0, dur))
        v1 = float(np.clip(v1, v0 + 1e-6, dur))
        times = v0 + (np.arange(npx) + 0.5) / npx * (v1 - v0)
        cache = {"npx": npx, "times": times, "xs": np.arange(npx) + 0.5}
        # 波形包络
        n = self.original.shape[0]
        i0 = int(math.floor(v0 * self.sample_rate))
        i1 = int(math.ceil(v1 * self.sample_rate))
        i0 = max(0, min(n, i0))
        i1 = max(i0 + 1, min(n, i1))
        wave = []
        for c in range(self.original.shape[1]):
            seg = self.original[i0:i1, c]
            if seg.size <= npx:
                wave.append((seg.copy(), i0, i1, False))
            else:
                idx = np.linspace(0, seg.size, npx + 1).astype(np.int64)
                idx = np.clip(idx, 0, seg.size - 1)
                lo = np.minimum.reduceat(seg, idx[:-1])
                hi = np.maximum.reduceat(seg, idx[:-1])
                wave.append((np.stack([lo, hi], axis=1), i0, i1, True))
        cache["wave"] = wave
        r = self.result
        def interp(vals):
            return np.interp(times, r.times, vals)
        cache["hf"] = [interp(r.hf_db[:, c]) for c in range(r.channels)]
        cache["full"] = [interp(r.full_db[:, c]) for c in range(r.channels)]
        cache["tilt"] = [interp(r.tilt_db[:, c]) for c in range(r.channels)]
        def interp_trace(vals):
            return np.interp(times, r.trace_times, vals)
        cache["gr"] = [interp_trace(r.trace_gr_db[:, c]) for c in range(r.channels)]
        # 触发与放过标记
        trigs = []
        rejected = []
        for c in range(r.channels):
            idx = np.flatnonzero(r.triggered[:, c])
            starts = idx[np.r_[True, np.diff(idx) > 1]] if idx.size else idx
            trigs.append(r.times[starts] if starts.size else np.array([]))
            rej_idx = np.flatnonzero(r.rejected[:, c])
            if rej_idx.size:
                # 合并连续帧, 画成段
                groups = np.split(rej_idx, np.flatnonzero(np.diff(rej_idx) > 1) + 1)
                rejected.append([(r.times[g[0]], r.times[g[-1]]) for g in groups if g.size])
            else:
                rejected.append([])
        cache["trigs"] = trigs
        cache["rejected"] = rejected
        self._cache = cache

    # -- 通用绘图
    def _paint_lane_background(self, p: QPainter, key: str, rect: QRectF):
        p.fillRect(rect, theme.q(theme.SURFACE))
        p.setPen(QPen(theme.q(theme.GRID), 1))
        p.drawLine(QPointF(rect.left(), rect.bottom()), QPointF(rect.right(), rect.bottom()))
        title = dict((k, t) for k, _, t in LANES)[key]
        f = QFont(self.font())
        f.setPointSizeF(max(9.0, f.pointSizeF() - 1.0))
        f.setBold(True)
        p.setFont(f)
        p.setPen(QPen(theme.q(theme.INK_2)))
        p.drawText(QPointF(rect.left() + 2, rect.top() + 11), title)

        # 标题右侧附注
        f2 = QFont(self.font())
        f2.setPointSizeF(max(8.5, f2.pointSizeF() - 1.5))
        p.setFont(f2)
        p.setPen(QPen(theme.q(theme.MUTED)))
        note = {
            "wave": "",
            "detect": f"检测频带 {self.result.settings.band_lo:.0f}–{self.result.settings.band_hi:.0f} Hz",
            "tilt": "越低越像宽频瞬态",
            "gr": "只压检定频带" if self.mode == "band" else "压整个声道",
        }[key]
        p.drawText(QPointF(rect.left() + 70, rect.top() + 11), note)

    def _y(self, rect: QRectF, val: float, lo: float, hi: float) -> float:
        if hi <= lo:
            return rect.center().y()
        return rect.top() + (hi - val) / (hi - lo) * rect.height()

    def _paint_wave(self, p: QPainter, rect: QRectF):
        ch = self.original.shape[1]
        npx = self._cache["npx"]
        xs = np.arange(npx) + 0.5
        plot_l = rect.left()
        plot_w = rect.width()
        px_scale = plot_w / npx
        sub = rect.height() / ch
        for c in range(ch):
            r = QRectF(rect.left(), rect.top() + c * sub, rect.width(), sub)
            mid = r.center().y()
            half = r.height() * 0.46
            data, i0, i1, is_env = self._cache["wave"][c]
            color = theme.q(theme.WAVE, 230 if c == 0 else 150)
            path = QPainterPath()
            if not is_env:
                seg = data
                # 采样点少于像素: 直接画折线
                step = (i1 - i0) / max(1, seg.size)
                for j, v in enumerate(seg):
                    x = plot_l + ((i0 + j) / self.sample_rate - self.view[0]) / max(1e-9, self.view[1] - self.view[0]) * plot_w
                    y = mid - float(np.clip(v, -1, 1)) * half
                    if j == 0:
                        path.moveTo(x, y)
                    else:
                        path.lineTo(x, y)
                p.setPen(QPen(color, 1.2))
                p.setBrush(Qt.BrushStyle.NoBrush)
                p.drawPath(path)
            else:
                top = [QPointF(rect.left() + i * px_scale, mid - float(np.clip(v[1], -1, 1)) * half) for i, v in enumerate(data)]
                bot = [QPointF(rect.left() + i * px_scale, mid - float(np.clip(v[0], -1, 1)) * half) for i, v in enumerate(data)][::-1]
                poly = QPolygonF(top + bot)
                p.setPen(Qt.PenStyle.NoPen)
                p.setBrush(QBrush(color))
                p.drawPolygon(poly)
            # 中心线
            p.setPen(QPen(theme.q(theme.AXIS, 120), 1))
            p.drawLine(QPointF(r.left(), mid), QPointF(r.right(), mid))
            if ch > 1:
                f = QFont(self.font())
                f.setPointSizeF(max(8.0, f.pointSizeF() - 2))
                p.setFont(f)
                p.setPen(QPen(theme.q(theme.MUTED)))
                p.drawText(QPointF(r.left() + 4, r.top() + 11), "L" if c == 0 else "R")
        # 0 dB 参考刻度
        f = QFont(self.font())
        f.setPointSizeF(max(8.0, f.pointSizeF() - 2))
        p.setFont(f)
        p.setPen(QPen(theme.q(theme.MUTED)))
        p.drawText(QPointF(rect.left() - 34, rect.center().y() + 4), "波形")

    def _paint_detect(self, p: QPainter, rect: QRectF):
        hf = self._cache["hf"]
        full = self._cache["full"]
        vals = np.concatenate(hf + full)
        thr = self.result.settings.threshold_db
        hi = max(float(np.max(vals)) if vals.size else 0.0, thr) + 6
        lo = max(hi - 90.0, float(np.min(vals)) - 6 if vals.size else -90)
        hi = math.ceil(hi / 10.0) * 10
        lo = math.floor(lo / 10.0) * 10
        if hi - lo < 30:
            lo = hi - 30
        # 网格
        f = QFont(self.font())
        f.setPointSizeF(max(8.0, f.pointSizeF() - 2))
        p.setFont(f)
        y = lo
        while y <= hi + 1e-6:
            yy = self._y(rect, y, lo, hi)
            p.setPen(QPen(theme.q(theme.GRID), 1))
            p.drawLine(QPointF(rect.left(), yy), QPointF(rect.right(), yy))
            p.setPen(QPen(theme.q(theme.MUTED)))
            p.drawText(QPointF(rect.left() - 34, yy + 3), f"{y:.0f}")
            y += 20
        # 门槛线
        ty = self._y(rect, thr, lo, hi)
        p.setPen(QPen(theme.q(theme.WARNING, 200), 1, Qt.PenStyle.DashLine))
        p.drawLine(QPointF(rect.left(), ty), QPointF(rect.right(), ty))
        p.setPen(QPen(theme.q(theme.WARNING)))
        p.drawText(QPointF(rect.right() - 92, ty - 3), f"门槛 {thr:.0f} dB")
        # 全频 (上下文线, 中性色)
        xs = rect.left() + self._cache["xs"] / self._cache["npx"] * rect.width()
        for c, v in enumerate(full):
            path = QPainterPath()
            for i in range(len(v)):
                yy = self._y(rect, float(v[i]), lo, hi)
                if i == 0:
                    path.moveTo(xs[i], yy)
                else:
                    path.lineTo(xs[i], yy)
            pen = QPen(theme.q(theme.INK_2, 160), 1.2, Qt.PenStyle.DashLine if c else Qt.PenStyle.SolidLine)
            p.setPen(pen)
            p.setBrush(Qt.BrushStyle.NoBrush)
            p.drawPath(path)
        # 目标高频
        for c, v in enumerate(hf):
            path = QPainterPath()
            for i in range(len(v)):
                yy = self._y(rect, float(v[i]), lo, hi)
                if i == 0:
                    path.moveTo(xs[i], yy)
                else:
                    path.lineTo(xs[i], yy)
            pen = QPen(theme.q(theme.HF), 1.6, Qt.PenStyle.SolidLine if c == 0 else Qt.PenStyle.DashLine)
            p.setPen(pen)
            p.setBrush(Qt.BrushStyle.NoBrush)
            p.drawPath(path)
            # 直接标注
            if len(v):
                j = int(np.argmax(v))
                if v[j] > lo + 4:
                    p.setPen(QPen(theme.q(theme.HF)))
                    p.drawText(QPointF(xs[j] + 3, self._y(rect, float(v[j]), lo, hi) - 4), "高频" if c == 0 else "")
        # 图例
        self._lane_legend(p, rect, [
            (theme.HF, "高频", Qt.PenStyle.SolidLine),
            (theme.INK_2, "全频", Qt.PenStyle.DashLine),
        ])

    def _paint_tilt(self, p: QPainter, rect: QRectF):
        floor = -12.0 + 0.67 * self.result.settings.rejection
        lo, hi = -70.0, 140.0
        # 背景: 上为高频主导, 下为宽频区
        fy = self._y(rect, floor, lo, hi)
        p.fillRect(QRectF(rect.left(), rect.top(), rect.width(), max(0.0, fy - rect.top())), theme.q(theme.SERIES["aqua"], 18))
        p.fillRect(QRectF(rect.left(), fy, rect.width(), max(0.0, rect.bottom() - fy)), theme.q(theme.MUTED, 22))
        f = QFont(self.font())
        f.setPointSizeF(max(8.0, f.pointSizeF() - 2))
        p.setFont(f)
        for yv in (-60, -30, 0, 30, 60, 90, 120):
            yy = self._y(rect, yv, lo, hi)
            p.setPen(QPen(theme.q(theme.GRID), 1))
            p.drawLine(QPointF(rect.left(), yy), QPointF(rect.right(), yy))
            p.setPen(QPen(theme.q(theme.MUTED)))
            p.drawText(QPointF(rect.left() - 34, yy + 3), f"{yv}")
        # 分辨门槛
        p.setPen(QPen(theme.q(theme.WARNING, 220), 1, Qt.PenStyle.DashLine))
        p.drawLine(QPointF(rect.left(), fy), QPointF(rect.right(), fy))
        p.setPen(QPen(theme.q(theme.WARNING)))
        p.drawText(QPointF(rect.right() - 150, max(rect.top() + 10, fy - 3)), f"分辨线 {floor:.0f} dB")

        # 曲线
        xs = rect.left() + self._cache["xs"] / self._cache["npx"] * rect.width()
        for c, v in enumerate(self._cache["tilt"]):
            path = QPainterPath()
            for i in range(len(v)):
                yy = self._y(rect, float(np.clip(v[i], lo, hi)), lo, hi)
                if i == 0:
                    path.moveTo(xs[i], yy)
                else:
                    path.lineTo(xs[i], yy)
            p.setPen(QPen(theme.q(theme.TILT), 1.6, Qt.PenStyle.SolidLine if c == 0 else Qt.PenStyle.DashLine))
            p.setBrush(Qt.BrushStyle.NoBrush)
            p.drawPath(path)
        # 放过标记
        for c, segs in enumerate(self._cache["rejected"]):
            for a, b in segs:
                xa = self._plot_x(a)
                xb = self._plot_x(b)
                if xb < rect.left() or xa > rect.right():
                    continue
                xa = max(rect.left(), xa)
                xb = min(rect.right(), xb)
                p.fillRect(QRectF(xa, rect.top() + 2, max(1.5, xb - xa), 4), theme.q(theme.REJECTED))
        p.setPen(QPen(theme.q(theme.MUTED)))
        p.drawText(QPointF(rect.left() + 4, rect.bottom() - 4), "宽频区 (低于分辨线会被放过)")
        self._lane_legend(p, rect, [
            (theme.TILT, "谱密度差", Qt.PenStyle.SolidLine),
            (theme.REJECTED, "放过", None),
        ], extra="右声道为虚线" if self.original.shape[1] > 1 else "")

    def _paint_gr(self, p: QPainter, rect: QRectF):
        maxgr = max(1.0, self.result.settings.max_reduction_db)
        lo, hi = 0.0, maxgr * 1.12
        f = QFont(self.font())
        f.setPointSizeF(max(8.0, f.pointSizeF() - 2))
        p.setFont(f)
        step = 3 if maxgr <= 14 else 6
        y = 0.0
        while y <= hi:
            yy = self._y(rect, y, lo, hi)
            p.setPen(QPen(theme.q(theme.GRID), 1))
            p.drawLine(QPointF(rect.left(), yy), QPointF(rect.right(), yy))
            p.setPen(QPen(theme.q(theme.MUTED)))
            p.drawText(QPointF(rect.left() - 34, yy + 3), f"-{y:.0f}")
            y += step
        xs = rect.left() + self._cache["xs"] / self._cache["npx"] * rect.width()
        gr = self._cache["gr"]
        # 填充 (取两侧最大值作为外轮廓, 单声道也一样)
        top = np.maximum.reduce(gr)
        poly = QPolygonF([QPointF(rect.left() + i / max(1, len(top) - 1) * rect.width(), self._y(rect, float(v), lo, hi)) for i, v in enumerate(top)])
        poly.append(QPointF(rect.right(), rect.bottom()))
        poly.append(QPointF(rect.left(), rect.bottom()))
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(QBrush(theme.q(theme.GR, 55)))
        p.drawPolygon(poly)
        for c, v in enumerate(gr):
            path = QPainterPath()
            for i in range(len(v)):
                yy = self._y(rect, float(v[i]), lo, hi)
                if i == 0:
                    path.moveTo(xs[i], yy)
                else:
                    path.lineTo(xs[i], yy)
            style = Qt.PenStyle.SolidLine if c == 0 else Qt.PenStyle.DashLine
            p.setPen(QPen(theme.q(theme.GR if self.original.shape[1] == 1 else theme.GR), 2.0 if c == 0 else 1.4, style))
            p.setBrush(Qt.BrushStyle.NoBrush)
            p.drawPath(path)
        # 触发起点
        for c, tlist in enumerate(self._cache["trigs"]):
            for t in tlist:
                x = self._plot_x(float(t))
                if rect.left() - 2 <= x <= rect.right() + 2:
                    p.setPen(QPen(theme.q(theme.TRIGGER, 200), 1, Qt.PenStyle.DotLine))
                    p.drawLine(QPointF(x, rect.top()), QPointF(x, rect.bottom()))
                    p.setBrush(theme.q(theme.TRIGGER))
                    p.setPen(Qt.PenStyle.NoPen)
                    p.drawEllipse(QPointF(x, rect.top() + 4), 2.4, 2.4)
        # 图例: 立体声时直接标出实线/虚线分别对应哪一侧
        items = [(theme.GR, "压低量" if self.original.shape[1] == 1 else "压低量 左",
                  Qt.PenStyle.SolidLine)]
        if self.original.shape[1] > 1:
            items.append((theme.GR, "右", Qt.PenStyle.DashLine))
        items.append((theme.TRIGGER, "触发", None))
        extra = ""
        if self.result.channels > 1:
            extra = "联动 · 两侧同一压低量" if self.result.settings.linked else "未联动 · 两侧各自压低"
        self._lane_legend(p, rect, items, extra=extra)

    def _lane_legend(self, p: QPainter, rect: QRectF, items, extra=""):
        f = QFont(self.font())
        f.setPointSizeF(max(8.0, f.pointSizeF() - 2))
        p.setFont(f)
        fm = QFontMetrics(f)
        x = rect.right()
        total = 0
        for _c, text, _s in items:
            total += fm.horizontalAdvance(text) + 16
        if extra:
            total += fm.horizontalAdvance(extra) + 12
        x -= total
        y = rect.top() + 10
        for color, text, style in items:
            p.setPen(QPen(theme.q(color, 200), 2, style if style is not None else Qt.PenStyle.SolidLine))
            p.drawLine(QPointF(x, y - 4), QPointF(x + 12, y - 4))
            p.setPen(QPen(theme.q(theme.INK_2)))
            p.drawText(QPointF(x + 16, y), text)
            x += fm.horizontalAdvance(text) + 30
        if extra:
            p.setPen(QPen(theme.q(theme.MUTED)))
            p.drawText(QPointF(rect.right() - fm.horizontalAdvance(extra) - 6, rect.bottom() - 5), extra)

    def _paint_protection_bands(self, p: QPainter):
        if not self.regions:
            return
        top = self._lane_rects[0][1].top() if self._lane_rects else 0
        bot = self._lane_rects[-1][1].bottom() if self._lane_rects else 0
        f = QFont(self.font())
        f.setPointSizeF(max(8.0, f.pointSizeF() - 2))
        p.setFont(f)
        for i, (a, b) in enumerate(self.regions):
            xa = max(self._margins[0], self._plot_x(a))
            xb = min(self.width() - self._margins[1], self._plot_x(b))
            if xb - xa < 1.0:
                continue
            selected = i == self.selected_region
            p.fillRect(QRectF(xa, top, xb - xa, bot - top), theme.q(theme.WAVE_PROTECTED, 30 if not selected else 48))
            p.setPen(QPen(theme.q(theme.WAVE_PROTECTED, 220), 1.2, Qt.PenStyle.SolidLine))
            p.drawLine(QPointF(xa, top), QPointF(xa, bot))
            p.drawLine(QPointF(xb, top), QPointF(xb, bot))
            label = f"保护区 {a:.2f}–{b:.2f}s"
            fm = QFontMetrics(f)
            tw = fm.horizontalAdvance(label) + 10
            if xb - xa > tw + 8:
                p.fillRect(QRectF(xa + 3, top + 16, tw, 15), theme.q(theme.SURFACE, 225))
                p.setPen(QPen(theme.q(theme.WAVE_PROTECTED)))
                p.drawText(QPointF(xa + 8, top + 27), label)

    def _paint_selection(self, p: QPainter):
        if not self.selection or not self._lane_rects:
            return
        a, b = self.selection
        xa = self._plot_x(a)
        xb = self._plot_x(b)
        top = self._lane_rects[0][1].top()
        bot = self._lane_rects[-1][1].bottom()
        p.fillRect(QRectF(xa, top, max(1.0, xb - xa), bot - top), theme.q(theme.SELECTION, 90))
        p.setPen(QPen(theme.q(theme.HF, 200), 1, Qt.PenStyle.DashLine))
        p.drawLine(QPointF(xa, top), QPointF(xa, bot))
        p.drawLine(QPointF(xb, top), QPointF(xb, bot))
        f = QFont(self.font())
        f.setPointSizeF(max(8.0, f.pointSizeF() - 2))
        p.setFont(f)
        label = f"选中 {b - a:.3f}s"
        p.setPen(QPen(theme.q(theme.INK)))
        p.drawText(QPointF(min(xb + 4, self.width() - 90), bot + 11), label)

    def _paint_playhead(self, p: QPainter):
        if self.playhead is None or not self._lane_rects:
            return
        x = self._plot_x(self.playhead)
        if x < self._margins[0] - 1 or x > self.width() - self._margins[1] + 1:
            return
        top = self._lane_rects[0][1].top()
        bot = self._lane_rects[-1][1].bottom()
        p.setPen(QPen(theme.q(theme.PLAYHEAD, 220), 1.4))
        p.drawLine(QPointF(x, top), QPointF(x, bot))
        p.setBrush(theme.q(theme.PLAYHEAD))
        p.setPen(Qt.PenStyle.NoPen)
        p.drawEllipse(QPointF(x, top), 3.0, 3.0)

    def _paint_cursor(self, p: QPainter):
        if self.cursor is None or not self._lane_rects:
            return
        if self.playhead is not None and abs(self.cursor - self.playhead) < 1e-4:
            return
        x = self._plot_x(self.cursor)
        if x < self._margins[0] or x > self.width() - self._margins[1]:
            return
        top = self._lane_rects[0][1].top()
        bot = self._lane_rects[-1][1].bottom()
        p.setPen(QPen(theme.q(theme.INK_2, 120), 1, Qt.PenStyle.DashLine))
        p.drawLine(QPointF(x, top), QPointF(x, bot))

    def _paint_ruler(self, p: QPainter):
        if self.result is None:
            return
        rect = QRectF(self._margins[0], self.height() - self._margins[3] + 4,
                      self.width() - self._margins[0] - self._margins[1], self._margins[3] - 6)
        p.fillRect(QRectF(0, rect.top(), self.width(), self.height() - rect.top()), theme.q(theme.PAGE))
        v0, v1 = self.view
        span = max(1e-6, v1 - v0)
        step = TIME_STEPS[-1]
        for s in TIME_STEPS:
            if span / s <= 9:
                step = s
                break
        f = QFont(self.font())
        f.setPointSizeF(max(8.0, f.pointSizeF() - 2))
        p.setFont(f)
        fm = QFontMetrics(f)
        t = math.ceil(v0 / step) * step
        while t <= v1 + 1e-9:
            x = self._plot_x(t)
            p.setPen(QPen(theme.q(theme.AXIS), 1))
            p.drawLine(QPointF(x, rect.top()), QPointF(x, rect.top() + 5))
            p.setPen(QPen(theme.q(theme.MUTED)))
            label = _fmt_t(t, span)
            p.drawText(QPointF(x - fm.horizontalAdvance(label) / 2, rect.top() + 17), label)
            t += step
        p.setPen(QPen(theme.q(theme.AXIS), 1))
        p.drawLine(QPointF(rect.left(), rect.top()), QPointF(rect.right(), rect.top()))

    # -- 供主窗口读取
    def values_at(self, t: float) -> dict:
        if self.result is None:
            return {}
        r = self.result
        d = {
            "time": t,
            "hf": [float(np.interp(t, r.times, r.hf_db[:, c])) for c in range(r.channels)],
            "full": [float(np.interp(t, r.times, r.full_db[:, c])) for c in range(r.channels)],
            "tilt": [float(np.interp(t, r.times, r.tilt_db[:, c])) for c in range(r.channels)],
            "gr": [float(np.interp(t, r.trace_times, r.trace_gr_db[:, c])) for c in range(r.channels)],
            "protected": any(a <= t <= b for a, b in r.settings.protection),
        }
        return d
