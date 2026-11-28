"""主窗口: 输入准备、四轨波形/试听、采样核对、分段统计、码流、自检。"""

from __future__ import annotations

import os

import numpy as np
from PySide6.QtCore import Qt
from PySide6.QtWidgets import (
    QComboBox,
    QFileDialog,
    QGridLayout,
    QGroupBox,
    QHBoxLayout,
    QLabel,
    QMainWindow,
    QMessageBox,
    QPushButton,
    QSpinBox,
    QTabWidget,
    QTextEdit,
    QVBoxLayout,
    QWidget,
)

from .. import CODEC_IDS, CODEC_NAMES, TARGET_SAMPLE_RATE
from ..analysis import full_roundtrip, sample_record, segment_stats
from ..g711 import adjacent_info, decode
from ..player import AudioEngine
from ..signals import SignalError, load_wav, make_demo, save_wav
from ..stream import StreamError, load_stream, save_stream
from ..verify_fixed import run_all_checks
from .waveform import WaveformView

TRACK_LABELS = {
    "original": "原音",
    "alaw": CODEC_NAMES["alaw"],
    "ulaw": CODEC_NAMES["ulaw"],
    "pcm8": CODEC_NAMES["pcm8"],
}


class MainWindow(QMainWindow):
    def __init__(self):
        super().__init__()
        self.setWindowTitle("八位电话音质试音台 — A律 / μ律 / 等间距对照")
        self.resize(1280, 860)

        self.original: np.ndarray | None = None
        self.results: dict[str, dict] = {}
        self.source_desc = ""
        self.src_rate = TARGET_SAMPLE_RATE
        self.src_bits = 16
        self.highlight_codec = "alaw"

        self.engine = AudioEngine(self)
        self.engine.positionChanged.connect(self._on_position)
        self.engine.trackChanged.connect(self._on_track_changed)

        self._build_ui()
        self._load_demo()

    # ---- 界面骨架 ---------------------------------------------------------

    def _build_ui(self) -> None:
        central = QWidget()
        root = QVBoxLayout(central)

        root.addWidget(self._build_input_bar())

        self.wave = WaveformView()
        self.wave.seekRequested.connect(self._seek)
        root.addWidget(self.wave, stretch=3)

        root.addWidget(self._build_transport())

        self.tabs = QTabWidget()
        self.tabs.addTab(self._build_inspect_tab(), "采样核对")
        self.tabs.addTab(self._build_stats_tab(), "误差统计")
        self.tabs.addTab(self._build_stream_tab(), "码流与再编码")
        self.tabs.addTab(self._build_verify_tab(), "固定值自检")
        root.addWidget(self.tabs, stretch=3)

        self.setCentralWidget(central)
        self.statusBar().showMessage("就绪")

    def _build_input_bar(self) -> QWidget:
        box = QGroupBox("输入 (统一准备为 8 kHz 单声道 int16, 试听/波形/导出共用同一份)")
        lay = QHBoxLayout(box)
        self.btn_open = QPushButton("打开 WAV…")
        self.btn_open.clicked.connect(self._open_wav)
        self.btn_demo = QPushButton("载入内置弱强样音")
        self.btn_demo.clicked.connect(self._load_demo)
        self.btn_open_stream = QPushButton("打开码流 .q8s…")
        self.btn_open_stream.clicked.connect(self._open_stream)
        self.lbl_source = QLabel("—")
        self.lbl_source.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
        lay.addWidget(self.btn_open)
        lay.addWidget(self.btn_demo)
        lay.addWidget(self.btn_open_stream)
        lay.addWidget(self.lbl_source, stretch=1)
        return box

    def _build_transport(self) -> QWidget:
        box = QGroupBox("同位置试听 (切换音轨保持播放头)")
        lay = QGridLayout(box)
        self.btn_play = QPushButton("播放")
        self.btn_pause = QPushButton("暂停")
        self.btn_stop = QPushButton("停止")
        self.btn_play.clicked.connect(self.engine.play)
        self.btn_pause.clicked.connect(self.engine.pause)
        self.btn_stop.clicked.connect(self.engine.stop)
        lay.addWidget(self.btn_play, 0, 0)
        lay.addWidget(self.btn_pause, 0, 1)
        lay.addWidget(self.btn_stop, 0, 2)

        self.track_combo = QComboBox()
        for key in ("original", *CODEC_IDS):
            self.track_combo.addItem(TRACK_LABELS[key], key)
        self.track_combo.currentIndexChanged.connect(self._on_track_picked)
        lay.addWidget(QLabel("音轨:"), 0, 3)
        lay.addWidget(self.track_combo, 0, 4)

        self.lbl_pos = QLabel("0 / 0")
        self.lbl_time = QLabel("0.000 s / 0.000 s")
        lay.addWidget(self.lbl_pos, 0, 5)
        lay.addWidget(self.lbl_time, 0, 6)
        lay.setColumnStretch(7, 1)
        return box

    # ---- 采样核对页 -------------------------------------------------------

    def _build_inspect_tab(self) -> QWidget:
        page = QWidget()
        outer = QVBoxLayout(page)

        top = QHBoxLayout()
        top.addWidget(QLabel("采样索引:"))
        self.spin_index = QSpinBox()
        self.spin_index.setMinimum(0)
        self.spin_index.setMaximum(0)
        self.spin_index.valueChanged.connect(self._refresh_inspect)
        top.addWidget(self.spin_index)
        for label, value in (
            ("负最大", -32768), ("-1", -1), ("零", 0), ("+1", 1), ("正最大", 32767),
        ):
            btn = QPushButton(label)
            btn.clicked.connect(lambda _=False, v=value: self._jump_to_value(v))
            top.addWidget(btn)
        top.addStretch(1)
        outer.addLayout(top)

        grid = QGridLayout()
        grid.addWidget(QLabel("编码"), 0, 0)
        for col, codec in enumerate(CODEC_IDS, start=1):
            grid.addWidget(QLabel(CODEC_NAMES[codec]), 0, col)
        self.inspect_labels: dict[str, dict[str, QLabel]] = {}
        rows = ("原值", "八位码 (十进制)", "八位码 (十六进制)", "恢复值", "误差(恢复-原)",
                "下邻码/电平", "上邻码/电平", "向下间隔", "向上间隔")
        for r, key in enumerate(rows, start=1):
            grid.addWidget(QLabel(key), r, 0)
            for col, codec in enumerate(CODEC_IDS, start=1):
                lbl = QLabel("—")
                lbl.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
                grid.addWidget(lbl, r, col)
                self.inspect_labels.setdefault(codec, {})[key] = lbl
        outer.addLayout(grid)

        note = QLabel(
            "说明: A律为中阶型 (无精确零电平), μ律与等间距为中平型 (零是量化电平); "
            "相邻码按解码电平排序得到, μ律正零/负零两个码共享零电平。"
        )
        note.setWordWrap(True)
        note.setStyleSheet("color: #9aa0a6;")
        outer.addWidget(note)
        outer.addStretch(1)
        return page

    # ---- 统计页 -----------------------------------------------------------

    def _build_stats_tab(self) -> QWidget:
        page = QWidget()
        outer = QVBoxLayout(page)

        thr = QHBoxLayout()
        thr.addWidget(QLabel("弱/强分段幅度阈值 (|原值|):"))
        self.spin_threshold = QSpinBox()
        self.spin_threshold.setRange(1, 32767)
        self.spin_threshold.setValue(2048)
        self.spin_threshold.valueChanged.connect(self._refresh_stats)
        thr.addWidget(self.spin_threshold)
        thr.addStretch(1)
        outer.addLayout(thr)

        self.txt_stats = QTextEdit()
        self.txt_stats.setReadOnly(True)
        outer.addWidget(self.txt_stats)
        return page

    # ---- 码流页 -----------------------------------------------------------

    def _build_stream_tab(self) -> QWidget:
        page = QWidget()
        outer = QVBoxLayout(page)

        btns = QHBoxLayout()
        self.btn_save_wav = QPushButton("导出当前编码恢复 WAV…")
        self.btn_save_wav.clicked.connect(self._save_recovered_wav)
        self.btn_save_original = QPushButton("导出准备后的原音 WAV…")
        self.btn_save_original.clicked.connect(self._save_original_wav)
        self.btn_save_stream = QPushButton("导出三条码流 .q8s…")
        self.btn_save_stream.clicked.connect(self._save_streams)
        btns.addWidget(self.btn_save_wav)
        btns.addWidget(self.btn_save_original)
        btns.addWidget(self.btn_save_stream)
        outer.addLayout(btns)

        self.txt_stream = QTextEdit()
        self.txt_stream.setReadOnly(True)
        outer.addWidget(self.txt_stream)
        return page

    # ---- 自检页 -----------------------------------------------------------

    def _build_verify_tab(self) -> QWidget:
        page = QWidget()
        outer = QVBoxLayout(page)
        bar = QHBoxLayout()
        btn = QPushButton("运行固定值自检")
        btn.clicked.connect(self._run_verify)
        bar.addWidget(btn)
        bar.addStretch(1)
        outer.addLayout(bar)
        self.txt_verify = QTextEdit()
        self.txt_verify.setReadOnly(True)
        outer.addWidget(self.txt_verify)
        return page

    # ---- 数据装载 ---------------------------------------------------------

    def _prepare(self, samples: np.ndarray, desc: str,
                 src_rate: int, src_bits: int) -> None:
        self.original = np.ascontiguousarray(samples, dtype=np.int16)
        self.source_desc = desc
        self.src_rate = src_rate
        self.src_bits = src_bits

        self.results = {c: full_roundtrip(c, self.original) for c in CODEC_IDS}
        tracks = {"original": self.original}
        for c in CODEC_IDS:
            tracks[c] = self.results[c]["recovered"]
        self.engine.set_tracks(tracks)
        self.engine.select_track("original")
        self.wave.set_data(tracks)

        n = self.original.size
        self.spin_index.setMaximum(max(0, n - 1))
        self.spin_index.setValue(0)
        self.lbl_source.setText(
            f"{desc} | 原始 {src_rate} Hz/{src_bits}bit -> 准备后 "
            f"{TARGET_SAMPLE_RATE} Hz mono int16 | 采样数 {n} | "
            f"时长 {n / TARGET_SAMPLE_RATE:.3f}s"
        )
        self._refresh_inspect()
        self._refresh_stats()
        self._refresh_stream_text()
        self.statusBar().showMessage(f"已准备 {n} 个采样")

    def _load_demo(self) -> None:
        demo = make_demo()
        self._prepare(demo, "内置弱强样音 (前弱 600Hz / 后强 320Hz, 确定性生成)",
                      TARGET_SAMPLE_RATE, 16)

    def _open_wav(self) -> None:
        path, _ = QFileDialog.getOpenFileName(
            self, "打开 WAV", "", "WAV 音频 (*.wav *.WAV)")
        if not path:
            return
        try:
            prepared, src_rate, bits = load_wav(path)
        except (SignalError, OSError) as exc:
            QMessageBox.critical(self, "无法读取 WAV", str(exc))
            return
        self._prepare(prepared, f"文件 {os.path.basename(path)}", src_rate, bits)

    def _open_stream(self) -> None:
        path, _ = QFileDialog.getOpenFileName(
            self, "打开码流", "", "八位码流 (*.q8s)")
        if not path:
            return
        try:
            codes, meta, warnings = load_stream(path)
        except StreamError as exc:
            QMessageBox.critical(
                self, "码流被拒绝",
                f"{exc}\n\n为避免按另一种编码悄悄播出, 本次不会载入该码流。",
            )
            return
        if warnings:
            ok = QMessageBox.warning(
                self, "伴随说明缺失",
                warnings[0] + "\n\n是否信任容器内嵌的类型声明并继续?",
                QMessageBox.StandardButton.Yes | QMessageBox.StandardButton.No,
            )
            if ok != QMessageBox.StandardButton.Yes:
                return

        codec = meta["codec"]
        recovered = decode(codec, codes)
        rate = int(meta["sample_rate"])
        # 码流没有“原音”, 原音轨用恢复值占位并明确标注; 统计与再编码仍可做
        self.original = recovered.copy()
        self.source_desc = (
            f"码流 {os.path.basename(path)} (codec={codec}, "
            f"说明={'有' if meta.get('sidecar_present') else '缺失, 已手动信任'})"
        )
        self.results = {c: full_roundtrip(c, self.original) for c in CODEC_IDS}
        # 用码流自身替换对应编码的码与恢复结果, 保证索引核对看到的是文件内容
        self.results[codec]["codes"] = np.ascontiguousarray(codes, dtype=np.uint8)
        self.results[codec]["recovered"] = recovered
        tracks = {"original": recovered}
        for c in CODEC_IDS:
            tracks[c] = self.results[c]["recovered"]
        self.engine.set_tracks(tracks)
        self.engine.select_track(codec)
        self.wave.set_data(tracks)
        n = recovered.size
        self.spin_index.setMaximum(max(0, n - 1))
        self.spin_index.setValue(0)
        self.lbl_source.setText(
            f"{self.source_desc} | {rate} Hz | 采样数 {n} | "
            f"时长 {n / rate:.3f}s (码流无独立原音, 原音轨显示恢复值)"
        )
        self._refresh_inspect()
        self._refresh_stats()
        self._refresh_stream_text(extra=f"已载入码流: {path}")
        self.statusBar().showMessage(f"码流已载入: {n} 采样, 编码 {codec}")

    # ---- 传输/波形联动 ----------------------------------------------------

    def _on_track_picked(self, _index: int) -> None:
        key = self.track_combo.currentData()
        self.engine.select_track(key)
        if key in CODEC_IDS:
            self.highlight_codec = key
            self.wave.set_highlight(key)

    def _on_track_changed(self, name: str) -> None:
        idx = self.track_combo.findData(name)
        if idx >= 0:
            self.track_combo.blockSignals(True)
            self.track_combo.setCurrentIndex(idx)
            self.track_combo.blockSignals(False)
        if name in CODEC_IDS:
            self.highlight_codec = name
            self.wave.set_highlight(name)

    def _seek(self, index: int) -> None:
        self.engine.seek(index)
        self.spin_index.blockSignals(True)
        self.spin_index.setValue(index)
        self.spin_index.blockSignals(False)
        self.wave.set_selected(index)
        self._refresh_inspect()

    def _on_position(self, index: int) -> None:
        n = self.engine.length()
        self.lbl_pos.setText(f"{index} / {n}")
        self.lbl_time.setText(
            f"{index / TARGET_SAMPLE_RATE:.3f} s / {n / TARGET_SAMPLE_RATE:.3f} s"
        )
        self.wave.set_position(index)

    def _jump_to_value(self, value: int) -> None:
        if self.original is None or self.original.size == 0:
            return
        idx = int(np.argmin(np.abs(self.original.astype(np.int32) - value)))
        self.spin_index.setValue(idx)
        self.engine.seek(idx)
        self.wave.set_selected(idx)

    # ---- 采样核对内容 -----------------------------------------------------

    def _refresh_inspect(self) -> None:
        if self.original is None or not self.results:
            return
        index = self.spin_index.value()
        self.wave.set_selected(index)
        for codec in CODEC_IDS:
            rec = sample_record(
                codec, self.original,
                self.results[codec]["codes"],
                self.results[codec]["recovered"], index,
            )
            adj = adjacent_info(codec, rec["code"])
            cell = self.inspect_labels[codec]
            cell["原值"].setText(str(rec["original"]))
            cell["八位码 (十进制)"].setText(str(rec["code"]))
            cell["八位码 (十六进制)"].setText(f"0x{rec['code']:02X}")
            cell["恢复值"].setText(str(rec["recovered"]))
            cell["误差(恢复-原)"].setText(str(rec["error"]))
            cell["下邻码/电平"].setText(
                "— (最低码)" if adj["prev_code"] is None
                else f"{adj['prev_code']} (0x{adj['prev_code']:02X}) / {adj['lower_level']}"
            )
            cell["上邻码/电平"].setText(
                "— (最高码)" if adj["next_code"] is None
                else f"{adj['next_code']} (0x{adj['next_code']:02X}) / {adj['upper_level']}"
            )
            cell["向下间隔"].setText("—" if adj["step_below"] is None else str(adj["step_below"]))
            cell["向上间隔"].setText("—" if adj["step_above"] is None else str(adj["step_above"]))

    # ---- 统计内容 ---------------------------------------------------------

    def _refresh_stats(self) -> None:
        if self.original is None or not self.results:
            return
        threshold = self.spin_threshold.value()
        lines = [f"采样总数 {self.original.size}, 弱/强阈值 |x| < {threshold}", ""]
        for codec in CODEC_IDS:
            recovered = self.results[codec]["recovered"]
            seg = segment_stats(self.original, recovered, threshold)
            overall = self.results[codec]["stats"]
            lines.append(f"■ {CODEC_NAMES[codec]} ({codec})")
            lines.append(
                f"  全段: 平均绝对误差 {overall['mean_abs']:.2f}, "
                f"RMS {overall['rms']:.2f}, 最大绝对误差 {overall['max_abs']} "
                f"@索引 {overall['max_abs_index']}, 非零误差样本 {overall['nonzero']}"
            )
            for label, key in (("弱段", "weak"), ("强段", "strong")):
                s = seg[key]
                if s is None:
                    lines.append(f"  {label}: 无样本")
                    continue
                lines.append(
                    f"  {label} (n={s['count']}): 平均绝对误差 {s['mean_abs']:.2f}, "
                    f"RMS {s['rms']:.2f}, 最大绝对误差 {s['max_abs']} "
                    f"@索引 {s['max_abs_index']}"
                )
            lines.append(
                f"  零附近 (|x|<=128) 样本 {seg['near_zero_count']}, "
                f"满幅附近 (|x|>=32000) 样本 {seg['near_full_count']}"
            )
            lines.append("")
        self.txt_stats.setPlainText("\n".join(lines))

    # ---- 码流页内容/导出 --------------------------------------------------

    def _refresh_stream_text(self, extra: str = "") -> None:
        if not self.results:
            return
        lines = []
        if extra:
            lines += [extra, ""]
        for codec in CODEC_IDS:
            r = self.results[codec]
            ree = r["reencode"]
            lines.append(f"■ {CODEC_NAMES[codec]} ({codec})")
            lines.append(
                f"  码字节数 {r['codes'].size}, 恢复采样 {r['recovered'].size}, "
                f"再编码变化码 {ree['changed_count']} 个 "
                f"({'幂等, 无变化' if ree['idempotent'] else '存在变化!'})"
            )
            if not ree["idempotent"]:
                for ch in ree["changes"][:10]:
                    lines.append(
                        f"    索引 {ch['index']}: {ch['first_code']} -> "
                        f"{ch['second_code']} (恢复电平 {ch['recovered_level']})"
                    )
            lines.append("")
        self.txt_stream.setPlainText("\n".join(lines))

    def _save_recovered_wav(self) -> None:
        codec = self.highlight_codec
        path, _ = QFileDialog.getSaveFileName(
            self, "保存恢复 WAV", f"recovered_{codec}.wav", "WAV (*.wav)")
        if not path:
            return
        save_wav(path, self.results[codec]["recovered"], TARGET_SAMPLE_RATE)
        self.statusBar().showMessage(f"已保存 {path}")

    def _save_original_wav(self) -> None:
        path, _ = QFileDialog.getSaveFileName(
            self, "保存准备后的原音 WAV", "prepared_original.wav", "WAV (*.wav)")
        if not path:
            return
        save_wav(path, self.original, TARGET_SAMPLE_RATE)
        self.statusBar().showMessage(f"已保存 {path}")

    def _save_streams(self) -> None:
        directory = QFileDialog.getExistingDirectory(self, "选择码流保存目录")
        if not directory:
            return
        saved = []
        for codec in CODEC_IDS:
            path = os.path.join(directory, f"stream_{codec}.q8s")
            save_stream(path, codec, self.results[codec]["codes"],
                        TARGET_SAMPLE_RATE, source=self.source_desc)
            saved.append(path)
        self._refresh_stream_text(
            extra="已导出:\n" + "\n".join(saved) + "\n(每个 .q8s 旁生成 .q8s.json 伴随说明)"
        )
        self.statusBar().showMessage(f"已导出 {len(saved)} 条码流到 {directory}")

    # ---- 自检 -------------------------------------------------------------

    def _run_verify(self) -> None:
        results = run_all_checks()
        lines = []
        for r in results:
            lines.append(f"[{'PASS' if r['ok'] else 'FAIL'}] {r['name']}")
            lines.append(f"    {r['detail']}")
        self.txt_verify.setPlainText("\n".join(lines))
        self.statusBar().showMessage(
            "自检全部通过" if all(r["ok"] for r in results) else "自检存在失败项"
        )
