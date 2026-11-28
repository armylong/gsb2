"""PySide6 离线坏点修片窗。

布局
----
左: 视频视图 (原图 / 标记 / 修复 / 差值 四种模式) + 帧导航
右上: 检测参数与开关, 候选坏点表 (支持帧数、不明显时段、状态)
右中: 固定物体 / 移动高光列表 (只查看, 不修复)
右下: 邻近三帧放大检查 + 确认/否决/补点操作 + 工程存取与导出
"""

from __future__ import annotations

from pathlib import Path

import cv2
import numpy as np
from PySide6.QtCore import Qt, Signal
from PySide6.QtGui import QAction, QImage, QPixmap
from PySide6.QtWidgets import (
    QApplication, QCheckBox, QComboBox, QDoubleSpinBox, QFileDialog, QGroupBox,
    QHBoxLayout, QLabel, QListWidget, QMainWindow, QMessageBox, QPushButton,
    QSpinBox, QSplitter, QStatusBar, QTableWidget, QTableWidgetItem, QVBoxLayout,
    QWidget,
)

from ..detect import DetectParams
from ..model import DefectTable, PixelDefect
from ..repair import diff_visual, overlay_markers, repair_frame
from ..video import VideoMeta, probe, read_frames
from ..workers import DetectWorker, ExportWorker, LoadSampleWorker

MODE_RAW = "原图"
MODE_MARKED = "标记"
MODE_REPAIRED = "修复"
MODE_DIFF = "差值"
VIEW_MODES = (MODE_RAW, MODE_MARKED, MODE_REPAIRED, MODE_DIFF)


def bgr_to_pixmap(frame: np.ndarray) -> QPixmap:
    rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
    h, w, _ = rgb.shape
    img = QImage(rgb.data, w, h, 3 * w, QImage.Format.Format_RGB888).copy()
    return QPixmap.fromImage(img)


class VideoView(QLabel):
    """视频画面, 点击回传图像坐标 (补点模式用)。"""

    pixel_clicked = Signal(int, int)

    def __init__(self):
        super().__init__()
        self.setMinimumSize(420, 300)
        self.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self.setStyleSheet("background:#111; color:#888;")
        self.setText("打开视频或生成样片开始")
        self._frame_w = self._frame_h = 1
        self._pick_mode = False
        self.setCursor(Qt.CursorShape.CrossCursor)

    def set_pick_mode(self, on: bool):
        self._pick_mode = on

    def show_frame(self, frame: np.ndarray):
        self._frame_h, self._frame_w = frame.shape[:2]
        pm = bgr_to_pixmap(frame).scaled(
            self.size(), Qt.AspectRatioMode.KeepAspectRatio,
            Qt.TransformationMode.SmoothTransformation,
        )
        self.setPixmap(pm)

    def mousePressEvent(self, event):
        if not self.pixmap() or not self._pick_mode:
            return
        pm = self.pixmap()
        label_w, label_h = self.width(), self.height()
        off_x = (label_w - pm.width()) / 2
        off_y = (label_h - pm.height()) / 2
        px, py = event.position().x() - off_x, event.position().y() - off_y
        if not (0 <= px < pm.width() and 0 <= py < pm.height()):
            return
        x = int(px * self._frame_w / pm.width())
        y = int(py * self._frame_h / pm.height())
        self.pixel_clicked.emit(x, y)


