"""主窗口: 左侧参数, 中央四条时间轴, 右侧读数与试听.

改动任何参数都会重算整段, 时间轴与三种试听 (原声 / 处理声 / 被压掉的部分)
来自同一份结果, 因此"看到的"和"听到的"始终一致.
"""

from __future__ import annotations

import os
import traceback

import numpy as np
from PySide6.QtCore import QSettings, QTimer, Qt
from PySide6.QtGui import QAction, QColor, QFont, QKeySequence, QPalette
from PySide6.QtWidgets import (
    QApplication,
    QCheckBox,
    QComboBox,
    QDoubleSpinBox,
    QFileDialog,
    QFormLayout,
    QFrame,
    QGroupBox,
    QHBoxLayout,
    QLabel,
    QMainWindow,
    QMessageBox,
    QPushButton,
    QSizePolicy,
    QSlider,
    QSpinBox,
    QSplitter,
    QStyleFactory,
    QVBoxLayout,
    QWidget,
)

from . import materials, theme
from .audio_io import WavData, describe_format, load_wav
from .dsp import MODE_BAND, MODE_FULL, Settings, render
from .export import save_processed
from .playback import Player
from .widgets import TimelineView

APP_TITLE = "齿音抑制试音台"
DEBOUNCE_MS = 90


def _mono_peak(samples: np.ndarray) -> float:
    return float(np.max(np.abs(samples))) if samples.size else 0.0


class LevelMeter(QWidget):
    """一个简短的分段电平条, 用于三种监听源的响度对照."""

    def __init__(self, label: str, color: str, parent=None):
        super().__init__(parent)
        self.label = label
        self.color = color
        self.level = -60.0
        self.setMinimumHeight(18)
        self.setSizePolicy(QSizePolicy.Policy.Expanding, QSizePolicy.Policy.Fixed)

    def set_samples(self, samples: np.ndarray):
        if samples is None or samples.size == 0:
            self.level = -60.0
        else:
            rms = float(np.sqrt(np.mean(samples ** 2)))
            self.level = 20.0 * np.log10(max(rms, 1e-6))
        self.update()

    def paintEvent(self, ev):
        from PySide6.QtGui import QPainter, QPen

        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing, True)
        f = QFont(self.font())
        f.setPointSizeF(max(8.5, f.pointSizeF() - 1))
        p.setFont(f)
        p.setPen(QPen(theme.q(theme.INK_2)))
        p.drawText(0, 12, self.label)
        x0 = 70
        w = self.width() - x0 - 44
        h = 7
        y = 4
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(theme.q(theme.GRID))
        p.drawRoundedRect(x0, y, w, h, 3, 3)
        frac = float(np.clip((self.level + 60.0) / 60.0, 0.0, 1.0))
        if frac > 0.01:
            p.setBrush(theme.q(self.color))
            p.drawRoundedRect(x0, y, max(3.0, w * frac), h, 3, 3)
        p.setPen(QPen(theme.q(theme.MUTED)))
        p.drawText(x0 + w + 6, 12, f"{self.level:5.1f}")
        p.end()


