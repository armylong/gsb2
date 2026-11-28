"""合成图生成对话框：光点表 + 背景坡度 + 噪声/饱和设置。"""

from __future__ import annotations

from PySide6.QtCore import Qt
from PySide6.QtWidgets import (
    QCheckBox,
    QDialog,
    QDialogButtonBox,
    QDoubleSpinBox,
    QFormLayout,
    QGroupBox,
    QHBoxLayout,
    QHeaderView,
    QPushButton,
    QSpinBox,
    QTableWidget,
    QTableWidgetItem,
    QVBoxLayout,
)

from ..models import GenConfig, SpotSpec
from ..synthetic import PRESETS, preset_close_pair


class GenerateDialog(QDialog):
    def __init__(self, parent=None, config: GenConfig | None = None):
        super().__init__(parent)
        self.setWindowTitle("生成 / 编辑合成灰度图")
        self.resize(620, 520)
        root = QVBoxLayout(self)

        # --- 样例快捷载入 -------------------------------------------------
        preset_box = QGroupBox("内置样例")
        preset_row = QHBoxLayout(preset_box)
        for key, (label, _factory) in PRESETS.items():
            btn = QPushButton(label)
            btn.clicked.connect(lambda _=False, k=key: self._load_preset(k))
            preset_row.addWidget(btn)
        root.addWidget(preset_box)

        # --- 尺寸与背景 ---------------------------------------------------
        size_box = QGroupBox("尺寸、背景与噪声")
        form = QFormLayout(size_box)
        self._h = QSpinBox()
        self._h.setRange(8, 2048)
        self._w = QSpinBox()
        self._w.setRange(8, 2048)
        size_row = QHBoxLayout()
        size_row.addWidget(self._h)
        size_row.addWidget(self._w)
        form.addRow("高 / 宽", size_row)

        self._b0, self._bx, self._by = (QDoubleSpinBox() for _ in range(3))
        for sb, lo, hi in ((self._b0, -1e4, 1e5), (self._bx, -1e3, 1e3), (self._by, -1e3, 1e3)):
            sb.setRange(lo, hi)
            sb.setDecimals(3)
        form.addRow("背景 b0", self._b0)
        form.addRow("坡度 bx（每像素）", self._bx)
        form.addRow("坡度 by（每像素）", self._by)

        self._noise = QDoubleSpinBox()
        self._noise.setRange(0.0, 1e4)
        self._noise.setDecimals(3)
        form.addRow("高斯噪声 σ", self._noise)

        self._sat_on = QCheckBox("启用饱和截断")
        self._sat = QDoubleSpinBox()
        self._sat.setRange(1.0, 1e6)
        self._sat.setDecimals(2)
        self._sat.setEnabled(False)
        self._sat_on.toggled.connect(self._sat.setEnabled)
        sat_row = QHBoxLayout()
        sat_row.addWidget(self._sat_on)
        sat_row.addWidget(self._sat)
        form.addRow("饱和电平", sat_row)

        self._seed = QSpinBox()
        self._seed.setRange(0, 1_000_000)
        form.addRow("随机种子", self._seed)
        root.addWidget(size_box)

        # --- 光点表 -------------------------------------------------------
        spot_box = QGroupBox("内置光点（中心可为小数，即像素之间）")
        spot_layout = QVBoxLayout(spot_box)
        self._table = QTableWidget(0, 4)
        self._table.setHorizontalHeaderLabels(["中心 x", "中心 y", "幅度（亮度）", "σ 扩散范围"])
        self._table.horizontalHeader().setSectionResizeMode(QHeaderView.ResizeMode.Stretch)
        spot_layout.addWidget(self._table)
        row_btns = QHBoxLayout()
        add_btn = QPushButton("添加光点")
        del_btn = QPushButton("删除选中行")
        add_btn.clicked.connect(lambda: self._add_row(32.0, 32.0, 100.0, 2.0))
        del_btn.clicked.connect(self._delete_row)
        row_btns.addWidget(add_btn)
        row_btns.addWidget(del_btn)
        spot_layout.addLayout(row_btns)
        root.addWidget(spot_box, stretch=1)

        buttons = QDialogButtonBox(
            QDialogButtonBox.StandardButton.Ok | QDialogButtonBox.StandardButton.Cancel
        )
        buttons.accepted.connect(self.accept)
        buttons.rejected.connect(self.reject)
        root.addWidget(buttons)

        self._load_from(preset_close_pair() if config is None else config)

    def _load_preset(self, key: str):
        self._load_from(PRESETS[key][1]())

    def _add_row(self, cx, cy, amp, sigma):
        r = self._table.rowCount()
        self._table.insertRow(r)
        for c, val in enumerate((cx, cy, amp, sigma)):
            item = QTableWidgetItem(f"{val:.3f}")
            item.setTextAlignment(Qt.AlignmentFlag.AlignCenter)
            self._table.setItem(r, c, item)

    def _delete_row(self):
        rows = {i.row() for i in self._table.selectedIndexes()}
        for r in sorted(rows, reverse=True):
            self._table.removeRow(r)

    def _load_from(self, cfg: GenConfig):
        self._h.setValue(cfg.height)
        self._w.setValue(cfg.width)
        self._b0.setValue(cfg.background[0])
        self._bx.setValue(cfg.background[1])
        self._by.setValue(cfg.background[2])
        self._noise.setValue(cfg.noise_sigma)
        self._table.setRowCount(0)
        for sp in cfg.spots:
            self._add_row(sp.cx, sp.cy, sp.amplitude, sp.sigma)
        if cfg.saturation_level is not None:
            self._sat_on.setChecked(True)
            self._sat.setValue(cfg.saturation_level)
        else:
            self._sat_on.setChecked(False)
        self._seed.setValue(cfg.seed)

    def get_config(self) -> GenConfig:
        spots = []
        for r in range(self._table.rowCount()):
            try:
                vals = [float(self._table.item(r, c).text()) for c in range(4)]
            except (AttributeError, ValueError):
                continue
            spots.append(SpotSpec(cx=vals[0], cy=vals[1], amplitude=vals[2], sigma=max(vals[3], 0.1)))
        return GenConfig(
            height=self._h.value(),
            width=self._w.value(),
            spots=spots,
            background=(self._b0.value(), self._bx.value(), self._by.value()),
            noise_sigma=self._noise.value(),
            saturation_level=self._sat.value() if self._sat_on.isChecked() else None,
            seed=self._seed.value(),
        )