class MainWindow(QMainWindow):
    def __init__(self):
        super().__init__()
        self.setWindowTitle("离线短片坏点修片")
        self.resize(1380, 880)

        self.meta: VideoMeta | None = None
        self.table: DefectTable | None = None
        self.current_frame = 0
        self.view_mode = MODE_MARKED
        self.pick_mode = False
        self._frame_cache: dict[int, list[np.ndarray]] = {}
        self._workers: list = []
        self._infos = None
        self._project_path: str | None = None

        self._build_ui()
        self._build_menu()
        self.setStatusBar(QStatusBar())

    # ------------------------------------------------------------------ UI
    def _build_ui(self):
        splitter = QSplitter(Qt.Orientation.Horizontal)

        # 左: 视频 + 导航
        left = QWidget()
        lv = QVBoxLayout(left)
        self.view = VideoView()
        self.view.pixel_clicked.connect(self.on_pixel_clicked)
        lv.addWidget(self.view, stretch=1)

        nav = QHBoxLayout()
        self.btn_first = QPushButton("⏮")
        self.btn_prev = QPushButton("◀")
        self.btn_next = QPushButton("▶")
        self.btn_last = QPushButton("⏭")
        for b in (self.btn_first, self.btn_prev, self.btn_next, self.btn_last):
            b.setFixedWidth(46)
            nav.addWidget(b)
        self.frame_spin = QSpinBox()
        self.frame_spin.setMinimum(0)
        self.frame_spin.setMaximum(0)
        nav.addWidget(QLabel("帧"))
        nav.addWidget(self.frame_spin)
        self.time_label = QLabel("--:--")
        nav.addWidget(self.time_label)
        self.mode_combo = QComboBox()
        self.mode_combo.addItems(VIEW_MODES)
        nav.addWidget(QLabel("视图"))
        nav.addWidget(self.mode_combo)
        lv.addLayout(nav)
        self.btn_first.clicked.connect(lambda: self.goto_frame(0))
        self.btn_prev.clicked.connect(lambda: self.goto_frame(self.current_frame - 1))
        self.btn_next.clicked.connect(lambda: self.goto_frame(self.current_frame + 1))
        self.btn_last.clicked.connect(lambda: self.goto_frame(self._last_frame()))
        self.frame_spin.valueChanged.connect(self.goto_frame)
        self.mode_combo.currentTextChanged.connect(self.on_mode_changed)

        # 右: 控制面板
        right = QWidget()
        rv = QVBoxLayout(right)

        param_box = QGroupBox("检测参数")
        pg = QHBoxLayout(param_box)
        self.spin_step = QSpinBox(); self.spin_step.setRange(1, 60); self.spin_step.setValue(1)
        self.spin_delta = QDoubleSpinBox(); self.spin_delta.setRange(1, 200); self.spin_delta.setValue(25)
        self.spin_support = QDoubleSpinBox(); self.spin_support.setRange(0.05, 1.0)
        self.spin_support.setSingleStep(0.05); self.spin_support.setValue(0.6)
        self.spin_area = QSpinBox(); self.spin_area.setRange(1, 20); self.spin_area.setValue(4)
        for label, w in (("抽帧步长", self.spin_step), ("异常阈值", self.spin_delta),
                         ("支持占比", self.spin_support), ("最大簇面积", self.spin_area)):
            pg.addWidget(QLabel(label)); pg.addWidget(w)
        self.btn_detect = QPushButton("检测坏点")
        self.btn_detect.clicked.connect(self.start_detection)
        pg.addWidget(self.btn_detect)
        rv.addWidget(param_box)

        show_box = QGroupBox("显示")
        sg = QHBoxLayout(show_box)
        self.chk_objects = QCheckBox("固定物体框")
        self.chk_highlights = QCheckBox("移动高光框")
        self.chk_objects.setChecked(True)
        self.chk_highlights.setChecked(True)
        self.chk_objects.stateChanged.connect(self.refresh_view)
        self.chk_highlights.stateChanged.connect(self.refresh_view)
        sg.addWidget(self.chk_objects); sg.addWidget(self.chk_highlights)
        self.btn_pick = QPushButton("补点模式: 关")
        self.btn_pick.setCheckable(True)
        self.btn_pick.toggled.connect(self.on_pick_toggled)
        sg.addWidget(self.btn_pick)
        rv.addWidget(show_box)

        self.candidate_table = QTableWidget(0, 7)
        self.candidate_table.setHorizontalHeaderLabels(
            ["x", "y", "类型", "状态", "支持帧", "占比", "不明显时段(帧)"]
        )
        self.candidate_table.setSelectionBehavior(QTableWidget.SelectionBehavior.SelectRows)
        self.candidate_table.setEditTriggers(QTableWidget.EditTrigger.NoEditTriggers)
        self.candidate_table.itemSelectionChanged.connect(self.on_candidate_selected)
        self.candidate_table.setMinimumHeight(180)
        rv.addWidget(QLabel("候选坏点 (双击行放大检查):"))
        rv.addWidget(self.candidate_table)
        self.candidate_table.cellDoubleClicked.connect(self.on_candidate_double_clicked)

        mini = QHBoxLayout()
        self.object_list = QListWidget()
        self.highlight_list = QListWidget()
        self.highlight_list.itemClicked.connect(self.on_highlight_clicked)
        mini.addWidget(QLabel("固定物体 (不擦)"))
        mini.addWidget(self.object_list)
        mini.addWidget(QLabel("移动高光 (不擦)"))
        mini.addWidget(self.highlight_list)
        rv.addLayout(mini)

        inspect_box = QGroupBox("邻近帧放大检查")
        ib = QVBoxLayout(inspect_box)
        self.zoom_labels = [QLabel() for _ in range(3)]
        zoom_row = QHBoxLayout()
        for lab in self.zoom_labels:
            lab.setAlignment(Qt.AlignmentFlag.AlignCenter)
            lab.setStyleSheet("background:#111; min-width:150px; min-height:150px;")
            zoom_row.addWidget(lab)
        ib.addLayout(zoom_row)
        self.zoom_title = QLabel("在候选表选择一个点")
        ib.addWidget(self.zoom_title)
        btn_row = QHBoxLayout()
        self.btn_confirm = QPushButton("✔ 确认修复")
        self.btn_reject = QPushButton("✘ 否决误报")
        self.btn_manual = QPushButton("＋ 手动补点")
        self.btn_remove = QPushButton("删除该点")
        self.btn_confirm.clicked.connect(lambda: self.set_status("confirmed"))
        self.btn_reject.clicked.connect(lambda: self.set_status("rejected"))
        self.btn_manual.clicked.connect(self.add_manual_at_selected)
        self.btn_remove.clicked.connect(self.remove_selected)
        for b in (self.btn_confirm, self.btn_reject, self.btn_manual, self.btn_remove):
            btn_row.addWidget(b)
        ib.addLayout(btn_row)
        rv.addWidget(inspect_box)

        io_row = QHBoxLayout()
        self.btn_save = QPushButton("保存工程")
        self.btn_load = QPushButton("打开工程")
        self.btn_export = QPushButton("导出修复视频…")
        self.btn_save.clicked.connect(self.save_project)
        self.btn_load.clicked.connect(self.load_project)
        self.btn_export.clicked.connect(self.export_video)
        io_row.addWidget(self.btn_save); io_row.addWidget(self.btn_load)
        io_row.addStretch(1); io_row.addWidget(self.btn_export)
        rv.addLayout(io_row)

        splitter.addWidget(left)
        splitter.addWidget(right)
        splitter.setSizes([760, 620])
        self.setCentralWidget(splitter)
        self._set_controls_enabled(False)

    def _build_menu(self):
        m_file = self.menuBar().addMenu("文件")
        act_open = QAction("打开视频…", self)
        act_open.triggered.connect(self.open_video)
        act_sample = QAction("生成验证样片…", self)
        act_sample.triggered.connect(self.generate_sample)
        act_save = QAction("保存工程…", self)
        act_save.triggered.connect(self.save_project)
        act_load = QAction("打开工程…", self)
        act_load.triggered.connect(self.load_project)
        m_file.addActions([act_open, act_sample, act_save, act_load])
        m_file.addSeparator()
        act_quit = QAction("退出", self)
        act_quit.triggered.connect(self.close)
        m_file.addAction(act_quit)

    def _set_controls_enabled(self, on: bool):
        for w in (self.btn_detect, self.btn_export, self.btn_save, self.btn_pick,
                  self.btn_confirm, self.btn_reject, self.btn_manual, self.btn_remove,
                  self.frame_spin):
            w.setEnabled(on)

    # ------------------------------------------------------------ 视频装载
    def open_video(self, path: str | None = None):
        if path is None:
            path, _ = QFileDialog.getOpenFileName(
                self, "打开视频", "", "视频 (*.mp4 *.mov *.mkv *.avi *.m4v);;所有文件 (*)"
            )
        if not path:
            return
        try:
            self.meta = probe(path)
        except Exception as exc:  # noqa: BLE001
            QMessageBox.critical(self, "打不开", str(exc))
            return
        self.table = DefectTable(
            source_path=path, width=self.meta.width, height=self.meta.height,
            frame_count=self.meta.frame_count, fps=self.meta.fps,
        )
        self._project_path = None
        self._frame_cache.clear()
        self._infos = None
        self.frame_spin.blockSignals(True)
        self.frame_spin.setMaximum(max(0, self.meta.frame_count - 1))
        self.frame_spin.blockSignals(False)
        self.current_frame = 0
        self.frame_spin.setValue(0)
        self._set_controls_enabled(True)
        self.refresh_tables()
        self.refresh_view()
        self.statusBar().showMessage(
            f"{Path(path).name}  {self.meta.width}x{self.meta.height} "
            f"{self.meta.fps:.2f}fps  {self.meta.frame_count}帧  "
            f"音轨: {'有(' + self.meta.audio_codec + ')' if self.meta.has_audio else '无'}"
        )

    def generate_sample(self):
        path, _ = QFileDialog.getSaveFileName(self, "样片输出", "sample_badpixel.mp4", "MP4 (*.mp4)")
        if not path:
            return
        worker = LoadSampleWorker(path)
        worker.finished_ok.connect(lambda p, spec: self._on_sample_ready(p, spec))
        worker.failed.connect(lambda e: QMessageBox.critical(self, "样片生成失败", e))
        self._track_worker(worker)

    def _on_sample_ready(self, path: str, spec):
        self.statusBar().showMessage(
            f"样片已生成: {len(spec.defects)} 个真值坏点, 音轨={'有' if spec.has_audio else '无'}"
        )
        self.open_video(path)

    # ------------------------------------------------------------ 帧读取
    def _last_frame(self) -> int:
        return max(0, (self.meta.frame_count - 1) if self.meta else 0)

    def _load_neighborhood(self, center: int) -> list[np.ndarray]:
        """读 center-1/center/center+1 三帧, 带小缓存。"""
        start = max(0, center - 1)
        if start in self._frame_cache:
            return self._frame_cache[start]
        count = min(3, self.meta.frame_count - start)
        frames = read_frames(self.table.source_path, start, count, fps=self.meta.fps)
        self._frame_cache[start] = frames
        if len(self._frame_cache) > 6:
            oldest = next(iter(self._frame_cache))
            self._frame_cache.pop(oldest)
        return frames

    def _frame_at(self, index: int) -> np.ndarray:
        start = max(0, index - 1)
        frames = self._load_neighborhood(start)
        return frames[index - start]

    def goto_frame(self, index: int):
        if not self.meta:
            return
        index = max(0, min(self._last_frame(), int(index)))
        self.current_frame = index
        if self.frame_spin.value() != index:
            self.frame_spin.blockSignals(True)
            self.frame_spin.setValue(index)
            self.frame_spin.blockSignals(False)
        t = index / self.meta.fps if self.meta.fps else 0
        self.time_label.setText(f"{t:6.2f}s / {self.meta.duration:6.2f}s")
        self.refresh_view()
        self.refresh_zoom()

    def on_mode_changed(self, mode: str):
        self.view_mode = mode
        self.refresh_view()

    # ------------------------------------------------------------ 渲染
    def refresh_view(self):
        if not self.table:
            return
        frame = self._frame_at(self.current_frame)
        if self.view_mode == MODE_RAW:
            shown = frame
        elif self.view_mode == MODE_MARKED:
            shown = overlay_markers(
                frame, self.table,
                show_objects=self.chk_objects.isChecked(),
                show_highlights=self.chk_highlights.isChecked(),
            )
        elif self.view_mode == MODE_REPAIRED:
            shown, self._infos = repair_frame(frame, self.table)
        else:
            fixed, self._infos = repair_frame(frame, self.table)
            mask = np.zeros(frame.shape[:2], np.uint8)
            for d in self.table.target_points():
                mask[d.y, d.x] = 1
            shown = diff_visual(frame, fixed, mask)
        self.view.show_frame(shown)

    def refresh_zoom(self, point: tuple[int, int] | None = None):
        if point is None:
            point = self._selected_point()
        if point is None or not self.meta:
            for lab, title in zip(self.zoom_labels, ("前一帧", "当前帧", "后一帧")):
                lab.setText(title)
            self.zoom_title.setText("在候选表选择一个点")
            return
        x, y = point
        start = max(0, self.current_frame - 1)
        frames = self._load_neighborhood(start)
        radius = 8
        for i, lab in enumerate(self.zoom_labels):
            frame_idx = start + i
            if frame_idx >= self.meta.frame_count or i >= len(frames):
                lab.clear()
                continue
            f = frames[i]
            x0, y0 = max(0, x - radius), max(0, y - radius)
            x1, y1 = min(self.meta.width, x + radius + 1), min(self.meta.height, y + radius + 1)
            crop = f[y0:y1, x0:x1]
            zoom = cv2.resize(crop, (170, 170), interpolation=cv2.INTER_NEAREST)
            cv2.drawMarker(zoom, (int((x - x0) * 170 / (x1 - x0)),
                                  int((y - y0) * 170 / (y1 - y0))),
                           (0, 0, 255), cv2.MARKER_TILTED_CROSS, 12, 1)
            lab.setPixmap(bgr_to_pixmap(zoom))
            lab.setToolTip(f"帧 {frame_idx}")
        d = self.table.get(x, y)
        if d:
            seg = "; ".join(f"{a}-{b}" for a, b in d.inactive_segments) or "无"
            self.zoom_title.setText(
                f"({x},{y}) {d.kind} {d.status} | 支持 {d.support}/{d.total_frames} "
                f"({d.support_ratio:.0%}) | 平均差 {d.mean_delta:+.1f} | 不明显: {seg}"
            )
        else:
            self.zoom_title.setText(f"({x},{y}) 手动补点位置")

    # ------------------------------------------------------------ 候选表
    def refresh_tables(self):
        defects = sorted(self.table.defects.values(), key=lambda d: (d.status != "candidate", -d.score, d.y, d.x))
        self.candidate_table.setRowCount(len(defects))
        for row, d in enumerate(defects):
            seg = ";".join(f"{a}-{b}" for a, b in d.inactive_segments) or "-"
            vals = [str(d.x), str(d.y), d.kind, d.status, str(d.support),
                    f"{d.support_ratio:.0%}", seg]
            for col, v in enumerate(vals):
                item = QTableWidgetItem(v)
                if col == 3:
                    item.setForeground(Qt.GlobalColor.darkGreen if d.status in ("confirmed", "manual")
                                       else Qt.GlobalColor.gray if d.status == "rejected"
                                       else Qt.GlobalColor.darkYellow)
                self.candidate_table.setItem(row, col, item)
        self.object_list.clear()
        for obj in self.table.objects:
            self.object_list.addItem(
                f"{obj['kind']} 面积{obj['area']} bbox{obj['bbox']} 支持{obj['support_ratio']:.0%}"
            )
        self.highlight_list.clear()
        for ev in self.table.highlights:
            self.highlight_list.addItem(
                f"帧{ev['frame_start']}-{ev['frame_end']} "
                f"位置({ev['centroid'][0]:.0f},{ev['centroid'][1]:.0f}) 差{ev['max_delta']:.0f}"
            )

    def _selected_point(self) -> tuple[int, int] | None:
        rows = self.candidate_table.selectionModel().selectedRows()
        if not rows:
            return None
        r = rows[0].row()
        return int(self.candidate_table.item(r, 0).text()), int(self.candidate_table.item(r, 1).text())

    def on_candidate_selected(self):
        self.refresh_zoom()

    def on_candidate_double_clicked(self, row: int, _col: int):
        x = int(self.candidate_table.item(row, 0).text())
        y = int(self.candidate_table.item(row, 1).text())
        self.refresh_zoom((x, y))

    def on_highlight_clicked(self, item):
        row = self.highlight_list.row(item)
        ev = self.table.highlights[row]
        self.goto_frame(ev["frame_start"])

    # ------------------------------------------------------------ 人工裁决
    def set_status(self, status: str):
        point = self._selected_point()
        if not point:
            QMessageBox.information(self, "提示", "先在候选表选一个点")
            return
        d = self.table.get(*point)
        if d:
            d.status = status
            self._infos = None
            self.refresh_tables()
            self.refresh_view()
            self.refresh_zoom()

    def remove_selected(self):
        point = self._selected_point()
        if point:
            self.table.remove(*point)
            self._infos = None
            self.refresh_tables()
            self.refresh_view()
            self.refresh_zoom()

    def add_manual_at_selected(self):
        point = self._selected_point()
        if not point:
            QMessageBox.information(self, "提示", "先在候选表选一个点, 或打开补点模式在画面上点")
            return
        self._upsert_manual(*point)

    def on_pick_toggled(self, on: bool):
        self.pick_mode = on
        self.view.set_pick_mode(on)
        self.btn_pick.setText("补点模式: 开 (画面点击)" if on else "补点模式: 关")

    def on_pixel_clicked(self, x: int, y: int):
        if not self.pick_mode:
            return
        self._upsert_manual(x, y)

    def _upsert_manual(self, x: int, y: int):
        existing = self.table.get(x, y)
        if existing:
            existing.status = "manual"
        else:
            self.table.add(PixelDefect(
                x=x, y=y, kind="unknown", status="manual",
                total_frames=self.meta.frame_count, note="手动补点",
            ))
        self._infos = None
        self.refresh_tables()
        self.refresh_view()
        self.refresh_zoom((x, y))
        self.statusBar().showMessage(f"已补点 ({x},{y})", 3000)

    # ------------------------------------------------------------ 检测
    def start_detection(self):
        if not self.table:
            return
        params = DetectParams(
            sample_step=self.spin_step.value(),
            contrast_delta=self.spin_delta.value(),
            support_ratio_min=self.spin_support.value(),
            max_component_area=self.spin_area.value(),
        )
        self.btn_detect.setEnabled(False)
        worker = DetectWorker(self.table.source_path, params)
        worker.progress.connect(lambda p, m: self.statusBar().showMessage(f"{m}  {p:.0%}"))
        worker.finished_ok.connect(self._on_detect_done)
        worker.failed.connect(self._on_detect_failed)
        self._track_worker(worker)

    def _track_worker(self, worker):
        self._workers.append(worker)
        worker.finished_ok.connect(lambda *a: self._drop_worker(worker))
        worker.failed.connect(lambda *a: self._drop_worker(worker))
        worker.start()

    def _drop_worker(self, worker):
        if worker in self._workers:
            self._workers.remove(worker)
        self.btn_detect.setEnabled(True)

    def _on_detect_done(self, defects, objects, highlights, meta, indices):
        # 保留人工裁决: 已存在的点沿用旧 status/note
        old = {k: d for k, d in self.table.defects.items()}
        for d in defects:
            prev = old.get(d.key)
            if prev is not None:
                d.status = prev.status
                d.note = prev.note or d.note
        self.table.defects = {d.key: d for d in defects}
        # 手动补点若不在新结果里, 保留
        for k, d in old.items():
            if k not in self.table.defects and d.status == "manual":
                self.table.defects[k] = d
        self.table.objects = objects
        self.table.highlights = highlights
        self.table.params = {
            "sample_step": self.spin_step.value(), "contrast_delta": self.spin_delta.value(),
            "support_ratio_min": self.spin_support.value(), "max_component_area": self.spin_area.value(),
        }
        self._infos = None
        self.refresh_tables()
        self.refresh_view()
        n_cand = len(self.table.defects)
        self.statusBar().showMessage(
            f"检测完成: {n_cand} 个候选点, {len(objects)} 个固定物体, {len(highlights)} 个移动高光事件"
        )

    def _on_detect_failed(self, msg):
        self.btn_detect.setEnabled(True)
        QMessageBox.critical(self, "检测失败", msg)

    # ------------------------------------------------------------ 工程/导出
    def save_project(self):
        if not self.table:
            return
        path, _ = QFileDialog.getSaveFileName(self, "保存工程", "badpixel_project.json", "JSON (*.json)")
        if not path:
            return
        self.table.save(path)
        self._project_path = path
        self.statusBar().showMessage(f"工程已保存: {path}", 3000)

    def load_project(self, path: str | None = None):
        if path is None:
            path, _ = QFileDialog.getOpenFileName(self, "打开工程", "", "JSON (*.json)")
        if not path:
            return
        try:
            table = DefectTable.load(path)
        except Exception as exc:  # noqa: BLE001
            QMessageBox.critical(self, "工程损坏", str(exc))
            return
        if not Path(table.source_path).exists():
            QMessageBox.warning(self, "源视频缺失", f"找不到 {table.source_path}")
        self.table = table
        self._project_path = path
        self._frame_cache.clear()
        self._infos = None
        try:
            self.meta = probe(table.source_path)
        except Exception:
            self.meta = VideoMeta(table.source_path, table.width, table.height,
                                  table.fps, table.frame_count, 0, False, "")
        self.frame_spin.blockSignals(True)
        self.frame_spin.setMaximum(max(0, table.frame_count - 1))
        self.frame_spin.blockSignals(False)
        self._set_controls_enabled(True)
        self.goto_frame(0)
        self.refresh_tables()

    def export_video(self):
        if not self.table or not self.table.target_points():
            QMessageBox.information(self, "没有修复点", "先确认或手动补至少一个点")
            return
        default = str(Path(self.table.source_path).with_name(
            Path(self.table.source_path).stem + "_fixed.mp4"))
        path, _ = QFileDialog.getSaveFileName(
            self, "导出", default,
            "MP4 H.264 通用格式 (*.mp4);;MKV FFV1 无损中间片 (*.mkv)"
        )
        if not path:
            return
        self.btn_export.setEnabled(False)
        worker = ExportWorker(self.table, path)
        worker.progress.connect(lambda p, m: self.statusBar().showMessage(f"{m}  {p:.0%}"))
        worker.finished_ok.connect(self._on_export_done)
        worker.failed.connect(self._on_export_failed)
        self._track_worker(worker)

    def _on_export_done(self, path):
        self.btn_export.setEnabled(True)
        QMessageBox.information(self, "导出完成", f"已写出: {path}")
        self.statusBar().showMessage(f"导出完成: {path}", 5000)

    def _on_export_failed(self, msg):
        self.btn_export.setEnabled(True)
        QMessageBox.critical(self, "导出失败", msg)


def main():
    import sys
    app = QApplication(sys.argv)
    win = MainWindow()
    win.show()
    sys.exit(app.exec())


if __name__ == "__main__":
    main()
