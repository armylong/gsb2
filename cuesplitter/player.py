"""QAudioSink 拉模式播放器。

关键设计: 播放位置只存在本类的 ``self._pos`` (源 WAV 帧号) 上,
:class:`StreamDevice` 每次被音频回调拉取时从这个位置读数据。
切换拆法/拖动时间尺只改变 *归属标注*, 不动 ``_pos``; 因此在两种拆法
之间来回切, 正在播放的原始声音不会跳到另一个时间点。

播放头计算
----------
后端会一次拉走一大块缓冲, 设备读指针领先于真实出声位置。真实播放头 =
设备已读帧 - sink 内部尚未处理的字节折算的帧数 (processedUSecs 口径)。
暂停/seek 时以这个真实位置为准, 不会因缓冲而跳变。
"""

from __future__ import annotations

from PySide6.QtCore import QIODevice, QTimer, Qt, Signal
from PySide6.QtMultimedia import QAudioFormat, QAudioSink

from . import wavio

# 每次回调喂 20ms, 延迟和流畅度的折中
CHUNK_MS = 20
UPDATE_MS = 33


class StreamDevice(QIODevice):
    """音频后端的拉取源: readData 时按当前帧位置从 WAV 取 PCM16。

    PySide6 的 QAudioSink 拉模式依赖设备发出 :meth:`readyRead` 才会回头
    调 ``readData``; 单纯 open() 不会触发任何拉取, 因此构造和每次 seek
    后都要主动发一次信号。
    """

    def __init__(self, reader: wavio.WaveReader, parent=None):
        super().__init__(parent)
        self._reader = reader
        self._pos = 0
        self._finished_announced = False
        self.underrun = False
        self._open_ok = self.open(QIODevice.OpenModeFlag.ReadOnly)
        if not self._open_ok:
            raise RuntimeError("音频流设备打开失败")
        # 告诉后端: 从头就有整卷数据可读
        self.readyRead.emit()

    def set_pos(self, frame: int) -> None:
        self._pos = max(0, min(frame, self._reader.fmt.nframes))
        self._finished_announced = False
        self.underrun = False
        self.readyRead.emit()

    def reset_finished(self) -> None:
        """允许文件尾信号再次发出 (新一轮 start 前调用)。"""
        self._finished_announced = False

    def pos_frames(self) -> int:
        return self._pos

    def bytesAvailable(self) -> int:  # noqa: N802
        remaining = self._reader.fmt.nframes - self._pos
        return (
            remaining * self._reader.fmt.nchannels * 2
            + super().bytesAvailable()
        )

    def readData(self, maxlen: int) -> bytes:  # noqa: N802 (Qt 命名)
        fmt = self._reader.fmt
        frame_bytes = fmt.nchannels * 2
        want_frames = maxlen // frame_bytes
        want_frames = min(want_frames, fmt.nframes - self._pos)
        if want_frames <= 0 or self._pos >= fmt.nframes:
            if not self._finished_announced:
                self._finished_announced = True
                self.parent_finished()
            # 已到文件尾: 返回空字节, 后端自然进入 IdleState
            return b""
        try:
            raw = self._reader.read_frames(self._pos, want_frames)
        except ValueError:
            self.underrun = True
            return b""
        pcm16, _ch, n = wavio.pcm16_interleaved(raw, fmt)
        self._pos += n
        # 这次读取恰好 (或已经) 抵达文件尾: 立刻通知播放器,
        # 由播放器等 sink 缓冲播尽后收尾。不能等下一次 readData ——
        # 后端可能一次把剩余数据全部拉走, 之后不再发起读取。
        if self._pos >= fmt.nframes and not self._finished_announced:
            self._finished_announced = True
            self.parent_finished()
        # 还有剩余数据就继续通知后端来拉
        if self._pos < self._reader.fmt.nframes:
            self.readyRead.emit()
        return pcm16

    def writeData(self, data) -> int:  # noqa: N802
        return 0

    def parent_finished(self) -> None:
        parent = self.parent()
        if isinstance(parent, AudioPlayer) and parent is not None:
            parent.stream_finished.emit()


