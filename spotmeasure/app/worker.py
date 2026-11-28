"""拟合后台线程，避免 least_squares 阻塞界面。"""

from __future__ import annotations

import traceback

import numpy as np
from PySide6.QtCore import QObject, QThread, Signal, Slot

from ..fitter import analyze_region
from ..models import FitSettings, RegionResult, Roi


class FitWorker(QObject):
    requested = Signal(str, object, object, object)  # rid, image, roi, settings
    finished = Signal(str, object)                   # rid, RegionResult
    failed = Signal(str, str)

    def __init__(self):
        super().__init__()
        self.requested.connect(self._run)
        self._thread = QThread()
        self.moveToThread(self._thread)
        self._thread.start()

    @Slot(str, object, object, object)
    def _run(self, rid: str, image: np.ndarray, roi: Roi, settings: FitSettings):
        try:
            result: RegionResult = analyze_region(image, roi, settings)
        except Exception:  # 拟合内部已兜底，这里防止线程崩溃
            self.failed.emit(rid, traceback.format_exc())
            return
        self.finished.emit(rid, result)

    def shutdown(self):
        self._thread.quit()
        self._thread.wait(3000)
