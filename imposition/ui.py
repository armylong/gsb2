"""PySide6 主界面：双面拼版校样页。"""

from __future__ import annotations

import io
from pathlib import Path

from PIL import Image
from PySide6.QtCore import Qt, QTimer
from PySide6.QtGui import QImage, QPixmap
from PySide6.QtWidgets import (
    QApplication, QCheckBox, QDoubleSpinBox, QFileDialog, QFormLayout, QFrame,
    QGroupBox, QHBoxLayout, QLabel, QMainWindow, QMessageBox, QPushButton,
    QRadioButton, QScrollArea, QSpinBox, QSplitter, QTableWidget,
    QTableWidgetItem, QVBoxLayout, QWidget,
)

from .cards import load_folder, validate_all
from .composer import ComposeOptions, compose_page, export_png
from .graphics_view import ProofView
from .layout import back_placements, front_placements, mirror_point
from .model import CardRecord, FlipMode, PageSpec
from .sample import generate_sample
from .units import mm_to_px
from .verifier import format_report, verify_export


def pil_to_qpixmap(img: Image.Image) -> QPixmap:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    qimg = QImage.fromData(buf.getvalue(), "PNG")
    return QPixmap.fromImage(qimg)


class MainWindow(QMainWindow):
    def __init__(self):
        super().__init__()
        self.setWindowTitle("双面拼版校样页")
        self.resize(1500, 950)

        self.records: list[CardRecord] = []
        self.folder: Path | None = None
        self.trace_points: dict[str, tuple[float, float]] = {}
        self._rebuild_timer = QTimer(self)
        self._rebuild_timer.setSingleShot(True)
        self._rebuild_timer.timeout.connect(self.rebuild)
        self._front_img: Image.Image | None = None
        self._back_img: Image.Image | None = None

        self._build_ui()
        self._load_builtin_sample()

    # ------------------------------------------------------------------ UI
    def _spin(self, value: float, lo: float, hi: float, step: float = 0.5,
              suffix: str = " mm", decimals: int = 2) -> QDoubleSpinBox:
        s = QDoubleSpinBox()
        s.setRange(lo, hi)
        s.setSingleStep(step)
        s.setDecimals(decimals)
        s.setValue(value)
        s.setSuffix(suffix)
        s.valueChanged.connect(self._schedule_rebuild)
        return s

    def _build_ui(self) -> None:
        central = QWidget()
        self.setCentralWidget(central)
        root = QHBoxLayout(central)

        # ---- 左控制面板 ----
        left = QWidget()
        left.setFixedWidth(330)
        panel = QVBoxLayout(left)
        panel.setAlignment(Qt.AlignTop)

        # 文件
        grp_file = QGroupBox("1. 载入卡片")
        f = QVBoxLayout(grp_file)
        self.lbl_folder = QLabel("未载入")
        self.lbl_folder.setWordWrap(True)
        btn_load = QPushButton("载入文件夹（成对 *_front/*_back PNG）")
        btn_load.clicked.connect(self.choose_folder)
        btn_sample = QPushButton("载入内置不对称双面例（8 张，含 3 个缺陷）")
        btn_sample.clicked.connect(self._load_builtin_sample)
        f.addWidget(self.lbl_folder)
        f.addWidget(btn_load)
        f.addWidget(btn_sample)
        panel.addWidget(grp_file)

        # 页面规格
        grp_page = QGroupBox("2. 页面 / 卡片规格（毫米）")
        form = QFormLayout(grp_page)
        self.spn_page_w = self._spin(297, 20, 2000)
        self.spn_page_h = self._spin(210, 20, 2000)
        self.spn_margin = self._spin(8, 0, 200)
        self.spn_gap = self._spin(4, 0, 100)
        self.spn_trim_w = self._spin(85, 10, 1000)
        self.spn_trim_h = self._spin(54, 10, 1000)
        self.spn_bleed = self._spin(3, 0, 50)
        self.spn_dpi = QSpinBox()
        self.spn_dpi.setRange(72, 1200)
        self.spn_dpi.setValue(300)
        self.spn_dpi.setSuffix(" DPI")
        self.spn_dpi.valueChanged.connect(self._schedule_rebuild)
        self.chk_autofit = QCheckBox("自动算行列（取消后手动指定）")
        self.chk_autofit.setChecked(True)
        self.chk_autofit.toggled.connect(self._on_autofit_toggle)
        self.spn_cols = QSpinBox(); self.spn_cols.setRange(1, 20); self.spn_cols.setValue(3)
        self.spn_rows = QSpinBox(); self.spn_rows.setRange(1, 20); self.spn_rows.setValue(3)
        self.spn_cols.setEnabled(False); self.spn_rows.setEnabled(False)
        self.spn_cols.valueChanged.connect(self._schedule_rebuild)
        self.spn_rows.valueChanged.connect(self._schedule_rebuild)
        for w in (self.spn_cols, self.spn_rows):
            w.setSuffix(" 个")
        form.addRow("页宽", self.spn_page_w)
        form.addRow("页高", self.spn_page_h)
        form.addRow("四周留边", self.spn_margin)
        form.addRow("裁切间距", self.spn_gap)
        form.addRow("卡片成品宽", self.spn_trim_w)
        form.addRow("卡片成品高", self.spn_trim_h)
        form.addRow("出血宽度", self.spn_bleed)
        form.addRow("像素密度", self.spn_dpi)
        form.addRow(self.chk_autofit)
        form.addRow("列数", self.spn_cols)
        form.addRow("行数", self.spn_rows)
        panel.addWidget(grp_page)

        # 翻法 / 微调
        grp_flip = QGroupBox("3. 翻纸方式与整页微调")
        fl = QVBoxLayout(grp_flip)
        self.rad_long = QRadioButton(FlipMode.LONG_EDGE.label)
        self.rad_short = QRadioButton(FlipMode.SHORT_EDGE.label)
        self.rad_long.setChecked(True)
        self.rad_long.toggled.connect(self.rebuild)
        fl.addWidget(self.rad_long); fl.addWidget(self.rad_short)
        nudge_row = QFormLayout()
        self.spn_nudge_x = self._spin(0, -50, 50, 0.1)
        self.spn_nudge_y = self._spin(0, -50, 50, 0.1)
        nudge_row.addRow("背面 dx", self.spn_nudge_x)
        nudge_row.addRow("背面 dy", self.spn_nudge_y)
        fl.addLayout(nudge_row)
        btn_zero = QPushButton("微调归零")
        btn_zero.clicked.connect(lambda: (self.spn_nudge_x.setValue(0),
                                          self.spn_nudge_y.setValue(0)))
        fl.addWidget(btn_zero)
        panel.addWidget(grp_flip)

        # 显示选项
        grp_view = QGroupBox("4. 显示选项（不影响导出尺寸）")
        vl = QVBoxLayout(grp_view)
        self.chk_trim = QCheckBox("实际裁切线（红虚线）"); self.chk_trim.setChecked(True)
        self.chk_bleed = QCheckBox("出血框（蓝线）"); self.chk_bleed.setChecked(True)
        self.chk_reg = QCheckBox("偏移校对标"); self.chk_reg.setChecked(True)
        self.chk_labels = QCheckBox("卡号/问题标记"); self.chk_labels.setChecked(True)
        self.chk_scale = QCheckBox("10mm 比例尺"); self.chk_scale.setChecked(True)
        for c in (self.chk_trim, self.chk_bleed, self.chk_reg,
                  self.chk_labels, self.chk_scale):
            c.toggled.connect(self.rebuild)
            vl.addWidget(c)
        panel.addWidget(grp_view)

        # 预览缩放
        grp_zoom = QGroupBox("5. 预览比例")
        zl = QHBoxLayout(grp_zoom)
        btn_zoomin = QPushButton("放大")
        btn_zoomout = QPushButton("缩小")
        btn_fit = QPushButton("适应窗口")
        btn_actual = QPushButton("100%")
        for b in (btn_zoomin, btn_zoomout, btn_fit, btn_actual):
            zl.addWidget(b)
        btn_zoomin.clicked.connect(lambda: self._zoom(1.2))
        btn_zoomout.clicked.connect(lambda: self._zoom(1 / 1.2))
        btn_fit.clicked.connect(self._fit_views)
        btn_actual.clicked.connect(lambda: self._set_zoom(1.0))
        panel.addWidget(grp_zoom)

        # 导出/校验
        grp_out = QGroupBox("6. 导出与回读验收")
        ol = QVBoxLayout(grp_out)
        btn_export = QPushButton("分别导出两面 PNG…")
        btn_export.clicked.connect(self.export_pages)
        btn_verify = QPushButton("回读导出页并验四角/卡号…")
        btn_verify.clicked.connect(self.verify_dialog)
        btn_clear_trace = QPushButton("清除同点追踪标记")
        btn_clear_trace.clicked.connect(self._clear_trace)
        ol.addWidget(btn_export); ol.addWidget(btn_verify)
        ol.addWidget(btn_clear_trace)
        panel.addWidget(grp_out)
        panel.addStretch(1)

        scroll = QScrollArea()
        scroll.setWidget(left)
        scroll.setWidgetResizable(True)
        scroll.setFixedWidth(350)

        # ---- 右侧：双视图 + 信息 + 表格 ----
        right = QWidget()
        rlay = QVBoxLayout(right)
        splitter = QSplitter(Qt.Horizontal)
        self.view_front = ProofView("front")
        self.view_back = ProofView("back")
        self.view_front.point_clicked.connect(self.on_point_clicked)
        self.view_back.point_clicked.connect(self.on_point_clicked)
        for v, title in ((self.view_front, "正面（点击取点）"),
                         (self.view_back, "背面（点击取点）")):
            box = QFrame()
            bl = QVBoxLayout(box)
            bl.addWidget(QLabel(title))
            bl.addWidget(v)
            splitter.addWidget(box)
        rlay.addWidget(splitter, stretch=3)

        self.lbl_trace = QLabel("在任一视图单击，可查看纸上同一个点翻到另一面的位置；"
                                "在两面各点一次可量错位。")
        self.lbl_trace.setWordWrap(True)
        rlay.addWidget(self.lbl_trace)

        measure_row = QHBoxLayout()
        self.btn_measure = QPushButton("按两次取点量错位（并给出补偿微调）")
        self.btn_measure.clicked.connect(self.measure_misalign)
        self.btn_apply_nudge = QPushButton("应用补偿到背面微调")
        self.btn_apply_nudge.clicked.connect(self.apply_measured_nudge)
        measure_row.addWidget(self.btn_measure)
        measure_row.addWidget(self.btn_apply_nudge)
        rlay.addLayout(measure_row)

        self.table = QTableWidget(0, 5)
        self.table.setHorizontalHeaderLabels(
            ["卡号/槽位", "正面", "背面", "尺寸(px)", "问题标记"])
        self.table.horizontalHeader().setStretchLastSection(True)
        rlay.addWidget(self.table, stretch=1)

        root.addWidget(scroll)
        root.addWidget(right, stretch=1)

        self.statusBar().showMessage("就绪")
        self._last_measure: tuple[float, float] | None = None

    # ------------------------------------------------------------- 规格
    def current_spec(self) -> PageSpec:
        spec = PageSpec(
            page_w=self.spn_page_w.value(), page_h=self.spn_page_h.value(),
            margin=self.spn_margin.value(), gap=self.spn_gap.value(),
            trim_w=self.spn_trim_w.value(), trim_h=self.spn_trim_h.value(),
            bleed=self.spn_bleed.value(),
            columns=self.spn_cols.value(), rows=self.spn_rows.value(),
            dpi=self.spn_dpi.value(),
        )
        if self.chk_autofit.isChecked():
            from .layout import auto_grid
            cols, rows = auto_grid(spec)
            spec = PageSpec(**{**spec.__dict__, "columns": cols, "rows": rows})
            self.spn_cols.blockSignals(True); self.spn_rows.blockSignals(True)
            self.spn_cols.setValue(cols); self.spn_rows.setValue(rows)
            self.spn_cols.blockSignals(False); self.spn_rows.blockSignals(False)
        return spec

    def current_mode(self) -> FlipMode:
        return FlipMode.LONG_EDGE if self.rad_long.isChecked() else FlipMode.SHORT_EDGE

    def current_options(self) -> ComposeOptions:
        return ComposeOptions(
            show_trim=self.chk_trim.isChecked(),
            show_bleed_box=self.chk_bleed.isChecked(),
            show_reg_marks=self.chk_reg.isChecked(),
            show_labels=self.chk_labels.isChecked(),
            show_scale_bar=self.chk_scale.isChecked(),
        )

    def _on_autofit_toggle(self) -> None:
        on = self.chk_autofit.isChecked()
        self.spn_cols.setEnabled(not on)
        self.spn_rows.setEnabled(not on)
        self.rebuild()

    def _schedule_rebuild(self, *_args) -> None:
        self._rebuild_timer.start(120)

    # ------------------------------------------------------------- 载入
    def choose_folder(self) -> None:
        folder = QFileDialog.getExistingDirectory(self, "选择卡片文件夹")
        if folder:
            self._load_records(Path(folder))

    def _load_builtin_sample(self) -> None:
        target = Path.cwd() / "example_cards"
        generate_sample(target)
        self._load_records(target)

    def _load_records(self, folder: Path) -> None:
        self.folder = folder
        self.records = load_folder(folder)
        self.lbl_folder.setText(str(folder))
        self.trace_points.clear()
        self.rebuild()

    # ------------------------------------------------------------- 制版
    def rebuild(self) -> None:
        if not self.records:
            return
        try:
            spec = self.current_spec()
        except Exception as exc:  # 规格暂不合法时保留旧画面
            self.statusBar().showMessage(f"规格错误: {exc}")
            return
        mode = self.current_mode()
        nudge = (self.spn_nudge_x.value(), self.spn_nudge_y.value())
        validate_all(self.records, spec)

        front = front_placements(spec)
        back = back_placements(spec, front, mode, nudge[0], nudge[1])

        trace_f = self.trace_points.get("front")
        trace_b = self.trace_points.get("back")
        self._front_img = compose_page(
            spec, self.records, front, "front", mode,
            self.current_options(), (0.0, 0.0),
            trace=trace_f, trace_counterpart=trace_b)
        self._back_img = compose_page(
            spec, self.records, back, "back", mode,
            self.current_options(), nudge,
            trace=trace_b, trace_counterpart=trace_f)
        self._placements = {"front": front, "back": back}
        self._spec = spec
        self._show_image(self.view_front, self._front_img)
        self._show_image(self.view_back, self._back_img)
        self._refresh_table(spec)
        self.statusBar().showMessage(
            f"已制版：{spec.columns}列x{spec.rows}行={spec.columns * spec.rows}槽，"
            f"导出像素 {mm_to_px(spec.page_w, spec.dpi)}x"
            f"{mm_to_px(spec.page_h, spec.dpi)}，预览缩放不改打样尺寸")

    def _show_image(self, view: ProofView, img: Image.Image) -> None:
        from PySide6.QtWidgets import QGraphicsScene
        scene = QGraphicsScene()
        scene.addPixmap(pil_to_qpixmap(img))
        view.setScene(scene)

    def _refresh_table(self, spec: PageSpec) -> None:
        self.table.setRowCount(len(self.records))
        for row, rec in enumerate(self.records):
            size_txt = []
            if rec.front_size:
                size_txt.append(f"正{rec.front_size[0]}x{rec.front_size[1]}")
            if rec.back_size:
                size_txt.append(f"背{rec.back_size[0]}x{rec.back_size[1]}")
            cells = [
                f"#{rec.card_id}（槽位{rec.card_id}）",
                "有" if rec.front_path else "缺",
                "有" if rec.back_path else "缺",
                " / ".join(size_txt) or "-",
                "，".join(i.value for i in rec.issues) or "合格",
            ]
            for col, text in enumerate(cells):
                item = QTableWidgetItem(text)
                if rec.issues and col == 4:
                    item.setForeground(Qt.red)
                self.table.setItem(row, col, item)

    # ------------------------------------------------------------- 视图
    def _zoom(self, factor: float) -> None:
        self.view_front.scale(factor, factor)
        self.view_back.scale(factor, factor)

    def _set_zoom(self, level: float) -> None:
        for v in (self.view_front, self.view_back):
            v.resetTransform()
            v.scale(level, level)

    def _fit_views(self) -> None:
        for v in (self.view_front, self.view_back):
            v.fitInView(v.sceneRect(), Qt.KeepAspectRatio)

    # ----------------------------------------------------- 同点追踪/测量
    def on_point_clicked(self, side: str, x_mm: float, y_mm: float) -> None:
        spec = self._spec
        mode = self.current_mode()
        self.trace_points[side] = (x_mm, y_mm)
        other = "back" if side == "front" else "front"
        counterpart = mirror_point((x_mm, y_mm), spec, mode)
        nudge = (self.spn_nudge_x.value(), self.spn_nudge_y.value())
        if other == "back":
            actual = (counterpart[0] + nudge[0], counterpart[1] + nudge[1])
        else:
            actual = (counterpart[0] - nudge[0], counterpart[1] - nudge[1])
        self.trace_points[other] = actual
        self.rebuild()
        self._center_on(self.view_back if other == "back" else self.view_front,
                        actual[0], actual[1])
        self.lbl_trace.setText(
            f"在{ '正' if side == 'front' else '背'}面点击 ({x_mm:.2f}, {y_mm:.2f}) mm；"
            f"翻到另面的理论位置 ({counterpart[0]:.2f}, {counterpart[1]:.2f}) mm，"
            f"含背面微调的实际位置 ({actual[0]:.2f}, {actual[1]:.2f}) mm")

    def measure_misalign(self) -> None:
        if len(self.trace_points) < 2:
            QMessageBox.information(self, "提示", "请先在正面、背面各单击取一个点。")
            return
        f = self.trace_points["front"]
        b = self.trace_points["back"]
        expected = mirror_point(f, self._spec, self.current_mode())
        dx = b[0] - expected[0]
        dy = b[1] - expected[1]
        self._last_measure = (dx, dy)
        self.lbl_trace.setText(
            f"错位量（背面实际 - 理论）：dx={dx:+.3f} mm，dy={dy:+.3f} mm；"
            f"补偿微调应为 dx={-dx:+.3f} mm，dy={-dy:+.3f} mm。点“应用补偿”写入背面微调。")

    def apply_measured_nudge(self) -> None:
        if not self._last_measure:
            QMessageBox.information(self, "提示", "请先执行错位测量。")
            return
        dx, dy = self._last_measure
        self.spn_nudge_x.setValue(self.spn_nudge_x.value() - dx)
        self.spn_nudge_y.setValue(self.spn_nudge_y.value() - dy)

    def _clear_trace(self) -> None:
        self.trace_points.clear()
        self._last_measure = None
        self.rebuild()
        self.lbl_trace.setText("追踪标记已清除。")

    def _center_on(self, view: ProofView, x_mm: float, y_mm: float) -> None:
        view.centerOn(x_mm, y_mm)

    # ------------------------------------------------------------- 导出
    def _present_ids(self, side: str) -> set[int]:
        return {r.card_id for r in self.records
                if not (r.missing_front if side == "front" else r.missing_back)}

    def export_pages(self) -> None:
        if not self.records:
            return
        folder = QFileDialog.getExistingDirectory(self, "选择导出目录")
        if not folder:
            return
        spec, mode = self._spec, self.current_mode()
        nudge = (self.spn_nudge_x.value(), self.spn_nudge_y.value())
        fp = Path(folder) / "proof_front.png"
        bp = Path(folder) / "proof_back.png"
        export_png(self._front_img, str(fp), spec, "front", mode, (0, 0),
                   self.records)
        export_png(self._back_img, str(bp), spec, "back", mode, nudge,
                   self.records)
        QMessageBox.information(
            self, "导出完成",
            f"已导出（像素密度 {spec.dpi} DPI 写入 PNG）：\n{fp}\n{bp}")

    def verify_dialog(self) -> None:
        folder = QFileDialog.getExistingDirectory(
            self, "选择包含 proof_front.png / proof_back.png 的目录")
        if not folder:
            return
        fp, bp = Path(folder) / "proof_front.png", Path(folder) / "proof_back.png"
        if not fp.exists() or not bp.exists():
            QMessageBox.critical(self, "回读失败", "目录中缺少导出的两面 PNG。")
            return
        try:
            report = verify_export(str(fp), str(bp),
                                   self._present_ids("front"),
                                   self._present_ids("back"))
        except Exception as exc:
            QMessageBox.critical(self, "回读失败", str(exc))
            return
        dlg = QMessageBox(self)
        dlg.setWindowTitle("回读验收报告")
        dlg.setText(format_report(report))
        dlg.exec()


def run() -> int:
    app = QApplication.instance() or QApplication([])
    win = MainWindow()
    win.show()
    win._fit_views()
    return app.exec()
