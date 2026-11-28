"""右侧面板：结论、原因、读数表与每区拟合参数。"""

from __future__ import annotations

import math

from PySide6.QtCore import Qt, Signal
from PySide6.QtGui import QColor
from PySide6.QtWidgets import (
    QCheckBox,
    QFormLayout,
    QGroupBox,
    QHBoxLayout,
    QHeaderView,
    QLabel,
    QPushButton,
    QSpinBox,
    QDoubleSpinBox,
    QTableWidget,
    QTableWidgetItem,
    QVBoxLayout,
    QWidget,
)

from ..fitter import spot_separation
from ..labels import RECOMMENDATION_TEXT, reason_text, flag_text
from ..models import FitSettings, RegionRecord, RegionResult
from ..persistence import VERDICT_COLOR


class ResultsPanel(QWidget):
    settingsApplied = Signal(str, FitSettings)
    refitRequested = Signal(str)

    def __init__(self, parent=None):
        super().__init__(parent)
        root = QVBoxLayout(self)

        self._header = QLabel("尚未选择分析区")
        font = self._header.font()
        font.setPointSize(12)
        font.setBold(True)
        self._header.setFont(font)
        root.addWidget(self._header)

        self._reasons = QLabel("")
        self._reasons.setWordWrap(True)
        self._reasons.setStyleSheet("color:#a87;")
        root.addWidget(self._reasons)

        self._stats = QLabel("")
        self._stats.setWordWrap(True)
        self._stats.setStyleSheet("color:#666;")
        root.addWidget(self._stats)

        self._table = QTableWidget(0, 9)
        self._table.setHorizontalHeaderLabels(
            ["模型", "光点", "中心x", "中心y", "幅度", "σ宽度", "中心SE", "σ SE", "标记"]
        )
        self._table.horizontalHeader().setSectionResizeMode(
            QHeaderView.ResizeMode.ResizeToContents
        )
        self._table.horizontalHeader().setStretchLastSection(True)
        root.addWidget(self._table, stretch=1)

        # --- 每区参数 -----------------------------------------------------
        box = QGroupBox("本区域拟合参数")
        form = QFormLayout(box)
        self._ignore_sat = QCheckBox("忽略饱和像素后估计")
        self._ignore_sat.setChecked(True)
        self._sat_level = QDoubleSpinBox()
        self._sat_level.setRange(0.0, 1e9)
        self._sat_level.setDecimals(2)
        self._sat_level.setSpecialValueText("自动（按图像位深）")
        self._sat_level.setValue(0.0)
        self._n_boot = QSpinBox()
        self._n_boot.setRange(0, 500)
        self._n_boot.setValue(40)
        self._seed = QSpinBox()
        self._seed.setRange(0, 1_000_000)
        self._seed.setValue(7)
        form.addRow(self._ignore_sat)
        form.addRow("饱和电平", self._sat_level)
        form.addRow("自助次数", self._n_boot)
        form.addRow("随机种子", self._seed)
        btn_row = QHBoxLayout()
        self._apply_btn = QPushButton("应用参数并重算")
        self._refit_btn = QPushButton("重算")
        btn_row.addWidget(self._apply_btn)
        btn_row.addWidget(self._refit_btn)
        form.addRow(btn_row)
        root.addWidget(box)

        self._apply_btn.clicked.connect(self._emit_settings)
        self._refit_btn.clicked.connect(lambda: self.refitRequested.emit(self._current_id))
        self._current_id: str | None = None

    def _emit_settings(self):
        if self._current_id is None:
            return
        level = self._sat_level.value()
        settings = FitSettings(
            ignore_saturated=self._ignore_sat.isChecked(),
            saturation_level=level if level > 0 else None,
            n_bootstrap=self._n_boot.value(),
            bootstrap_seed=self._seed.value(),
        )
        self.settingsApplied.emit(self._current_id, settings)

    def show_record(self, rec: RegionRecord | None):
        self._table.setRowCount(0)
        if rec is None:
            self._current_id = None
            self._header.setText("尚未选择分析区")
            self._reasons.setText("")
            self._stats.setText("")
            return
        self._current_id = rec.region_id
        s = rec.settings
        self._ignore_sat.setChecked(s.ignore_saturated)
        self._sat_level.setValue(s.saturation_level or 0.0)
        self._n_boot.setValue(s.n_bootstrap)
        self._seed.setValue(s.bootstrap_seed)

        result = rec.result
        if result is None:
            self._header.setText(f"{rec.name}：待计算")
            self._reasons.setText("")
            self._stats.setText("")
            return
        if rec.stale:
            self._header.setText(f"{rec.name}：参数或分析区已变，结果待重算")
        self._fill(result)

    def _fill(self, result: RegionResult):
        color = VERDICT_COLOR.get(result.recommendation, QColor(120, 120, 120))
        self._header.setText(
            f"结论：{RECOMMENDATION_TEXT.get(result.recommendation, result.recommendation)}"
        )
        self._header.setStyleSheet(f"color: {color.name()};")
        self._reasons.setText(
            "判定依据：\n" + "\n".join(f"· {reason_text(r)}" for r in result.reasons)
        )

        sep = spot_separation(result)
        stat_lines = []
        if math.isfinite(result.f_statistic):
            stat_lines.append(
                f"F={result.f_statistic:.3f}，p={result.f_pvalue:.4f}；"
                f"两颗相对残差改善 {result.relative_improvement * 100:.1f}%"
            )
        if result.one and math.isfinite(result.one.bic):
            stat_lines.append(f"BIC：一颗 {result.one.bic:.2f} / 两颗 {result.two.bic:.2f}")
        if math.isfinite(sep):
            stat_lines.append(f"两颗中心间距 {sep:.2f} px")
        self._stats.setText("\n".join(stat_lines))

        rows = []
        for name, fit in (("一颗", result.one), ("两颗", result.two)):
            if fit is None:
                continue
            if not fit.success:
                rows.append((name, 0, None, fit))
                continue
            for i, sp in enumerate(fit.spots, start=1):
                rows.append((name, i, sp, fit))

        self._table.setRowCount(len(rows))
        for r, (name, idx, sp, fit) in enumerate(rows):
            vals = [name, str(idx) if fit.success else "失败"]
            if sp is not None:
                vals += [
                    f"{sp.cx:.3f}",
                    f"{sp.cy:.3f}",
                    f"{sp.amplitude:.2f}",
                    f"{sp.sigma:.3f}",
                    f"{math.hypot(sp.cx_se, sp.cy_se):.3f}",
                    f"{sp.sigma_se:.3f}",
                    "，".join(flag_text(f) for f in fit.flags) or "—",
                ]
            else:
                vals += ["—"] * 6 + [fit.error or "拟合失败"]
            for c, val in enumerate(vals):
                item = QTableWidgetItem(val)
                item.setFlags(item.flags() & ~Qt.ItemFlag.ItemIsEditable)
                self._table.setItem(r, c, item)
        self._table.resizeColumnsToContents()
