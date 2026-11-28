"""主窗口: 载入、时间尺、归属读数、交界试听、导出与校验。"""

from __future__ import annotations

from pathlib import Path

from PySide6.QtCore import Qt, QTimer
from PySide6.QtGui import QColor, QAction
from PySide6.QtWidgets import (
    QApplication,
    QCheckBox,
    QComboBox,
    QFileDialog,
    QFormLayout,
    QGroupBox,
    QHBoxLayout,
    QLabel,
    QMainWindow,
    QMessageBox,
    QPlainTextEdit,
    QPushButton,
    QRadioButton,
    QSpinBox,
    QSplitter,
    QTableWidget,
    QTableWidgetItem,
    QVBoxLayout,
    QWidget,
)

from .. import cue as cue_mod
from .. import demo as demo_mod
from .. import model as model_mod
from .. import verify as verify_mod
from .. import wavio
from ..model import (
    MODE_CURRENT,
    MODE_PREV,
    REGION_LABELS,
    format_clock,
)
from ..player import AudioPlayer
from .timeline import BORDER_PREGAP, BORDER_START, TimelineRuler


class MainWindow(QMainWindow):
    def __init__(self):
        super().__init__()
        self.setWindowTitle("连续 WAV 切听窗")
        self.resize(1180, 820)

        self.reader: wavio.WaveReader | None = None
        self.sheet: cue_mod.CueSheet | None = None
        self.plan: model_mod.SplitPlan | None = None
        self.player: AudioPlayer | None = None
        self._issues: list[cue_mod.CueIssue] = []
        self._boundary_frame: int | None = None
        self._pre_boundary_pos: int | None = None

        self._build_ui()
        self._build_menu()
        self._set_loaded(False)

    # ==================================================================
    # UI 搭建
    # ==================================================================
    def _build_ui(self) -> None:
        central = QWidget()
        root = QVBoxLayout(central)

        # -- 载入行 ----------------------------------------------------
        load_row = QHBoxLayout()
        self.btn_wav = QPushButton("载入 WAV…")
        self.btn_cue = QPushButton("载入 CUE…")
        self.btn_demo = QPushButton("生成演示卷并载入")
        self.lbl_file = QLabel("(尚未载入)")
        self.lbl_file.setStyleSheet("color:#9aa0aa;")
        load_row.addWidget(self.btn_wav)
        load_row.addWidget(self.btn_cue)
        load_row.addWidget(self.btn_demo)
        load_row.addWidget(self.lbl_file, 1)
        root.addLayout(load_row)

        # -- 时间尺 ----------------------------------------------------
        self.ruler = TimelineRuler()
        root.addWidget(self.ruler)

        # -- 三种时间同源读数 + 归属状态 -------------------------------
        readout = QGroupBox("统一时间尺 (CUE 时间 / 采样帧 / 轨内时间同源)")
        form = QFormLayout(readout)
        self.lbl_cue_time = QLabel("-")
        self.lbl_frame = QLabel("-")
        self.lbl_track_time = QLabel("-")
        self.lbl_region = QLabel("-")
        self.lbl_target = QLabel("-")
        self.lbl_status = QLabel("-")
        for w in (self.lbl_cue_time, self.lbl_frame, self.lbl_track_time,
                  self.lbl_region, self.lbl_target, self.lbl_status):
            w.setTextInteractionFlags(Qt.TextInteractionFlag.TextSelectableByMouse)
            f = w.font()
            f.setFamily("Menlo")
            w.setFont(f)
        form.addRow("全卷时间:", self.lbl_cue_time)
        form.addRow("采样帧位置:", self.lbl_frame)
        form.addRow("当前轨内时间:", self.lbl_track_time)
        form.addRow("所在段:", self.lbl_region)
        form.addRow("将写入文件:", self.lbl_target)
        form.addRow("状态:", self.lbl_status)
        root.addWidget(readout)

        split = QSplitter(Qt.Orientation.Vertical)
        root.addWidget(split, 1)

        # -- 上半: 曲目表 + 拆法控制 -----------------------------------
        top = QWidget()
        top_l = QVBoxLayout(top)
        self.table = QTableWidget(0, 6)
        self.table.setHorizontalHeaderLabels(
            ["轨", "标题", "INDEX 00 前导", "INDEX 01 正式起点",
             "帧区间(01→下一界)", "归属文件"]
        )
        self.table.horizontalHeader().setStretchLastSection(True)
        self.table.setSelectionBehavior(
            QTableWidget.SelectionBehavior.SelectRows
        )
        self.table.setEditTriggers(QTableWidget.EditTrigger.NoEditTriggers)
        top_l.addWidget(self.table)

        mode_row = QHBoxLayout()
        mode_box = QGroupBox("拆法 (切换不改变播放位置, 声音不跳)")
        mb = QHBoxLayout(mode_box)
        self.rb_current = QRadioButton("前导跟当前轨开头")
        self.rb_prev = QRadioButton("前导跟前一轨末尾")
        self.rb_current.setChecked(True)
        self.chk_lead = QCheckBox("保存卷首前导 (最前面没有歌可跟的那一截)")
        self.chk_lead.setChecked(True)
        mb.addWidget(self.rb_current)
        mb.addWidget(self.rb_prev)
        mb.addSpacing(20)
        mb.addWidget(self.chk_lead)
        mb.addStretch(1)
        mode_row.addWidget(mode_box)
        top_l.addLayout(mode_row)

        # -- 交界试听 --------------------------------------------------
        edge_box = QGroupBox("交界试听 (在边界两侧固定窗内循环, 可边听边切拆法)")
        eb = QHBoxLayout(edge_box)
        eb.addWidget(QLabel("交界:"))
        self.cmb_edge = QComboBox()
        eb.addWidget(self.cmb_edge, 1)
        eb.addWidget(QLabel("前后秒数:"))
        self.spin_seconds = QSpinBox()
        self.spin_seconds.setRange(1, 15)
        self.spin_seconds.setValue(3)
        eb.addWidget(self.spin_seconds)
        self.btn_preview = QPushButton("播放交界前后")
        self.btn_stop_preview = QPushButton("停止试听")
        eb.addWidget(self.btn_preview)
        eb.addWidget(self.btn_stop_preview)
        top_l.addWidget(edge_box)
        split.addWidget(top)

        # -- 播放控制 --------------------------------------------------
        play_row = QHBoxLayout()
        self.btn_play = QPushButton("▶ 播放")
        self.btn_pause = QPushButton("⏸ 暂停")
        self.btn_stop = QPushButton("■ 停止")
        self.lbl_playpos = QLabel("0 / 0 帧")
        self.lbl_playpos.setFont(self._mono())
        play_row.addWidget(self.btn_play)
        play_row.addWidget(self.btn_pause)
        play_row.addWidget(self.btn_stop)
        play_row.addWidget(self.lbl_playpos, 1)
        top_l.addLayout(play_row)

        # -- 下半: 输出计划 + 问题 + 日志 ------------------------------
        bottom = QSplitter(Qt.Orientation.Horizontal)
        self.plan_table = QTableWidget(0, 5)
        self.plan_table.setHorizontalHeaderLabels(
            ["输出文件", "源帧起", "源帧止", "帧数", "包含段"]
        )
        self.plan_table.horizontalHeader().setStretchLastSection(True)
        self.plan_table.setEditTriggers(QTableWidget.EditTrigger.NoEditTriggers)
        bottom.addWidget(self.plan_table)

        right = QWidget()
        rl = QVBoxLayout(right)
        rl.addWidget(QLabel("CUE 校验问题 (带具体位置):"))
        self.issue_view = QPlainTextEdit()
        self.issue_view.setReadOnly(True)
        rl.addWidget(self.issue_view, 1)
        rl.addWidget(QLabel("导出 / 接回校验日志:"))
        self.log_view = QPlainTextEdit()
        self.log_view.setReadOnly(True)
        rl.addWidget(self.log_view, 1)
        bottom.addWidget(right)
        bottom.setSizes([560, 560])
        split.addWidget(bottom)
        split.setSizes([430, 330])

        # -- 导出行 ----------------------------------------------------
        export_row = QHBoxLayout()
        self.btn_export = QPushButton("导出分轨…")
        self.btn_verify = QPushButton("重新读回 WAV 做接回校验")
        self.export_dir = QLabel("")
        self.export_dir.setStyleSheet("color:#9aa0aa;")
        export_row.addWidget(self.btn_export)
        export_row.addWidget(self.btn_verify)
        export_row.addWidget(self.export_dir, 1)
        root.addLayout(export_row)

        self.setCentralWidget(central)

        # -- 信号接线 --------------------------------------------------
        self.btn_wav.clicked.connect(self.choose_wav)
        self.btn_cue.clicked.connect(self.choose_cue)
        self.btn_demo.clicked.connect(self.make_demo)
        self.ruler.positionChanged.connect(self.on_seek)
        self.rb_current.toggled.connect(self.rebuild_plan)
        self.chk_lead.toggled.connect(self.rebuild_plan)
        self.table.itemSelectionChanged.connect(self.on_track_pick)
        self.cmb_edge.currentIndexChanged.connect(self._edge_changed)
        self.btn_preview.clicked.connect(self.preview_boundary)
        self.btn_stop_preview.clicked.connect(self.stop_preview)
        self.btn_play.clicked.connect(self.play)
        self.btn_pause.clicked.connect(self.pause)
        self.btn_stop.clicked.connect(self.stop)
        self.btn_export.clicked.connect(self.export_files)
        self.btn_verify.clicked.connect(self.verify_files)

        self._pos_timer = QTimer(self)
        self._pos_timer.setInterval(50)
        self._pos_timer.timeout.connect(self.refresh_playhead)

        self._loop_timer = QTimer(self)
        self._loop_timer.setInterval(50)
        self._loop_timer.timeout.connect(self._loop_tick)

    def _build_menu(self) -> None:
        m_file = self.menuBar().addMenu("文件")
        act_wav = QAction("打开 WAV…", self)
        act_cue = QAction("打开 CUE…", self)
        act_demo = QAction("生成演示卷", self)
        act_quit = QAction("退出", self)
        act_wav.triggered.connect(self.choose_wav)
        act_cue.triggered.connect(self.choose_cue)
        act_demo.triggered.connect(self.make_demo)
        act_quit.triggered.connect(self.close)
        m_file.addActions([act_wav, act_cue, act_demo])
        m_file.addSeparator()
        m_file.addAction(act_quit)

    @staticmethod
    def _mono():
        from PySide6.QtGui import QFont
        f = QFont("Menlo")
        return f

    # ==================================================================
    # 载入
    # ==================================================================
    def choose_wav(self) -> None:
        path, _ = QFileDialog.getOpenFileName(
            self, "选择连续 WAV", "", "WAV (*.wav *.wave)"
        )
        if path:
            self.load_wav(path)

    def choose_cue(self) -> None:
        path, _ = QFileDialog.getOpenFileName(
            self, "选择单文件 CUE", "", "CUE (*.cue)"
        )
        if path:
            self.load_cue(path)

    def load_wav(self, path: str) -> None:
        try:
            reader = wavio.WaveReader(path)
        except Exception as exc:
            QMessageBox.critical(self, "WAV 读取失败", str(exc))
            return
        if self.player is not None:
            self.player.close()
            self.player = None
        if self.reader is not None:
            self.reader.close()
        self.reader = reader
        self.player = AudioPlayer(reader)
        self.player.positionChanged.connect(self._player_moved)
        self._pos_timer.start()
        self.lbl_file.setText(
            f"{Path(path).name}  {reader.fmt.framerate}Hz  "
            f"{reader.fmt.nchannels}ch  {reader.fmt.sampwidth * 8}-bit  "
            f"{reader.fmt.nframes} 帧 / "
            f"{format_clock(reader.fmt.duration)}"
        )
        self.log(f"已载入 WAV: {path}")
        self._try_build()
        self._set_loaded(True)

    def load_cue(self, path: str) -> None:
        if self.reader is None:
            QMessageBox.information(self, "先载入 WAV", "请先打开连续 WAV 文件。")
            return
        try:
            self.sheet = cue_mod.load_cue(path, self.reader.fmt.framerate)
        except cue_mod.CueParseError as exc:
            QMessageBox.critical(self, "CUE 语法错误", str(exc))
            return
        except Exception as exc:
            QMessageBox.critical(self, "CUE 读取失败", str(exc))
            return
        self.log(f"已载入 CUE: {path} (FILE 指向 {self.sheet.file_name})")
        self._try_build()

    def make_demo(self) -> None:
        base = QFileDialog.getExistingDirectory(
            self, "选择演示卷输出目录 (新建空目录)"
        )
        if not base:
            return
        out = Path(base) / "cuesplitter_demo"
        try:
            paths = demo_mod.generate_demo(out)
        except Exception as exc:
            QMessageBox.critical(self, "演示卷生成失败", str(exc))
            return
        self.load_wav(str(paths["wav"]))
        self.load_cue(str(paths["cue"]))
        self.log(f"演示卷已生成: {out}")
        self.log(f"点声帧清单见 {paths['manifest']}")

    def _try_build(self) -> None:
        if self.reader is None or self.sheet is None:
            return
        self._issues = cue_mod.validate(
            self.sheet, self.reader.fmt.nframes
        )
        self._show_issues()
        if self._issues:
            # 有问题仍允许浏览, 但不允许导出
            self.plan = None
            self.btn_export.setEnabled(False)
            self.btn_verify.setEnabled(False)
            return
        self.btn_export.setEnabled(True)
        self.btn_verify.setEnabled(True)
        self.rebuild_plan()
        self._fill_edge_combo()

    def _show_issues(self) -> None:
        if not self._issues:
            self.issue_view.setPlainText("✓ 校验通过, 无顺序/越界问题。")
            return
        self.issue_view.setPlainText("\n".join(str(i) for i in self._issues))

    # ==================================================================
    # 计划与表格
    # ==================================================================
    def rebuild_plan(self, *_) -> None:
        if self.reader is None or self.sheet is None or self._issues:
            return
        mode = MODE_CURRENT if self.rb_current.isChecked() else MODE_PREV
        self.plan = model_mod.build_plan(
            self.sheet,
            self.reader.fmt.nframes,
            mode,
            self.chk_lead.isChecked(),
        )
        cue_points = self._collect_cue_points()
        self.ruler.set_model(
            self.plan, cue_points, self.reader.fmt.framerate
        )
        self._fill_track_table()
        self._fill_plan_table()
        self.update_readout(self.ruler.playhead())
        self.log(
            f"拆法={'前导跟当前轨' if mode == MODE_CURRENT else '前导跟前一轨'}"
            f", 输出 {len(self.plan.outputs)} 个文件, "
            f"写入 {self.plan.written_frames()} 帧, "
            f"丢弃 {self.plan.dropped_frames()} 帧 (播放位置未变)"
        )

    def _collect_cue_points(self) -> list[tuple[int, str, QColor]]:
        pts: list[tuple[int, str, QColor]] = []
        for trk in self.sheet.tracks:
            if trk.pregap_index is not None:
                pts.append((
                    trk.pregap_index.frame,
                    f"{trk.number:02d}·00",
                    BORDER_PREGAP,
                ))
            if trk.start_index is not None:
                pts.append((
                    trk.start_index.frame,
                    f"{trk.number:02d}·01",
                    BORDER_START,
                ))
        pts.sort(key=lambda x: x[0])
        return pts

    def _fill_track_table(self) -> None:
        self.table.setRowCount(len(self.sheet.tracks))
        rate = self.reader.fmt.framerate
        starts = [
            t.start_index.frame for t in self.sheet.tracks
            if t.start_index
        ]
        for row, trk in enumerate(self.sheet.tracks):
            si = trk.start_index
            pi = trk.pregap_index
            end = (
                starts[row + 1]
                if row + 1 < len(starts)
                else self.reader.fmt.nframes
            )
            vals = [
                f"{trk.number:02d}",
                trk.title or "(无标题)",
                f"{pi.timestamp}  [{pi.frame}]" if pi else "—",
                f"{si.timestamp}  [{si.frame}]",
                f"{si.frame} → {end}  ({end - si.frame} 帧)",
                self._target_name_for_track(trk.number),
            ]
            for col, v in enumerate(vals):
                item = QTableWidgetItem(v)
                if trk.pregap_index is not None:
                    item.setToolTip(
                        f"前导 {pi.frame}..{si.frame} "
                        f"({si.frame - pi.frame} 帧, "
                        f"{(si.frame - pi.frame) / rate:.3f}s)"
                    )
                self.table.setItem(row, col, item)

    def _target_name_for_track(self, track_number: int) -> str:
        names = []
        for r in self.plan.regions:
            if r.track_number == track_number and r.target_index is not None:
                name = self.plan.outputs[r.target_index].name
                if name not in names:
                    names.append(name)
        if not names:
            return "（丢弃）"
        return " / ".join(names)

    def _fill_plan_table(self) -> None:
        self.plan_table.setRowCount(len(self.plan.outputs))
        for row, of in enumerate(self.plan.outputs):
            desc = ", ".join(
                f"{REGION_LABELS[k]}"
                + (f"·轨{n}" if n is not None else "")
                for _lo, _hi, k, n in of.pieces
            )
            vals = [
                of.name, str(of.start), str(of.end), str(of.length), desc
            ]
            for col, v in enumerate(vals):
                self.plan_table.setItem(row, col, QTableWidgetItem(v))
        # 丢弃段也提示
        dropped = [r for r in self.plan.regions if r.target_index is None]
        if dropped:
            self.plan_table.setRowCount(self.plan_table.rowCount() + 1)
            total_drop = sum(r.length for r in dropped)
            row = self.plan_table.rowCount() - 1
            self.plan_table.setItem(
                row, 0, QTableWidgetItem("（不写出）")
            )
            self.plan_table.setItem(
                row, 1,
                QTableWidgetItem(
                    f"丢弃 {total_drop} 帧: " + dropped[0].drop_reason
                ),
            )

    def _fill_edge_combo(self) -> None:
        self.cmb_edge.blockSignals(True)
        self.cmb_edge.clear()
        # 按帧号排序后加入, 不能用 combo 的字符串排序 (中文文本序无意义)
        entries: list[tuple[int, str]] = []
        for trk in self.sheet.tracks:
            si = trk.start_index
            if si:
                entries.append((
                    si.frame,
                    f"轨 {trk.number:02d} 正式起点 {si.timestamp}",
                ))
            pi = trk.pregap_index
            if pi:
                entries.append((
                    pi.frame,
                    f"轨 {trk.number:02d} 前导起点 {pi.timestamp}",
                ))
        for frame, label in sorted(entries):
            self.cmb_edge.addItem(label, frame)
        self.cmb_edge.blockSignals(False)
        if entries:
            self._boundary_frame = self.cmb_edge.currentData()

    # ==================================================================
    # 播放 / 时间尺
    # ==================================================================
    def on_seek(self, frame: int) -> None:
        if self.player is None:
            return
        self.player.seek(frame)
        self.update_readout(frame)

    def on_track_pick(self) -> None:
        rows = self.table.selectionModel().selectedRows()
        if not rows:
            return
        trk = self.sheet.tracks[rows[0].row()]
        frame = trk.start_index.frame
        self.on_seek(frame)
        self.ruler.set_playhead(frame)

    def play(self) -> None:
        if self.player:
            self.player.play()

    def pause(self) -> None:
        if self.player:
            self.player.pause()

    def stop(self) -> None:
        if self.player:
            self.player.stop()
        self._loop_timer.stop()

    def _player_moved(self, frame: int) -> None:
        self.ruler.set_playhead(frame)
        self.update_readout(frame)

    def refresh_playhead(self) -> None:
        if self.player is None:
            return
        f = self.player.position()
        self.ruler.set_playhead(f)
        self.lbl_playpos.setText(
            f"{f} / {self.reader.fmt.nframes} 帧   "
            f"{format_clock(f / self.reader.fmt.framerate)}"
        )
        self.update_readout(f)

    def update_readout(self, frame: int) -> None:
        if self.plan is None or self.sheet is None:
            return
        rate = self.reader.fmt.framerate
        pos = model_mod.locate(self.plan, self.sheet, frame, rate)
        self.lbl_cue_time.setText(
            format_clock(pos.time)
            + f"   (CUE 近似时间戳 {cue_mod.frame_to_timestamp(frame, rate)})"
        )
        self.lbl_frame.setText(
            f"{frame}  /  {self.reader.fmt.nframes}"
        )
        if pos.track_local_frame is not None:
            sign = "+" if pos.track_local_frame >= 0 else ""
            self.lbl_track_time.setText(
                f"{sign}{pos.track_local_frame} 帧  "
                f"({sign}{pos.track_local_frame / rate:+.3f} s, "
                f"相对轨 {pos.track_number:02d} 的 INDEX 01)"
            )
        if pos.region is not None:
            self.lbl_region.setText(
                f"{REGION_LABELS[pos.region.kind]}  "
                f"[{pos.region.start}..{pos.region.end})  "
                f"长 {pos.region.length} 帧"
            )
            if pos.region.target_index is None:
                self.lbl_target.setText(
                    "不写出 — " + (pos.region.drop_reason or "")
                )
            else:
                of = self.plan.outputs[pos.region.target_index]
                self.lbl_target.setText(
                    f"{of.name}  (输出内偏移 {frame - of.start} 帧)"
                )
        if pos.is_lead:
            self.lbl_status.setText("◐ 卷首段: 不属于任何曲目")
            self.lbl_status.setStyleSheet("color:#888;")
        elif pos.is_pregap:
            self.lbl_status.setText("◐ 前导状态: 正式起点之前的铺垫段")
            self.lbl_status.setStyleSheet("color:#d2821e;")
        else:
            self.lbl_status.setText("● 正式曲目段")
            self.lbl_status.setStyleSheet("color:#1e6ec8;")

    # ==================================================================
    # 交界试听 + 循环
    # ==================================================================
    def _edge_changed(self, _idx: int) -> None:
        self._boundary_frame = self.cmb_edge.currentData()

    def preview_boundary(self) -> None:
        if self.player is None or self.cmb_edge.count() == 0:
            return
        # 始终以 combo 当前 data 为准, 不依赖信号回调维护的缓存
        boundary = self.cmb_edge.currentData()
        self._boundary_frame = boundary
        secs = self.spin_seconds.value()
        half = secs * self.reader.fmt.framerate
        lo = max(0, boundary - half)
        hi = min(self.reader.fmt.nframes, boundary + half)
        self._loop_window = (lo, hi)
        self._pre_boundary_pos = self.player.position()
        self.player.seek(lo)
        self.player.play()
        self._loop_timer.start()
        self.log(
            f"交界试听: 边界帧 {boundary}, 窗口 [{lo}..{hi}), "
            f"循环播放; 此时切换拆法声音位置不变"
        )

    def _loop_tick(self) -> None:
        if self.player is None or not hasattr(self, "_loop_window"):
            return
        lo, hi = self._loop_window
        # 用真实出声位置判断; 越过 hi 后重新挂接 sink, 避免旧缓冲把
        # 播放头从 lo 又推回去
        if self.player.position() >= hi:
            self.player.seek(lo)

    def stop_preview(self) -> None:
        self._loop_timer.stop()
        if self.player:
            self.player.pause()
            if self._pre_boundary_pos is not None:
                # 回到试听前的位置, 方便继续工作
                self.player.seek(self._pre_boundary_pos)
                self._pre_boundary_pos = None
        self.log("交界试听停止, 已恢复试听前位置")

    # ==================================================================
    # 导出与校验
    # ==================================================================
    def export_files(self) -> None:
        if self.plan is None or self.reader is None:
            return
        out = QFileDialog.getExistingDirectory(self, "选择分轨输出目录")
        if not out:
            return
        try:
            results = verify_mod.export_plan(self.reader, self.plan, out)
        except Exception as exc:
            QMessageBox.critical(self, "导出失败", str(exc))
            return
        self.export_dir.setText(out)
        self.log(f"导出完成, 共 {len(results)} 个文件 → {out}")
        for r in results:
            self.log(
                f"  {r.name}: 源帧[{r.start}..{r.end}) {r.frames} 帧, "
                f"sha1={r.sha1[:10]}…"
            )
        # 导出后自动读回校验
        self._run_verify(out)

    def verify_files(self) -> None:
        if self.plan is None:
            return
        out = self.export_dir.text()
        if not out or not Path(out).exists():
            out = QFileDialog.getExistingDirectory(
                self, "选择之前导出的目录"
            )
            if not out:
                return
            self.export_dir.setText(out)
        self._run_verify(out)

    def _run_verify(self, out: str) -> None:
        try:
            report = verify_mod.verify_roundtrip(self.reader, self.plan, out)
        except Exception as exc:
            QMessageBox.critical(self, "校验失败", str(exc))
            return
        self.log("— 接回校验 —")
        for line in report.summary().splitlines():
            self.log(line)
        if report.ok:
            QMessageBox.information(self, "接回校验", report.summary())
        else:
            QMessageBox.warning(self, "接回校验发现问题", report.summary())

    # ==================================================================
    def _set_loaded(self, ok: bool) -> None:
        for w in (self.btn_cue, self.btn_play, self.btn_pause,
                  self.btn_stop, self.btn_preview,
                  self.btn_stop_preview, self.btn_export,
                  self.btn_verify, self.rb_current, self.rb_prev,
                  self.chk_lead):
            w.setEnabled(ok)

    def log(self, text: str) -> None:
        self.log_view.appendPlainText(text)

    def closeEvent(self, event):  # noqa: N802
        if self.player is not None:
            self.player.close()
        if self.reader is not None:
            self.reader.close()
        super().closeEvent(event)


def run() -> int:
    import sys
    app = QApplication(sys.argv)
    win = MainWindow()
    win.show()
    return app.exec()