class MainWindow(QMainWindow):
    def __init__(self):
        super().__init__()
        self.setWindowTitle(APP_TITLE)
        self.resize(1320, 880)
        self.settings_store = QSettings("deesser-lab", "DeesserLab")

        self.wav: WavData | None = None
        self.result = None
        self._load_error = ""
        self._render_timer = QTimer(self)
        self._render_timer.setSingleShot(True)
        self._render_timer.setInterval(DEBOUNCE_MS)
        self._render_timer.timeout.connect(self._do_render)
        self._updating_ui = False
        self._export_info: dict | None = None
        self._pending_select: float | None = None
        self._recent_path = ""

        self.player_original = Player(self)
        self.player_processed = Player(self)
        self.player_removed = Player(self)
        self._players = {
            "原声": self.player_original,
            "处理声": self.player_processed,
            "被压掉": self.player_removed,
        }
        for name, pl in self._players.items():
            pl.on_finished = self._play_finished
            pl.on_position = lambda t, n=name: self._on_position(n, t)

        self._build_ui()
        self._connect()
        self._load_material(materials.MATERIAL_ORDER[0], stereo=False)
        self._update_listening_buttons()

    # ------------------------------------------------------------------ UI
    def _build_ui(self):
        central = QWidget()
        self.setCentralWidget(central)
        root = QVBoxLayout(central)
        root.setContentsMargins(14, 12, 14, 10)
        root.setSpacing(10)

        # 顶部: 文件 + 素材 + 基础信息
        header = QFrame()
        header.setObjectName("header")
        hl = QHBoxLayout(header)
        hl.setContentsMargins(12, 8, 12, 8)
        hl.setSpacing(10)
        self.btn_open = QPushButton("打开 WAV…")
        self.btn_reload = QPushButton("重新载入")
        self.btn_builtin = QComboBox()
        for label in materials.MATERIAL_ORDER:
            self.btn_builtin.addItem(label)
        self.btn_builtin.setToolTip("内置素材: 长短齿音、亮音、宽频击打和混合段落")
        self.chk_stereo = QCheckBox("立体声版本")
        self.chk_stereo.setToolTip("内置素材的立体声版: 右声道齿音提前 45ms, 用来观察联动")
        self.lbl_file = QLabel("未载入")
        self.lbl_file.setObjectName("fileLabel")
        self.lbl_format = QLabel("")
        self.lbl_format.setObjectName("muted")
        hl.addWidget(self.btn_open)
        hl.addWidget(self.btn_reload)
        hl.addSpacing(12)
        hl.addWidget(QLabel("内置素材"))
        hl.addWidget(self.btn_builtin)
        hl.addWidget(self.chk_stereo)
        hl.addSpacing(16)
        hl.addWidget(self.lbl_file, 1)
        hl.addWidget(self.lbl_format)
        root.addWidget(header)

        splitter = QSplitter(Qt.Orientation.Horizontal)
        splitter.setChildrenCollapsible(False)
        root.addWidget(splitter, 1)

        # 左栏参数
        left = QWidget()
        left.setObjectName("panel")
        left.setMinimumWidth(300)
        left.setMaximumWidth(360)
        lv = QVBoxLayout(left)
        lv.setContentsMargins(12, 12, 12, 12)
        lv.setSpacing(8)

        self.box_detect = self._group("检测")
        fd = QFormLayout(self.box_detect)
        fd.setLabelAlignment(Qt.AlignmentFlag.AlignRight)
        fd.setHorizontalSpacing(8)
        fd.setVerticalSpacing(6)
        self.spin_lo = self._freq_spin(1000, 12000, 4500)
        self.spin_hi = self._freq_spin(2000, 20000, 9500)
        fd.addRow("频带下限", self.spin_lo)
        fd.addRow("频带上限", self.spin_hi)
        self.slider_thr = self._slider(-80, -6, -42)
        self.lbl_thr = QLabel("-42 dB")
        fd.addRow("触发门槛", self._with_value(self.slider_thr, self.lbl_thr))
        self.slider_rej = self._slider(0, 100, 70)
        self.lbl_rej = QLabel("70")
        fd.addRow("分辨强度", self._with_value(self.slider_rej, self.lbl_rej))
        self.lbl_rej_hint = QLabel("")
        self.lbl_rej_hint.setObjectName("hint")
        self.lbl_rej_hint.setWordWrap(True)
        fd.addRow("", self.lbl_rej_hint)
        btn_auto = QPushButton("按当前素材建议门槛")
        btn_auto.setObjectName("ghost")
        fd.addRow("", btn_auto)
        self.btn_auto_thr = btn_auto
        lv.addWidget(self.box_detect)

        self.box_dyn = self._group("动态")
        fg = QFormLayout(self.box_dyn)
        fg.setLabelAlignment(Qt.AlignmentFlag.AlignRight)
        fg.setHorizontalSpacing(8)
        fg.setVerticalSpacing(6)
        self.slider_max = self._slider(3, 30, 12)
        self.lbl_max = QLabel("12 dB")
        fg.addRow("最大压低", self._with_value(self.slider_max, self.lbl_max))
        self.spin_attack = self._ms_spin(0.2, 50.0, 2.5)
        self.spin_release = self._ms_spin(5.0, 800.0, 160.0)
        self.spin_hold = self._ms_spin(0.0, 400.0, 140.0)
        for sp in (self.spin_attack, self.spin_release, self.spin_hold):
            sp.setMinimumWidth(104)
        fg.addRow("启动", self.spin_attack)
        fg.addRow("恢复", self.spin_release)
        fg.addRow("保持", self.spin_hold)
        self.lbl_hold_hint = QLabel("")
        self.lbl_hold_hint.setObjectName("hint")
        self.lbl_hold_hint.setWordWrap(True)
        fg.addRow("", self.lbl_hold_hint)
        lv.addWidget(self.box_dyn)

        self.box_mode = self._group("作用方式")
        fm = QVBoxLayout(self.box_mode)
        fm.setSpacing(6)
        self.chk_band = QCheckBox("只压目标频带")
        self.chk_band.setChecked(True)
        self.chk_band.setToolTip("只对频带下限以上的部分施加增益, 频带以下完全不动")
        fm.addWidget(self.chk_band)
        self.radio_full = QCheckBox("压整个声道")
        self.radio_full.setToolTip("整段波形都乘以同一个增益, 处理声更闷, 但不会留下频带边缘")
        fm.addWidget(self.radio_full)
        self.chk_link = QCheckBox("立体声联动")
        self.chk_link.setChecked(True)
        self.chk_link.setToolTip("任一侧触发时两侧使用同一压低量, 保持声像")
        fm.addWidget(self.chk_link)
        self.lbl_mode_hint = QLabel("")
        self.lbl_mode_hint.setObjectName("hint")
        self.lbl_mode_hint.setWordWrap(True)
        fm.addWidget(self.lbl_mode_hint)
        lv.addWidget(self.box_mode)

        self.box_prot = self._group("保护区")
        fp = QVBoxLayout(self.box_prot)
        fp.setSpacing(6)
        self.lbl_prot = QLabel("未标记")
        self.lbl_prot.setObjectName("muted")
        self.lbl_prot.setWordWrap(True)
        fp.addWidget(self.lbl_prot)
        rowp = QHBoxLayout()
        rowp.setSpacing(6)
        self.btn_sel_prot = QPushButton("选中区间设为保护区")
        self.btn_sel_prot.setObjectName("ghost")
        self.btn_rm_prot = QPushButton("删除选中")
        self.btn_rm_prot.setObjectName("ghost")
        rowp.addWidget(self.btn_sel_prot)
        rowp.addWidget(self.btn_rm_prot)
        fp.addLayout(rowp)
        self.btn_clear_prot = QPushButton("全部清除")
        self.btn_clear_prot.setObjectName("ghost")
        fp.addWidget(self.btn_clear_prot)
        lv.addWidget(self.box_prot)
        lv.addStretch(1)
        splitter.addWidget(left)

        # 中间时间轴
        mid = QWidget()
        mid.setObjectName("panel")
        mv = QVBoxLayout(mid)
        mv.setContentsMargins(8, 8, 8, 8)
        mv.setSpacing(6)
        self.timeline = TimelineView()
        mv.addWidget(self.timeline, 1)

        zoomrow = QHBoxLayout()
        zoomrow.setSpacing(6)
        self.lbl_view = QLabel("视图 0.00–3.00s")
        self.lbl_view.setObjectName("muted")
        self.btn_fit = QPushButton("全览")
        self.btn_fit.setObjectName("ghost")
        self.btn_zoom_sel = QPushButton("放大到选区")
        self.btn_zoom_sel.setObjectName("ghost")
        self.btn_zoomin = QPushButton("放大")
        self.btn_zoomin.setObjectName("ghost")
        self.btn_zoomout = QPushButton("缩小")
        self.btn_zoomout.setObjectName("ghost")
        self.lbl_zoom_hint = QLabel("滚轮缩放 · Shift+滚轮平移 · 中键拖动平移 · 拖动空白选定区间")
        self.lbl_zoom_hint.setObjectName("hint")
        zoomrow.addWidget(self.lbl_view)
        zoomrow.addStretch(1)
        zoomrow.addWidget(self.lbl_zoom_hint)
        zoomrow.addWidget(self.btn_zoomout)
        zoomrow.addWidget(self.btn_zoomin)
        zoomrow.addWidget(self.btn_zoom_sel)
        zoomrow.addWidget(self.btn_fit)
        mv.addLayout(zoomrow)

        # 试听条
        listen = QFrame()
        listen.setObjectName("listen")
        ll = QHBoxLayout(listen)
        ll.setContentsMargins(10, 8, 10, 8)
        ll.setSpacing(10)
        self.listen_buttons: dict[str, QPushButton] = {}
        for name in ("原声", "处理声", "被压掉"):
            b = QPushButton(f"试听{name}")
            b.setCheckable(False)
            b.setMinimumWidth(104)
            self.listen_buttons[name] = b
            ll.addWidget(b)
        self.btn_stop = QPushButton("停止")
        self.btn_stop.setObjectName("ghost")
        ll.addWidget(self.btn_stop)
        self.chk_loop = QCheckBox("循环选区")
        self.chk_loop.setToolTip("有选区时只循环该区间")
        self.chk_loop.setChecked(True)
        ll.addWidget(self.chk_loop)
        ll.addStretch(1)
        self.lbl_playing = QLabel("就绪")
        self.lbl_playing.setObjectName("muted")
        ll.addWidget(self.lbl_playing)
        mv.addWidget(listen)
        splitter.addWidget(mid)
        self.listen_frame = listen

        # 右栏读数
        right = QWidget()
        right.setObjectName("panel")
        right.setMinimumWidth(292)
        right.setMaximumWidth(352)
        rv = QVBoxLayout(right)
        rv.setContentsMargins(12, 12, 12, 12)
        rv.setSpacing(8)

        self.box_read = self._group("读数")
        fr = QVBoxLayout(self.box_read)
        fr.setSpacing(6)
        self.lbl_read_time = QLabel("光标: –")
        self.lbl_read_time.setObjectName("muted")
        fr.addWidget(self.lbl_read_time)
        self.meters = {}
        for name in ("原声", "处理声", "被压掉"):
            m = LevelMeter(name, {"原声": theme.WAVE_SELECTED, "处理声": theme.HF, "被压掉": theme.REMOVED}[name])
            self.meters[name] = m
            fr.addWidget(m)
        line = QFrame()
        line.setFrameShape(QFrame.Shape.HLine)
        line.setStyleSheet(f"color: {theme.GRID};")
        fr.addWidget(line)
        self.lbl_vals = QLabel("把鼠标移到时间轴上\n查看该时刻的读数")
        self.lbl_vals.setObjectName("readout")
        self.lbl_vals.setWordWrap(True)
        self.lbl_vals.setTextFormat(Qt.TextFormat.PlainText)
        self.lbl_vals.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
        self.lbl_vals.setFixedHeight(62)
        fr.addWidget(self.lbl_vals)
        self.lbl_side = QLabel("")
        self.lbl_side.setObjectName("readout")
        self.lbl_side.setWordWrap(True)
        self.lbl_side.setTextFormat(Qt.TextFormat.PlainText)
        self.lbl_side.setFixedHeight(40)
        fr.addWidget(self.lbl_side)
        rv.addWidget(self.box_read)

        self.box_stat = self._group("本段统计")
        fs = QVBoxLayout(self.box_stat)
        fs.setSpacing(4)
        self.lbl_stats = QLabel("–")
        self.lbl_stats.setObjectName("readout")
        self.lbl_stats.setWordWrap(True)
        fs.addWidget(self.lbl_stats)
        rv.addWidget(self.box_stat)

        self.box_export = self._group("导出")
        fe = QVBoxLayout(self.box_export)
        fe.setSpacing(6)
        self.btn_export = QPushButton("导出处理声 WAV…")
        fe.addWidget(self.btn_export)
        self.btn_export_rem = QPushButton("导出被压掉的部分…")
        self.btn_export_rem.setObjectName("ghost")
        fe.addWidget(self.btn_export_rem)
        self.lbl_export = QLabel("导出保持源采样率与位深")
        self.lbl_export.setObjectName("muted")
        self.lbl_export.setWordWrap(True)
        fe.addWidget(self.lbl_export)
        rv.addWidget(self.box_export)

        self.box_help = self._group("用法")
        fh = QVBoxLayout(self.box_help)
        self.lbl_help = QLabel(
            "空格 播放/停止 · 1/2/3 切换监听源\n"
            "拖动空白处框选区间, 再设为保护区\n"
            "滚轮缩放 · Shift+滚轮平移 · 中键拖动平移\n"
            "点保护区可选中, 右键空白处取消选区"
        )
        self.lbl_help.setObjectName("hint")
        self.lbl_help.setWordWrap(True)
        fh.addWidget(self.lbl_help)
        rv.addWidget(self.box_help)
        rv.addStretch(1)
        splitter.addWidget(right)
        splitter.setStretchFactor(0, 0)
        splitter.setStretchFactor(1, 1)
        splitter.setStretchFactor(2, 0)
        splitter.setSizes([320, 700, 312])

        # 状态栏
        self.status = self.statusBar()
        self.status.showMessage("就绪")

        self._export_actions = []
        act_exp = QAction("导出处理声…", self)
        act_exp.setShortcut(QKeySequence("Meta+E"))
        act_exp.triggered.connect(self._export_processed)
        self.addAction(act_exp)
        act_open = QAction("打开 WAV…", self)
        act_open.setShortcut(QKeySequence.StandardKey.Open)
        act_open.triggered.connect(self._open_file)
        self.addAction(act_open)

    def _group(self, title: str) -> QGroupBox:
        g = QGroupBox(title)
        g.setObjectName("group")
        return g

    def _freq_spin(self, lo, hi, val) -> QSpinBox:
        s = QSpinBox()
        s.setRange(lo, hi)
        s.setSingleStep(50)
        s.setSuffix(" Hz")
        s.setValue(val)
        return s

    def _ms_spin(self, lo, hi, val) -> QDoubleSpinBox:
        s = QDoubleSpinBox()
        s.setRange(lo, hi)
        s.setDecimals(1)
        s.setSingleStep(5.0 if hi > 60 else 0.5)
        s.setSuffix(" ms")
        s.setValue(val)
        return s

    def _slider(self, lo, hi, val) -> QSlider:
        s = QSlider(Qt.Orientation.Horizontal)
        s.setRange(lo, hi)
        s.setValue(val)
        return s

    def _with_value(self, slider: QSlider, label: QLabel) -> QWidget:
        w = QWidget()
        h = QHBoxLayout(w)
        h.setContentsMargins(0, 0, 0, 0)
        h.setSpacing(6)
        label.setMinimumWidth(52)
        label.setAlignment(Qt.AlignmentFlag.AlignRight | Qt.AlignmentFlag.AlignVCenter)
        label.setObjectName("valueLabel")
        h.addWidget(slider, 1)
        h.addWidget(label)
        return w

    # ------------------------------------------------------------------ 连接
    def _connect(self):
        t = self.timeline
        t.seekRequested.connect(self._seek)
        t.selectionChanged.connect(self._on_selection)
        t.selectionCleared.connect(self._on_selection_cleared)
        t.viewChanged.connect(self._on_view_changed)
        t.cursorMoved.connect(self._on_cursor)
        t.regionClicked.connect(self._on_region_clicked)

        self.spin_lo.valueChanged.connect(self._schedule_render)
        self.spin_hi.valueChanged.connect(self._schedule_render)
        self.slider_thr.valueChanged.connect(self._on_thr)
        self.slider_rej.valueChanged.connect(self._on_rej)
        self.slider_max.valueChanged.connect(self._on_max)
        self.spin_attack.valueChanged.connect(self._schedule_render)
        self.spin_release.valueChanged.connect(self._schedule_render)
        self.spin_hold.valueChanged.connect(self._schedule_render)
        self.chk_band.toggled.connect(self._on_mode)
        self.radio_full.toggled.connect(self._on_mode_full)
        self.chk_link.toggled.connect(self._schedule_render)

        self.btn_sel_prot.clicked.connect(self._add_protection)
        self.btn_rm_prot.clicked.connect(self._remove_protection)
        self.btn_clear_prot.clicked.connect(self._clear_protection)

        for name, b in self.listen_buttons.items():
            b.clicked.connect(lambda _=False, n=name: self._audition(n))
        self.btn_stop.clicked.connect(self._stop_all)
        self.btn_export.clicked.connect(self._export_processed)
        self.btn_export_rem.clicked.connect(self._export_removed)

        self.btn_builtin.currentTextChanged.connect(self._on_material_changed)
        self.chk_stereo.toggled.connect(self._on_stereo_toggled)
        self.btn_auto_thr.clicked.connect(self._auto_threshold)

        self.btn_zoomin.clicked.connect(lambda: self.timeline.zoom(0.6))
        self.btn_zoomout.clicked.connect(lambda: self.timeline.zoom(1 / 0.6))
        self.btn_fit.clicked.connect(self._fit_view)
        self.btn_zoom_sel.clicked.connect(self._zoom_selection)
        self.btn_open.clicked.connect(self._open_file)
        self.btn_reload.clicked.connect(self._reload)

    def _on_stereo_toggled(self, checked: bool):
        # 只有内置素材可以切换立体声版本; 用户打开的 WAV 保持原样
        if self.wav is not None and not self.wav.source_path:
            self._load_material(self.btn_builtin.currentText(), checked)
        self._update_mode_enable()

    # ------------------------------------------------------------------ 载入
    def _default_dir(self) -> str:
        d = str(self.settings_store.value("lastDir", "") or "")
        if d and os.path.isdir(d):
            return d
        return os.path.expanduser("~")

    def _open_file(self):
        path, _ = QFileDialog.getOpenFileName(self, "打开 WAV", self._default_dir(), "WAV 音频 (*.wav *.WAV)")
        if not path:
            return
        self.settings_store.setValue("lastDir", os.path.dirname(path))
        self._load_path(path)

    def _reload(self):
        if self.wav and self.wav.source_path and os.path.isfile(self.wav.source_path):
            self._load_path(self.wav.source_path)
        else:
            self.status.showMessage("当前是内置素材, 用素材下拉框切换", 4000)

    def _load_path(self, path: str):
        try:
            wav = load_wav(path)
        except Exception as exc:
            QMessageBox.warning(self, "载入失败", f"{exc}\n\n{path}")
            self.status.showMessage("载入失败", 5000)
            return
        self._recent_path = path
        self._set_wav(wav, os.path.basename(path))

    def _set_wav(self, wav: WavData, display_name: str):
        self.wav = wav
        self.lbl_file.setText(display_name)
        self.lbl_file.setToolTip(wav.source_path or display_name)
        self.lbl_format.setText(describe_format(wav))
        self.chk_stereo.setEnabled(not wav.source_path)
        self._update_freq_bounds()
        self._render_now()

    def _update_freq_bounds(self):
        if not self.wav:
            return
        nyq = self.wav.sample_rate / 2.0
        self.spin_lo.setMaximum(int(min(20000, nyq - 400)))
        self.spin_hi.setMaximum(int(min(20000, nyq - 100)))
        if self.spin_hi.value() > self.spin_hi.maximum():
            self.spin_hi.setValue(self.spin_hi.maximum())
        if self.spin_lo.value() >= self.spin_hi.value():
            self.spin_lo.setValue(max(1000, self.spin_hi.value() - 3000))

    def _load_material(self, label: str, stereo: bool):
        info = materials.SAMPLES[label]
        x = materials.material_by_label(label, 48000, stereo)
        wav = WavData(
            samples=x,
            sample_rate=48000,
            source_path="",
            source_format=1,
            source_bits=24,
            source_channels=x.shape[1],
        )
        demo = materials.demo_settings_for(label)
        self._apply_settings_to_ui(demo)
        self._set_wav(wav, f"内置素材 · {label}")
        prot = materials.suggested_protection(label)
        self.timeline.regions = list(prot)
        self.result = None
        self._render_now()
        self._fit_view()
        self.status.showMessage(f"{info['desc']} — {info['hint']}", 8000)

    def _on_material_changed(self, label: str):
        if self._updating_ui:
            return
        self._load_material(label, self.chk_stereo.isChecked())

    # ------------------------------------------------------------------ 参数
    def _current_settings(self) -> Settings:
        mode = MODE_FULL if self.radio_full.isChecked() else MODE_BAND
        return Settings(
            band_lo=float(self.spin_lo.value()),
            band_hi=float(self.spin_hi.value()),
            threshold_db=float(self.slider_thr.value()),
            rejection=float(self.slider_rej.value()),
            max_reduction_db=float(self.slider_max.value()),
            attack_ms=float(self.spin_attack.value()),
            release_ms=float(self.spin_release.value()),
            hold_ms=float(self.spin_hold.value()),
            mode=mode,
            linked=bool(self.chk_link.isChecked()),
            protection=list(self.timeline.regions),
        )

    def _apply_settings_to_ui(self, s: Settings):
        self._updating_ui = True
        try:
            self.spin_lo.setValue(int(s.band_lo))
            self.spin_hi.setValue(int(s.band_hi))
            self.slider_thr.setValue(int(s.threshold_db))
            self.slider_rej.setValue(int(s.rejection))
            self.slider_max.setValue(int(s.max_reduction_db))
            self.spin_attack.setValue(s.attack_ms)
            self.spin_release.setValue(s.release_ms)
            self.spin_hold.setValue(s.hold_ms)
            self.chk_band.setChecked(s.mode == MODE_BAND)
            self.radio_full.setChecked(s.mode == MODE_FULL)
            self.chk_link.setChecked(s.linked)
            new_regions = list(s.protection)
            self.timeline.regions = new_regions
        finally:
            self._updating_ui = False
        self._sync_labels()

    def _sync_labels(self):
        self.lbl_thr.setText(f"{self.slider_thr.value()} dB")
        self.lbl_rej.setText(f"{self.slider_rej.value()}")
        self.lbl_max.setText(f"{self.slider_max.value()} dB")
        floor = -12.0 + 0.67 * self.slider_rej.value()
        self.lbl_rej_hint.setText(
            f"谱密度差低于 {floor:.0f} dB 的瞬间按宽频事件放过, 高于则视为齿音"
        )
        self.lbl_mode_hint.setText(
            "只对频带下限以上做增益, 低频保持原样"
            if self.chk_band.isChecked()
            else "整段乘以同一增益, 处理声整体变暗, 不会有频带边缘感"
        )
        self.lbl_hold_hint.setText(
            "保持时间用于跨过两次嘶声之间的小间隙, 避免中途弹回"
        )
        if self.timeline.regions:
            txt = "\n".join(f"{a:.2f}–{b:.2f}s" for a, b in self.timeline.regions)
            self.lbl_prot.setText(txt)
        else:
            self.lbl_prot.setText("未标记")
        self._update_mode_enable()

    def _update_mode_enable(self):
        self.chk_link.setEnabled(bool(self.wav and self.wav.channels == 2))
        self.radio_full.setEnabled(True)
        self.spin_hold.setEnabled(True)

    def _on_thr(self, v):
        self.lbl_thr.setText(f"{v} dB")
        self._schedule_render()

    def _on_rej(self, v):
        self._sync_labels()
        self._schedule_render()

    def _on_max(self, v):
        self.lbl_max.setText(f"{v} dB")
        self._schedule_render()

    def _on_mode(self, checked):
        if self._updating_ui:
            return
        self._updating_ui = True
        self.radio_full.setChecked(not checked)
        self._updating_ui = False
        self._sync_labels()
        self._schedule_render()

    def _on_mode_full(self, checked):
        if self._updating_ui:
            return
        self._updating_ui = True
        self.chk_band.setChecked(not checked)
        self._updating_ui = False
        self._sync_labels()
        self._schedule_render()

    # ------------------------------------------------------------------ 渲染
    def _schedule_render(self):
        if self._updating_ui or self.wav is None:
            return
        self._sync_labels()
        self._render_timer.start()

    def _render_now(self):
        self._render_timer.stop()
        self._do_render()

    def _do_render(self):
        if self.wav is None:
            return
        settings = self._current_settings()
        was_playing = self._playing_name()
        try:
            result = render(self.wav.samples, self.wav.sample_rate, settings)
        except Exception as exc:
            traceback.print_exc()
            self.status.showMessage(f"渲染失败: {exc}", 6000)
            return
        if result.duration > 90.0:
            self.status.showMessage(
                f"这段音频较长 ({result.duration:.0f}s), 每次改参数都会整段重算, 可能会卡顿", 6000
            )
        self.result = result
        self.timeline.set_audio(result.original, result.processed, result.removed, result, result.sample_rate)
        self.timeline.set_regions(result.settings.protection, self.timeline.selected_region)
        if self._pending_select is not None:
            self.timeline.selected_region = -1
            for i, (ra, rb) in enumerate(result.settings.protection):
                if ra <= self._pending_select <= rb:
                    self.timeline.selected_region = i
                    break
            self._pending_select = None
        self.timeline.mode = settings.mode
        self.timeline.update()
        self._update_meters()
        self._update_stats()
        self._update_listening_buttons()
        self._refresh_cursor_readout()
        if was_playing:
            # 参数改变后, 从当前播放位置重放同一监听源, "改了参数即时听见"
            pos = self.timeline.playhead or 0.0
            self._audition(was_playing, start=pos)
        self.status.showMessage(
            f"已重算 · 采样率 {result.sample_rate} Hz · {result.duration:.2f}s · "
            f"{'立体声' if result.channels == 2 else '单声道'}", 3000
        )

    # ------------------------------------------------------------------ 选区/保护区
    def _on_selection(self, a: float, b: float):
        self.timeline.set_selection((a, b))
        self._refresh_cursor_readout()

    def _on_selection_cleared(self):
        self.timeline.set_selection(None)

    def _add_protection(self):
        sel = self.timeline.selection
        if not sel:
            self.status.showMessage("先在时间轴上拖出一段区间, 再设为保护区", 5000)
            return
        a, b = sel
        regs = list(self.timeline.regions)
        regs.append((a, b))
        regs.sort()
        self.timeline.regions = regs
        self.timeline.set_selection(None)
        # 排序/合并后下标可能变, 渲染完再按时间点重新选中
        self._pending_select = 0.5 * (a + b)
        self._sync_labels()
        self._render_now()
        self.status.showMessage(f"已加入保护区 {a:.2f}–{b:.2f}s, 图和试听已同步", 4000)

    def _remove_protection(self):
        idx = self.timeline.selected_region
        if idx < 0 or idx >= len(self.timeline.regions):
            self.status.showMessage("先点选一个保护区 (图上黄色区块)", 5000)
            return
        regs = list(self.timeline.regions)
        a, b = regs.pop(idx)
        self.timeline.regions = regs
        self.timeline.selected_region = -1
        self._sync_labels()
        self._render_now()
        self.status.showMessage(f"已删除保护区 {a:.2f}–{b:.2f}s", 4000)

    def _clear_protection(self):
        if not self.timeline.regions:
            return
        self.timeline.regions = []
        self.timeline.selected_region = -1
        self._sync_labels()
        self._render_now()

    def _on_region_clicked(self, idx: int):
        self.timeline.selected_region = idx
        self.timeline.update()
        if 0 <= idx < len(self.timeline.regions):
            a, b = self.timeline.regions[idx]
            self.status.showMessage(f"选中保护区 {a:.2f}–{b:.2f}s · 可删除", 4000)

    # ------------------------------------------------------------------ 视图
    def _fit_view(self):
        self.timeline._fit_view()
        self._on_view_changed(*self.timeline.view)

    def _zoom_selection(self):
        sel = self.timeline.selection
        if not sel:
            self.status.showMessage("先拖出选区", 4000)
            return
        a, b = sel
        pad = max(0.02, (b - a) * 0.25)
        self.timeline.set_view(max(0, a - pad), min(self.timeline.result.duration, b + pad))
        self._on_view_changed(*self.timeline.view)

    def _on_view_changed(self, a, b):
        self.lbl_view.setText(f"视图 {a:.2f}–{b:.2f}s")

    # ------------------------------------------------------------------ 读数
    def _on_cursor(self, t: float):
        if t < 0:
            self.lbl_vals.setText("把鼠标移到时间轴上\n查看该时刻的读数")
            self.lbl_side.setText("")
            return
        self._show_values(t)

    def _refresh_cursor_readout(self):
        if self.timeline.cursor is not None:
            self._show_values(self.timeline.cursor)

    def _show_values(self, t: float):
        if self.result is None:
            return
        v = self.timeline.values_at(t)
        if not v:
            return
        r = self.result
        self.lbl_read_time.setText(f"光标 {t:.3f}s" + (" · 保护区内" if v["protected"] else ""))
        lines = []
        names = ["左", "右"] if r.channels == 2 else ["单声道"]
        for c in range(r.channels):
            if r.channels == 2:
                lines.append(
                    f"{names[c]} 高频 {v['hf'][c]:5.1f}  全频 {v['full'][c]:5.1f}\n"
                    f"  谱差 {v['tilt'][c]:5.1f}  压低 {v['gr'][c]:4.1f}"
                )
            else:
                lines.append(
                    f"高频 {v['hf'][c]:6.1f} dB\n"
                    f"全频 {v['full'][c]:6.1f} dB\n"
                    f"谱差 {v['tilt'][c]:6.1f} dB\n"
                    f"压低 {v['gr'][c]:6.1f} dB"
                )
        self.lbl_vals.setText("\n".join(lines))
        if r.channels == 2:
            diff = v["gr"][0] - v["gr"][1]
            state = "联动中" if r.settings.linked else "未联动"
            self.lbl_side.setText(
                f"{state} · 两侧差 {diff:+.1f} dB\n"
                + ("两侧同步, 声像稳定" if r.settings.linked and abs(diff) < 0.05 else
                   "两侧各自作用, 声像可能偏移" if not r.settings.linked else "余量计算中")
            )
        else:
            self.lbl_side.setText("单声道素材\n无左右联动概念")

    def _update_meters(self):
        if self.result is None:
            return
        self.meters["原声"].set_samples(self.result.original)
        self.meters["处理声"].set_samples(self.result.processed)
        self.meters["被压掉"].set_samples(self.result.removed)

    def _update_stats(self):
        if self.result is None:
            return
        r = self.result
        parts = [f"时长 {r.duration:.2f}s · {r.sample_rate} Hz"]
        for c, st in enumerate(r.stats["channels"]):
            tag = "L" if (r.channels == 2 and c == 0) else ("R" if r.channels == 2 else "单声道")
            parts.append(
                f"{tag}：触发 {st['triggers']} 次\n"
                f"最大压低 {st['max_reduction_db']:.1f} dB · 放行 {st['rejected_frames']} 帧"
            )
        if r.stats["protected_seconds"] > 0:
            parts.append(f"保护区共 {r.stats['protected_seconds']:.2f}s")
        self.lbl_stats.setText("\n".join(parts))

    # ------------------------------------------------------------------ 试听
    def _playing_name(self) -> str | None:
        for name, pl in self._players.items():
            if pl.playing:
                return name
        return None

    def _update_listening_buttons(self):
        for name, b in self.listen_buttons.items():
            b.setToolTip({
                "原声": "未经处理的原文件",
                "处理声": "当前参数下的输出, 与导出内容一致",
                "被压掉": "原声减处理声, 只包含被压制掉的那部分",
            }[name])

    def _audition(self, name: str, start: float | None = None):
        if self.result is None:
            return
        src = {
            "原声": self.result.original,
            "处理声": self.result.processed,
            "被压掉": self.result.removed,
        }[name]
        if start is None:
            start = self.timeline.playhead or 0.0
        sel = self.timeline.selection
        if self.chk_loop.isChecked() and sel:
            start = sel[0] if start < sel[0] or start > sel[1] else start
        else:
            if start >= self.result.duration - 0.02:
                start = 0.0
        for other, pl in self._players.items():
            if other != name:
                pl.stop()
        self.timeline.audition_label = name
        self.lbl_playing.setText(f"正在试听: {name}")
        self.player = self._players[name]
        self.player.play(src, self.result.sample_rate, start)
        self.timeline.update()

    def _on_position(self, name: str, t: float):
        if not self._players[name].playing:
            return
        sel = self.timeline.selection
        if self.chk_loop.isChecked() and sel:
            if t >= sel[1] - 0.005:
                self._players[name].play(
                    {"原声": self.result.original, "处理声": self.result.processed, "被压掉": self.result.removed}[name],
                    self.result.sample_rate,
                    sel[0],
                )
                return
        self.timeline.set_playhead(t)

    def _play_finished(self):
        self.timeline.set_playhead(None)
        self.lbl_playing.setText("就绪")

    def _seek(self, t: float):
        self.timeline.set_playhead(t)
        name = self._playing_name()
        if name:
            self._audition(name)

    def _stop_all(self):
        for pl in self._players.values():
            pl.stop()
        self.timeline.set_playhead(None)
        self.lbl_playing.setText("就绪")

    # ------------------------------------------------------------------ 导出
    def _default_export_name(self, suffix: str) -> str:
        base = "deessed"
        if self.wav and self.wav.source_path:
            stem = os.path.splitext(os.path.basename(self.wav.source_path))[0]
            base = f"{stem}_{suffix}"
        else:
            base = f"builtin_{self.btn_builtin.currentText()}_{suffix}"
        return os.path.join(self._default_dir(), base + ".wav")

    def _export_processed(self):
        self._export(self.result.processed if self.result else None, "deessed")

    def _export_removed(self):
        self._export(self.result.removed if self.result else None, "removed")

    def _export(self, samples, suffix: str):
        if self.result is None or self.wav is None or samples is None:
            return
        path, _ = QFileDialog.getSaveFileName(self, "导出 WAV", self._default_export_name(suffix), "WAV 音频 (*.wav)")
        if not path:
            return
        if not path.lower().endswith(".wav"):
            path += ".wav"
        try:
            info = save_processed(path, self.wav, samples)
        except Exception as exc:
            QMessageBox.warning(self, "导出失败", str(exc))
            return
        self._export_info = info
        self.settings_store.setValue("lastDir", os.path.dirname(path))
        ok = info["rate_ok"] and info["frames_ok"] and info["channels_ok"] and info["lag_samples"] == 0
        text = (
            f"已导出 {os.path.basename(path)}\n"
            f"采样率 {info['sample_rate']} Hz (源 {info['source_rate']}) · "
            f"帧数 {info['frames']} (源 {info['source_frames']}) · "
            f"{info['channels']} 声道\n"
            f"对齐偏移 {info['lag_samples']} 样本"
        )
        self.lbl_export.setText(text + ("\n源格式与对齐均已核对" if ok else "\n注意: 校验未通过"))
        self.status.showMessage(("导出完成, " if ok else "导出完成但校验异常, ") + os.path.basename(path), 6000)
        if not ok:
            QMessageBox.warning(self, "导出校验", text)

    # ------------------------------------------------------------------ 其他
    def _auto_threshold(self):
        if self.result is None:
            return
        from .dsp import auto_threshold

        thr = auto_threshold(self.result.hf_db)
        self.slider_thr.setValue(int(round(thr)))
        self.status.showMessage(f"按当前素材把触发门槛设为 {thr:.0f} dB", 4000)

    def keyPressEvent(self, ev):
        key = ev.key()
        if key == Qt.Key.Key_Space:
            if self._playing_name():
                self._stop_all()
            else:
                self._audition(self.timeline.audition_label)
            ev.accept()
            return
        if key in (Qt.Key.Key_1, Qt.Key.Key_2, Qt.Key.Key_3):
            name = {Qt.Key.Key_1: "原声", Qt.Key.Key_2: "处理声", Qt.Key.Key_3: "被压掉"}[key]
            self._audition(name)
            ev.accept()
            return
        if key in (Qt.Key.Key_Plus, Qt.Key.Key_Equal):
            self.timeline.zoom(0.6)
            ev.accept()
            return
        if key == Qt.Key.Key_Minus:
            self.timeline.zoom(1 / 0.6)
            ev.accept()
            return
        super().keyPressEvent(ev)