class AudioPlayer(QIODevice):
    """对外的播放控制器 (界面只跟这个类打交道)。"""

    positionChanged = Signal(int)   # 当前源 WAV 帧号
    stateChanged = Signal(str)      # playing / paused / stopped
    stream_finished = Signal()

    def __init__(self, reader: wavio.WaveReader):
        super().__init__()
        self._reader = reader
        self._frame_bytes = reader.fmt.nchannels * 2  # 固定输出 16-bit
        qf = QAudioFormat()
        qf.setSampleRate(reader.fmt.framerate)
        qf.setChannelCount(reader.fmt.nchannels)
        qf.setSampleFormat(QAudioFormat.SampleFormat.Int16)
        self._fmt = qf

        self._sink = QAudioSink(qf)
        # 缓冲控制在 ~200ms, 兼顾延迟与不爆音
        self._sink.setBufferSize(
            reader.fmt.framerate // 5 * self._frame_bytes
        )
        self._device = StreamDevice(reader, parent=self)
        self._pos = 0              # 控制器对外的位置 (真实出声帧)
        self._playing = False
        self._at_end = False
        self._run_base_frame = 0   # 本轮 sink.start 时设备读指针所在帧

        self._timer = QTimer(self)
        self._timer.setTimerType(Qt.TimerType.PreciseTimer)
        self._timer.timeout.connect(self._tick)
        self.stream_finished.connect(self._on_finished)

    # ---- 基础控制 -----------------------------------------------------
    def play(self) -> None:
        if self._at_end or self._pos >= self._reader.fmt.nframes:
            self._pos = 0
            self._device.set_pos(0)
            self._at_end = False
        if not self._playing:
            # 复位设备的收尾标志: seek 到尾部再 play 时, 设备可能已经
            # 读过一次文件尾并置位, 不复位则 stream_finished 永远不再发
            self._device.reset_finished()
            self._run_base_frame = self._device.pos_frames()
            self._sink.start(self._device)
            self._playing = True
            self._timer.start(UPDATE_MS)
            self.stateChanged.emit("playing")

    def pause(self) -> None:
        if self._playing:
            self._sync_position()
            self._sink.stop()
            # 以真实出声点重置设备读指针, 恢复后从这里继续
            self._device.set_pos(self._pos)
            self._playing = False
            self._timer.stop()
            self.stateChanged.emit("paused")
            self.positionChanged.emit(self._pos)

    def stop(self) -> None:
        was = self._playing
        if was:
            self._sink.stop()
            self._playing = False
            self._timer.stop()
        self._pos = 0
        self._at_end = False
        self._device.set_pos(0)
        if was:
            self.stateChanged.emit("stopped")
        self.positionChanged.emit(0)

    def seek(self, frame: int) -> None:
        """跳到源 WAV 的绝对帧 (播放中也不中断, 声音立即到新位置)。"""
        frame = max(0, min(frame, self._reader.fmt.nframes))
        self._pos = frame
        self._at_end = False
        self._device.set_pos(frame)
        if self._playing:
            # flush 后端缓冲后重新挂接, 让新位置立刻生效
            self._sink.stop()
            self._device.reset_finished()
            self._run_base_frame = self._device.pos_frames()
            self._sink.start(self._device)
        self.positionChanged.emit(frame)

    def is_playing(self) -> bool:
        return self._playing

    def position(self) -> int:
        if self._playing:
            self._sync_position()
        return self._pos

    def close(self) -> None:
        self._timer.stop()
        if self._playing:
            self._sink.stop()
        self._device.close()

    # ---- 内部 ---------------------------------------------------------
    def _buffered_frames(self) -> int:
        """sink 已拿走但还没出声的帧数。"""
        processed_us = self._sink.processedUSecs()
        processed_bytes = int(
            processed_us * self._fmt.sampleRate()
            * self._frame_bytes / 1_000_000
        )
        # 本轮 start 之后设备被读走的总量
        pulled = self._device.pos_frames() - self._run_base_frame
        pulled_bytes = pulled * self._frame_bytes
        in_buffer = max(0, pulled_bytes - processed_bytes)
        return in_buffer // self._frame_bytes

    def _sync_position(self) -> None:
        """真实出声位置 = 设备读位置 - 缓冲内未处理帧。"""
        heard = self._device.pos_frames() - self._buffered_frames()
        heard = max(self._pos, min(heard, self._reader.fmt.nframes))
        self._pos = heard

    def _tick(self) -> None:
        self._sync_position()
        self.positionChanged.emit(self._pos)
        if self._pos >= self._reader.fmt.nframes and self._at_end:
            self._finish()

    def _on_finished(self) -> None:
        # 设备读到文件尾; 等缓冲里剩余声音播尽再宣布结束。
        # 缓冲约 200ms, 轮询到真实出声位置抵达尾帧即收尾。
        self._at_end = True
        QTimer.singleShot(250, self._drain_check)

    def _drain_check(self) -> None:
        if not self._playing:
            return
        self._sync_position()
        if self._pos >= self._reader.fmt.nframes:
            self._finish()
        elif self._at_end:
            # 缓冲还没播尽, 再等一拍
            QTimer.singleShot(100, self._drain_check)

    def _finish(self) -> None:
        self._sink.stop()
        self._playing = False
        self._timer.stop()
        self._pos = self._reader.fmt.nframes
        self.positionChanged.emit(self._pos)
        self.stateChanged.emit("stopped")
