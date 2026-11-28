"""立体声试听输出: 用 QtMultimedia 播放内存里的 float32 数据, 原样走源采样率."""

from __future__ import annotations

import numpy as np
from PySide6.QtCore import QBuffer, QByteArray, QIODevice, QObject, QTimer
from PySide6.QtMultimedia import QAudioFormat, QAudioSink, QMediaDevices


def to_pcm16(samples: np.ndarray) -> bytes:
    """(N, C) float -> 交错 16bit PCM little-endian, 同时做峰值限幅."""
    x = np.asarray(samples, dtype=np.float64)
    if x.ndim == 1:
        x = x[:, None]
    peak = float(np.max(np.abs(x))) if x.size else 0.0
    limit = 0.999
    if peak > limit:
        x = x * (limit / peak)
    q = np.clip(np.rint(x * 32767.0), -32768, 32767).astype("<i2")
    return np.ascontiguousarray(q).tobytes()


class Player(QObject):
    """一次只播一份; 点播放即换源, 位置回调用于时间轴游标."""

    def __init__(self, parent=None):
        super().__init__(parent)
        self._sink: QAudioSink | None = None
        self._buf: QBuffer | None = None
        self._data = QByteArray()
        self._timer = QTimer(self)
        self._timer.setInterval(25)
        self._timer.timeout.connect(self._tick)
        self._t0 = 0.0
        self._elapsed = 0.0
        self._dur = 0.0
        self._start = 0.0
        self.playing = False
        self.on_position = None  # callable(seconds)
        self.on_finished = None  # callable()
        self._format = None
        self._queued: tuple | None = None

    # ------------------------------------------------------------------
    def available(self) -> bool:
        return QMediaDevices.defaultAudioOutput() is not None

    def device_name(self) -> str:
        d = QMediaDevices.defaultAudioOutput()
        return d.description() if d else "无输出设备"

    def duration(self) -> float:
        return self._dur

    def position(self) -> float:
        if not self.playing:
            return self._elapsed
        import time

        return min(self._dur, self._elapsed + (time.perf_counter() - self._t0))

    def play(self, samples: np.ndarray, sample_rate: int, start: float = 0.0) -> None:
        self.stop()
        x = np.asarray(samples, dtype=np.float64)
        if x.ndim == 1:
            x = x[:, None]
        channels = x.shape[1]
        self._dur = x.shape[0] / float(sample_rate)
        offset = int(np.clip(start, 0.0, self._dur) * sample_rate)
        if offset >= x.shape[0] - 8:
            offset = 0
        x = x[offset:]
        nbytes = x.shape[0] * channels * 2
        if nbytes == 0:
            return
        fmt = QAudioFormat()
        fmt.setSampleRate(int(sample_rate))
        fmt.setChannelCount(int(channels))
        fmt.setSampleFormat(QAudioFormat.SampleFormat.Int16)
        dev = QMediaDevices.defaultAudioOutput()
        if dev is None:
            return
        if not dev.isFormatSupported(fmt):
            self._format = None
            self._queued = None
            return
        self._format = fmt
        self._data = QByteArray(to_pcm16(x))
        self._buf = QBuffer(self)
        self._buf.setData(self._data)
        self._buf.open(QIODevice.OpenModeFlag.ReadOnly)
        self._sink = QAudioSink(dev, fmt, self)
        self._sink.setVolume(0.85)
        self._sink.start(self._buf)
        self._start = offset / float(sample_rate)
        self._elapsed = self._start
        import time

        self._t0 = time.perf_counter()
        self.playing = True
        self._timer.start()

    def stop(self) -> None:
        if self.playing:
            self._elapsed = self.position()
        if self._sink is not None:
            try:
                self._sink.stop()
            except RuntimeError:
                pass
            self._sink.deleteLater()
            self._sink = None
        if self._buf is not None:
            self._buf.close()
            self._buf.deleteLater()
            self._buf = None
        if self._timer.isActive():
            self._timer.stop()
        self.playing = False

    def _tick(self) -> None:
        pos = self.position()
        if self.on_position is not None:
            self.on_position(pos)
        if pos >= self._dur - 1e-4:
            self.stop()
            self._elapsed = 0.0
            if self.on_finished is not None:
                self.on_finished()