STYLE = f"""
QMainWindow, QWidget {{
    background: {theme.PAGE};
    color: {theme.INK};
    font-size: 13px;
}}
QWidget#panel, QFrame#header, QFrame#listen {{
    background: {theme.PANEL};
    border-radius: 8px;
}}
QFrame#header {{ border: 1px solid {theme.BORDER}; }}
QFrame#listen {{ border: 1px solid {theme.BORDER}; }}
QLabel#fileLabel {{ font-size: 14px; font-weight: 600; }}
QLabel#muted {{ color: {theme.MUTED}; }}
QLabel#hint {{ color: {theme.MUTED}; font-size: 11.5px; }}
QLabel#valueLabel {{ color: {theme.INK_2}; }}
QLabel#readout {{
    color: {theme.INK_2};
    font-family: "Menlo", "Courier New", monospace;
    font-size: 11.5px;
    background: {theme.SURFACE};
    border: 1px solid {theme.BORDER};
    border-radius: 6px;
    padding: 6px;
}}
QGroupBox#group {{
    background: {theme.SURFACE};
    border: 1px solid {theme.BORDER};
    border-radius: 8px;
    margin-top: 14px;
    padding: 10px 8px 8px 8px;
    font-weight: 600;
    color: {theme.INK_2};
}}
QGroupBox#group::title {{
    subcontrol-origin: margin;
    left: 10px;
    top: 2px;
    padding: 0 4px;
    color: {theme.INK_2};
}}
QPushButton {{
    background: {theme.SERIES['blue']};
    color: #ffffff;
    border: none;
    border-radius: 6px;
    padding: 6px 12px;
    font-weight: 600;
}}
QPushButton:hover {{ background: #4a93ea; }}
QPushButton:pressed {{ background: #2b6fbf; }}
QPushButton#ghost {{
    background: transparent;
    color: {theme.INK_2};
    border: 1px solid {theme.AXIS};
    font-weight: 500;
}}
QPushButton#ghost:hover {{ border-color: {theme.SERIES['blue']}; color: {theme.INK}; }}
QPushButton:disabled {{ color: {theme.MUTED}; border-color: {theme.GRID}; background: transparent; }}
QComboBox, QSpinBox, QDoubleSpinBox {{
    background: {theme.PANEL};
    color: {theme.INK};
    border: 1px solid {theme.AXIS};
    border-radius: 5px;
    padding: 3px 6px;
    min-height: 22px;
}}
QComboBox:focus, QSpinBox:focus, QDoubleSpinBox:focus {{ border-color: {theme.SERIES['blue']}; }}
QComboBox QAbstractItemView {{
    background: {theme.PANEL};
    color: {theme.INK};
    selection-background-color: {theme.SERIES['blue']};
}}
QCheckBox {{ color: {theme.INK_2}; spacing: 6px; }}
QCheckBox::indicator {{
    width: 15px; height: 15px;
    border: 1px solid {theme.AXIS};
    border-radius: 4px;
    background: {theme.PANEL};
}}
QCheckBox::indicator:checked {{
    background: {theme.SERIES['blue']};
    border-color: {theme.SERIES['blue']};
}}
QSlider::groove:horizontal {{
    height: 4px; background: {theme.AXIS}; border-radius: 2px;
}}
QSlider::sub-page:horizontal {{
    background: {theme.SERIES['blue']}; border-radius: 2px;
}}
QSlider::handle:horizontal {{
    background: {theme.INK}; width: 13px; height: 13px;
    margin: -5px 0; border-radius: 7px;
}}
QSplitter::handle {{ background: transparent; width: 8px; }}
QStatusBar {{ color: {theme.MUTED}; }}
QStatusBar::item {{ border: none; }}
QToolTip {{
    background: {theme.PANEL}; color: {theme.INK};
    border: 1px solid {theme.AXIS}; padding: 4px;
}}
"""


def main(argv=None) -> int:
    app = QApplication(argv if argv is not None else [])
    app.setApplicationName(APP_TITLE)
    app.setStyle(QStyleFactory.create("Fusion"))
    pal = app.palette()
    pal.setColor(QPalette.ColorRole.Window, QColor(theme.PAGE))
    pal.setColor(QPalette.ColorRole.Base, QColor(theme.PANEL))
    pal.setColor(QPalette.ColorRole.Text, QColor(theme.INK))
    pal.setColor(QPalette.ColorRole.WindowText, QColor(theme.INK))
    pal.setColor(QPalette.ColorRole.Button, QColor(theme.PANEL))
    pal.setColor(QPalette.ColorRole.ButtonText, QColor(theme.INK))
    pal.setColor(QPalette.ColorRole.Highlight, QColor(theme.SERIES["blue"]))
    app.setPalette(pal)
    app.setStyleSheet(STYLE)
    win = MainWindow()
    win.show()
    return app.exec()
