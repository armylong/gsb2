"""Qt 后台线程包装: 检测与导出都不在 GUI 线程里跑。"""

from __future__ import annotations

from PySide6.QtCore import QThread, Signal

from .detect import DetectParams, analyze_video
from .export import export_video
from .model import DefectTable


class DetectWorker(QThread):
    progress = Signal(float, str)
    finished_ok = Signal(object, list, list, object, list)  # defects, objects, highlights, meta, indices
    failed = Signal(str)

    def __init__(self, video_path: str, params: DetectParams, parent=None):
        super().__init__(parent)
        self.video_path = video_path
        self.params = params
        self._cancel = False

    def cancel(self):
        self._cancel = True

    def run(self):
        try:
            defects, objects, highlights, meta, indices = analyze_video(
                self.video_path, self.params,
                progress_cb=lambda p, m: self.progress.emit(p, m),
                cancel_cb=lambda: self._cancel,
            )
            self.finished_ok.emit(defects, objects, highlights, meta, indices)
        except Exception as exc:  # noqa: BLE001 - 要把错误送回 UI
            self.failed.emit(str(exc))


class ExportWorker(QThread):
    progress = Signal(float, str)
    finished_ok = Signal(str)
    failed = Signal(str)

    def __init__(self, table: DefectTable, output_path: str, crf: int = 16, parent=None):
        super().__init__(parent)
        self.table = table
        self.output_path = output_path
        self.crf = crf
        self._cancel = False

    def cancel(self):
        self._cancel = True

    def run(self):
        try:
            path = export_video(
                self.table, self.output_path, crf=self.crf,
                progress_cb=lambda p, m: self.progress.emit(p, m),
                cancel_cb=lambda: self._cancel,
            )
            self.finished_ok.emit(str(path))
        except Exception as exc:  # noqa: BLE001
            self.failed.emit(str(exc))


class LoadSampleWorker(QThread):
    """生成样片也放后台 (要跑一次 x264 编码)。"""

    finished_ok = Signal(str, object)
    failed = Signal(str)

    def __init__(self, out_path: str, with_audio: bool = True, parent=None):
        super().__init__(parent)
        self.out_path = out_path
        self.with_audio = with_audio

    def run(self):
        try:
            from .sample import generate_sample
            spec = generate_sample(self.out_path, with_audio=self.with_audio)
            self.finished_ok.emit(self.out_path, spec)
        except Exception as exc:  # noqa: BLE001
            self.failed.emit(str(exc))
