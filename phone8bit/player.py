"""同一位置试听引擎。

四条音轨 (原音 + 三种八位结果) 共用一个播放头: 切换音轨时保持当前
采样位置继续播放, 保证“从同一位置试听”。底层为 QAudioSink, PCM 16bit
mono 8 kHz, 用 QIODevice 按需喂数据。

播放头口径 (采样数):
    played = (已被后端拉走的有效音频字节 - 后端缓冲中尚未播出的字节) / 2
拉走字节由 pull 设备实际 readData 的字节数累计, 尾部补的静音不计入。
"""

from __future__ import annotations

import numpy as np
from PySide6.QtCore import QIODevice, QObject, QTimer, Signal
from PySide6.QtMultimedia import QAudioFormat, QAudioSink

from . import TARGET_SAMPLE_RATE

BYTES_PER_SAMPLE = 2


class _PullDevice(QIODevice):
    """按音频后端请求的字节数从当前轨道取数, 不足补零。"""

    def __init__(self, engine: "AudioEngine"):
        super().__init__()
        self._engine = engine

    def readData(self, maxlen: int) -> bytes:  # noqa: N802 (Qt 命名)
        return self._engine._pull_bytes(maxlen)

    def writeData(self, data) -> int:  # noqa: N802
        return 0


class AudioEngine(QObject):
    positionChanged = Signal(int)   # 当前播放头 (采样索引)
    stateChanged = Signal(str)      # playing / paused / stopped
    trackChanged = Signal(str)
    endReached = Signal()

    def __init__(self, parent: QObject | None = None):
        super().__init__(parent)
        fmt = QAudioFormat()
        fmt.setSampleRate(TARGET_SAMPLE_RATE)
        fmt.setChannelCount(1)
        fmt.setSampleFormat(QAudioFormat.SampleFormat.Int16)
        self._fmt = fmt
        self._sink = QAudioSink(fmt, parent)
        self._sink.setBufferSize(8192)
        self._device = _PullDevice(self)
        self._device.open(QIODevice.OpenModeFlag.ReadOnly)

        self._tracks: dict[str, np.ndarray] = {}
        self._current = ""
        self._cursor = 0          # 下一个要喂给后端的有效采样索引
        self._paused_at = 0       # 暂停/停止时锁定的播放头
        self._playing = False
        self._end_scheduled = False

        self._timer = QTimer(self)
        self._timer.setInterval(40)
        self._timer.timeout.connect(self._emit_position)
        self._sink.stateChanged.connect(self._on_sink_state)

    # ---- 轨道管理 ---------------------------------------------------------

    def set_tracks(self, tracks: dict[str, np.ndarray]) -> None:
        """整体替换四条音轨, 长度不一致时直接报错 (应共用同一输入)。"""
        lengths = {a.size for a in tracks.values()}
        if len(lengths) > 1:
            raise ValueError(f"音轨长度不一致, 无法共用播放头: {lengths}")
        self.stop()
        self._tracks = {
            name: np.ascontiguousarray(data, dtype=np.int16)
            for name, data in tracks.items()
        }
        self._cursor = 0
        self._paused_at = 0

    def track_names(self) -> list[str]:
        return list(self._tracks)

    def current_track(self) -> str:
        return self._current

    def select_track(self, name: str) -> None:
        if name not in self._tracks:
            raise KeyError(f"没有这条音轨: {name!r}")
        was_playing = self._playing
        if was_playing:
            # 先锁定当前听感位置, 再以该位置重启新轨
            self._paused_at = self.position()
            self._stop_sink()
        self._current = name
        self._cursor = self._paused_at
        if was_playing:
            self._start_sink()
        self.trackChanged.emit(name)

    # ---- 传输控制 ---------------------------------------------------------

    def play(self) -> None:
        if not self._current or not self._tracks:
            return
        if self._cursor >= self.length():
            self._cursor = 0
            self._paused_at = 0
        self._start_sink()

    def pause(self) -> None:
        if self._playing:
            self._paused_at = self.position()
            self._cursor = self._paused_at
            self._stop_sink()
            self.stateChanged.emit("paused")

    def stop(self) -> None:
        if self._playing:
            self._stop_sink()
        self._cursor = 0
        self._paused_at = 0
        self.positionChanged.emit(0)
        self.stateChanged.emit("stopped")

    def seek(self, sample_index: int) -> None:
        was_playing = self._playing
        if was_playing:
            self._stop_sink()
        target = int(np.clip(sample_index, 0, self.length()))
        self._cursor = target
        self._paused_at = target
        self.positionChanged.emit(target)
        if was_playing:
            self._start_sink()

    def length(self) -> int:
        data = self._tracks.get(self._current)
        return data.size if data is not None else 0

    def is_playing(self) -> bool:
        return self._playing

    def position(self) -> int:
        if not self._playing:
            return int(np.clip(self._paused_at, 0, self.length()))
        # 已拉走的有效字节减去后端仍挂着未播出的缓冲字节
        pulled_bytes = self._cursor * BYTES_PER_SAMPLE
        in_flight = max(0, self._sink.bufferSize() - self._sink.bytesAvailable())
        played_bytes = max(0, pulled_bytes - in_flight)
        pos = played_bytes // BYTES_PER_SAMPLE
        return int(np.clip(pos, 0, self.length()))

    # ---- 内部 -------------------------------------------------------------

    def _start_sink(self) -> None:
        self._end_scheduled = False
        self._sink.start(self._device)
        self._playing = True
        self._timer.start()
        self.stateChanged.emit("playing")

    def _stop_sink(self) -> None:
        self._timer.stop()
        self._sink.stop()
        self._playing = False

    def _pull_bytes(self, maxlen: int) -> bytes:
        data = self._tracks.get(self._current)
        if data is None:
            return b"\x00" * maxlen
        remaining = (data.size - self._cursor) * BYTES_PER_SAMPLE
        n_bytes = min(maxlen, max(0, remaining))
        if n_bytes <= 0:
            if not self._end_scheduled:
                self._end_scheduled = True
                QTimer.singleShot(80, self._handle_end)
            return b"\x00" * maxlen
        start = self._cursor
        end = start + n_bytes // BYTES_PER_SAMPLE
        chunk = data[start:end].tobytes()
        self._cursor = end
        if end >= data.size and not self._end_scheduled:
            # 有效数据已全部喂出, 等缓冲播完再收尾
            self._end_scheduled = True
            QTimer.singleShot(120, self._handle_end)
        if n_bytes < maxlen:
            chunk += b"\x00" * (maxlen - n_bytes)
        return chunk

    def _handle_end(self) -> None:
        if self._playing and self._cursor >= self.length():
            self._stop_sink()
            self._paused_at = self.length()
            self._cursor = self.length()
            self.positionChanged.emit(self.length())
            self.stateChanged.emit("stopped")
            self.endReached.emit()

    def _on_sink_state(self, state) -> None:
        if self._playing and state == QAudioSink.State.StoppedState:
            if self._cursor >= self.length():
                self._handle_end()

    def _emit_position(self) -> None:
        self.positionChanged.emit(self.position())
