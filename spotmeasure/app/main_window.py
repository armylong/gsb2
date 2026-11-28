"""主窗口：图像、ROI 列表、三联图与读数面板的总装。"""

from __future__ import annotations

import uuid

import numpy as np
from PySide6.QtCore import Qt
from PySide6.QtWidgets import (
    QCheckBox,
    QFileDialog,
    QHBoxLayout,
    QLabel,
    QListWidget,
    QListWidgetItem,
    QMainWindow,
    QMessageBox,
    QPushButton,
    QSplitter,
    QStatusBar,
    QToolBar,
    QVBoxLayout,
    QWidget,
)

from ..imaging import load_grayscale
from ..labels import RECOMMENDATION_TEXT
from ..models import FitSettings, GenConfig, RegionRecord, Roi
from ..persistence import (
    Project,
    export_annotated,
    load_project,
    save_project,
)
from ..synthetic import generate_image
from .canvas import ImageCanvas
from .generate_dialog import GenerateDialog
from .results_panel import ResultsPanel
from .triptych import Triptych
from .worker import FitWorker


class MainWindow(QMainWindow):
    def __init__(self):
        super().__init__()
        self.setWindowTitle("spotmeasure — 灰度光点局部测量")
        self.resize(1280, 860)

        self._image: np.ndarray | None = None
        self._regions: dict[str, RegionRecord] = {}
        self._selected_id: str | None = None
        self._gen_config: GenConfig | None = None
        self._source_path: str | None = None
        self._project_path: str | None = None
        self._flip_x = False
        self._flip_y = False
        self._redraw_id: str | None = None

        self.worker = FitWorker()
        self.worker.finished.connect(self._on_fit_done)
        self.worker.failed.connect(self._on_fit_failed)

        self._build_toolbar()
        self._build_central()
        self.setStatusBar(QStatusBar())
        self.statusBar().showMessage("就绪：生成样例或打开灰度图，然后在图上拖拽框选分析区")

    # --- 界面搭建 ---------------------------------------------------------

    def _build_toolbar(self):
        bar = QToolBar("主工具栏")
        bar.setMovable(False)
        self.addToolBar(bar)
        for text, slot in (
            ("打开灰度图…", self._open_image),
            ("生成/编辑合成图…", self._open_generator),
            ("保存工程…", self._save_project),
            ("打开工程…", self._open_project),
            ("导出标注图…", self._export),
        ):
            btn = QPushButton(text)
            btn.clicked.connect(slot)
            bar.addWidget(btn)
        bar.addSeparator()
        self._flip_x_cb = QCheckBox("水平翻转视图")
        self._flip_y_cb = QCheckBox("垂直翻转视图")
        self._flip_x_cb.toggled.connect(self._on_flip)
        self._flip_y_cb.toggled.connect(self._on_flip)
        bar.addWidget(self._flip_x_cb)
        bar.addWidget(self._flip_y_cb)
        bar.addSeparator()
        self._redraw_btn = QPushButton("调整分析区（重画当前框）")
        self._redraw_btn.setCheckable(True)
        self._redraw_btn.toggled.connect(self._on_redraw_toggle)
        bar.addWidget(self._redraw_btn)

    def _build_central(self):
        splitter = QSplitter(Qt.Orientation.Horizontal)

        left = QWidget()
        left_layout = QVBoxLayout(left)
        left_layout.setContentsMargins(2, 2, 2, 2)
        self.canvas = ImageCanvas()
        self.canvas.roiDrawn.connect(self._on_roi_drawn)
        self.canvas.roiSelected.connect(self._select_region)
        self.triptych = Triptych()
        left_layout.addWidget(self.canvas, stretch=3)
        left_layout.addWidget(self.triptych, stretch=2)
        splitter.addWidget(left)

        right = QWidget()
        right_layout = QVBoxLayout(right)
        right_layout.setContentsMargins(2, 2, 2, 2)
        right_layout.addWidget(QLabel("分析区列表（点击选中）"))
        self.region_list = QListWidget()
        self.region_list.currentItemChanged.connect(self._on_list_changed)
        right_layout.addWidget(self.region_list, stretch=1)

        list_btns = QHBoxLayout()
        refit_btn = QPushButton("全部重算")
        del_btn = QPushButton("删除选中区")
        refit_btn.clicked.connect(self._refit_all)
        del_btn.clicked.connect(self._delete_selected)
        list_btns.addWidget(refit_btn)
        list_btns.addWidget(del_btn)
        right_layout.addLayout(list_btns)

        self.panel = ResultsPanel()
        self.panel.settingsApplied.connect(self._apply_settings)
        self.panel.refitRequested.connect(lambda rid: self._refit(rid))
        right_layout.addWidget(self.panel, stretch=2)
        splitter.addWidget(right)
        splitter.setStretchFactor(0, 3)
        splitter.setStretchFactor(1, 2)
        self.setCentralWidget(splitter)

    # --- 图像载入 ---------------------------------------------------------

    def _open_image(self):
        path, _ = QFileDialog.getOpenFileName(
            self, "打开灰度图", "", "图像 (*.png *.tif *.tiff *.bmp *.jpg *.jpeg *.pgm)"
        )
        if not path:
            return
        try:
            image = load_grayscale(path)
        except ValueError as exc:
            QMessageBox.warning(self, "打开失败", str(exc))
            return
        self._reset_workspace()
        self._image = image
        self._source_path = path
        self._gen_config = None
        self.canvas.set_image(image)
        self.statusBar().showMessage(
            f"已载入 {path}，{image.shape[1]}×{image.shape[0]}，dtype={image.dtype}"
        )

    def _open_generator(self):
        dlg = GenerateDialog(self, self._gen_config)
        if not dlg.exec():
            return
        cfg = dlg.get_config()
        self._reset_workspace()
        self._gen_config = cfg
        self._source_path = None
        self._image = generate_image(cfg)
        self.canvas.set_image(self._image)
        self.statusBar().showMessage(
            f"已生成合成图 {cfg.width}×{cfg.height}，含 {len(cfg.spots)} 个内置光点"
        )

    def _reset_workspace(self):
        self._regions.clear()
        self._selected_id = None
        self.region_list.clear()
        self.canvas.clear_regions()
        self.triptych.clear()
        self.panel.show_record(None)

    # --- ROI 与列表 -------------------------------------------------------

    def _on_roi_drawn(self, roi: Roi):
        if self._image is None:
            return
        if self._redraw_id and self._redraw_id in self._regions:
            rec = self._regions[self._redraw_id]
            rec.roi = roi
            rec.stale = True
            self._refresh_region_item(rec)
            self.canvas.update_region(rec, selected=True)
            self._redraw_btn.setChecked(False)
            self.statusBar().showMessage(f"{rec.name} 分析区已更新，结果标记为待重算")
            return
        idx = len(self._regions) + 1
        rec = RegionRecord(
            region_id=uuid.uuid4().hex[:8],
            name=f"区域{idx}",
            roi=roi,
            settings=FitSettings(
                saturation_level=self._default_saturation(),
            ),
        )
        self._regions[rec.region_id] = rec
        item = QListWidgetItem(rec.name)
        item.setData(Qt.ItemDataRole.UserRole, rec.region_id)
        self.region_list.addItem(item)
        self.region_list.setCurrentItem(item)
        self.canvas.update_region(rec, selected=True)
        self._refit(rec.region_id)

    def _default_saturation(self) -> float | None:
        if self._image is None or not np.issubdtype(self._image.dtype, np.integer):
            return None
        return float(np.iinfo(self._image.dtype).max)

    def _on_list_changed(self, current, _previous):
        rid = current.data(Qt.ItemDataRole.UserRole) if current else None
        self._select_region(rid)

    def _select_region(self, rid: str | None):
        self._selected_id = rid
        for rec_id, rec in self._regions.items():
            self.canvas.update_region(rec, selected=(rec_id == rid))
        rec = self._regions.get(rid) if rid else None
        self.panel.show_record(rec)
        if rec is not None and rec.result is not None:
            self.triptych.show_region(self._image, rec.result)
        else:
            self.triptych.clear()

    def _refresh_region_item(self, rec: RegionRecord):
        for i in range(self.region_list.count()):
            item = self.region_list.item(i)
            if item.data(Qt.ItemDataRole.UserRole) == rec.region_id:
                suffix = "（待重算）" if rec.stale else ""
                if rec.result and not rec.stale:
                    suffix = f"：{RECOMMENDATION_TEXT.get(rec.result.recommendation, '')}"
                item.setText(rec.name + suffix)

    def _delete_selected(self):
        if not self._selected_id:
            return
        rid = self._selected_id
        self.canvas.remove_region(rid)
        self._regions.pop(rid, None)
        for i in range(self.region_list.count()):
            if self.region_list.item(i).data(Qt.ItemDataRole.UserRole) == rid:
                self.region_list.takeItem(i)
                break
        self._selected_id = None

    def _on_redraw_toggle(self, on: bool):
        self._redraw_id = self._selected_id if on else None
        self.canvas.set_redraw_mode(on and self._redraw_id is not None)
        if on and not self._redraw_id:
            self.statusBar().showMessage("请先在列表中选中一个分析区")
            self._redraw_btn.setChecked(False)

    # --- 拟合调度 ---------------------------------------------------------

    def _refit(self, rid: str):
        rec = self._regions.get(rid)
        if rec is None or self._image is None:
            return
        self.statusBar().showMessage(f"正在拟合 {rec.name} …")
        self.worker.requested.emit(rid, self._image, rec.roi, rec.settings)

    def _refit_all(self):
        for rid in self._regions:
            self._refit(rid)

    def _apply_settings(self, rid: str, settings: FitSettings):
        rec = self._regions.get(rid)
        if rec is None:
            return
        rec.settings = settings
        rec.stale = True
        self._refresh_region_item(rec)
        self._refit(rid)

    def _on_fit_done(self, rid: str, result):
        rec = self._regions.get(rid)
        if rec is None:
            return
        rec.result = result
        rec.stale = False
        self._refresh_region_item(rec)
        self.canvas.update_region(rec, selected=(rid == self._selected_id))
        if rid == self._selected_id:
            self.panel.show_record(rec)
            self.triptych.show_region(self._image, result)
        self.statusBar().showMessage(f"{rec.name} 拟合完成：{result.recommendation}")

    def _on_fit_failed(self, rid: str, tb: str):
        rec = self._regions.get(rid)
        name = rec.name if rec else rid
        self.statusBar().showMessage(f"{name} 拟合异常，详见日志")
        print(tb)

    # --- 翻转 -------------------------------------------------------------

    def _on_flip(self):
        self._flip_x = self._flip_x_cb.isChecked()
        self._flip_y = self._flip_y_cb.isChecked()
        self.canvas.set_flip(self._flip_x, self._flip_y)
        self.statusBar().showMessage("视图已翻转；所有读数仍使用原图坐标")

    # --- 工程存取与导出 ---------------------------------------------------

    def _current_project(self) -> Project:
        return Project(
            source_path=self._source_path,
            gen_config=self._gen_config,
            image=self._image if self._image is not None else np.zeros((1, 1), np.uint8),
            regions=list(self._regions.values()),
            display_flip_x=self._flip_x,
            display_flip_y=self._flip_y,
        )

    def _save_project(self):
        if self._image is None:
            QMessageBox.information(self, "提示", "还没有图像可保存")
            return
        path, _ = QFileDialog.getSaveFileName(self, "保存工程", "spotmeasure_project.json", "JSON (*.json)")
        if not path:
            return
        try:
            save_project(path, self._current_project())
        except OSError as exc:
            QMessageBox.warning(self, "保存失败", str(exc))
            return
        self._project_path = path
        self.statusBar().showMessage(f"工程已保存：{path}")

    def _open_project(self):
        path, _ = QFileDialog.getOpenFileName(self, "打开工程", "", "JSON (*.json)")
        if not path:
            return
        try:
            data = load_project(path)
        except (OSError, ValueError, KeyError) as exc:
            QMessageBox.warning(self, "打开失败", str(exc))
            return
        if data["gen_config"] is not None:
            self._reset_workspace()
            self._gen_config = data["gen_config"]
            self._image = generate_image(self._gen_config)
            self._source_path = None
        elif data["source_path"]:
            try:
                image = load_grayscale(data["source_path"])
            except ValueError as exc:
                QMessageBox.warning(self, "图像载入失败", f"{exc}\n工程参数仍可查看")
                return
            self._reset_workspace()
            self._image = image
            self._source_path = data["source_path"]
        else:
            QMessageBox.warning(self, "打开失败", "工程缺少可恢复的图像来源")
            return

        self.canvas.set_image(self._image)
        for rec in data["regions"]:
            self._regions[rec.region_id] = rec
            item = QListWidgetItem(rec.name)
            item.setData(Qt.ItemDataRole.UserRole, rec.region_id)
            self.region_list.addItem(item)
            self.canvas.update_region(rec)
        self._flip_x_cb.setChecked(data.get("display_flip_x", False))
        self._flip_y_cb.setChecked(data.get("display_flip_y", False))
        self._project_path = path
        self.statusBar().showMessage(f"工程已打开：{path}（{len(self._regions)} 个分析区）")

    def _export(self):
        if self._image is None or not self._regions:
            QMessageBox.information(self, "提示", "请先载入图像并建立至少一个分析区")
            return
        path, _ = QFileDialog.getSaveFileName(self, "导出标注图", "annotated.png", "PNG (*.png)")
        if not path:
            return
        try:
            export_annotated(path, self._image, list(self._regions.values()))
        except RuntimeError as exc:
            QMessageBox.warning(self, "导出失败", str(exc))
            return
        self.statusBar().showMessage(f"标注图已导出：{path}")

    def closeEvent(self, event):
        self.worker.shutdown()
        super().closeEvent(event)
