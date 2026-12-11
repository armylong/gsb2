"""Current-RSS sampling used by the benchmark.

``resource.getrusage().ru_maxrss`` is a high-water mark, so subtracting a
baseline from it is meaningless once the process has peaked.  This module reads
the *current* resident set size instead: ``/proc/self/statm`` on Linux and
``task_info`` on macOS.  A :class:`RssSampler` tracks both the peak and the
baseline so the caller can report the extra memory attributable to one stage.
"""

from __future__ import annotations

import ctypes
import ctypes.util
import os
import platform
import sys
import threading
import time


def current_rss() -> int:
    """Resident set size of this process in bytes."""
    system = platform.system()
    if system == "Linux":
        with open("/proc/self/statm", "r") as fh:
            pages = int(fh.read().split()[1])
        return pages * os.sysconf("SC_PAGE_SIZE")
    if system == "Darwin":
        return _darwin_rss()
    # Fallback: at least monotonic and bounded.
    import resource
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss


if platform.system() == "Darwin":  # pragma: no branch
    class _MachTaskBasicInfo(ctypes.Structure):
        _fields_ = [
            ("virtual_size", ctypes.c_uint64),
            ("resident_size", ctypes.c_uint64),
            ("resident_size_max", ctypes.c_uint64),
            ("user_time", ctypes.c_uint64),   # time_value_t (2x int32) padded
            ("system_time", ctypes.c_uint64),
            ("policy", ctypes.c_int32),
            ("suspend_count", ctypes.c_int32),
        ]

    _MACH_TASK_BASIC_INFO = 20
    _libc = ctypes.CDLL(ctypes.util.find_library("System") or "/usr/lib/libSystem.dylib")
    _libc.mach_task_self.restype = ctypes.c_uint32
    _libc.task_info.argtypes = [ctypes.c_uint32, ctypes.c_int,
                                ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint32)]

    def _darwin_rss() -> int:
        info = _MachTaskBasicInfo()
        count = ctypes.c_uint32(
            ctypes.sizeof(_MachTaskBasicInfo) // ctypes.sizeof(ctypes.c_int32))
        kr = _libc.task_info(_libc.mach_task_self(), _MACH_TASK_BASIC_INFO,
                             ctypes.byref(info), ctypes.byref(count))
        if kr != 0:
            raise OSError(f"task_info failed: {kr}")
        return int(info.resident_size)


class RssSampler:
    """Samples current RSS on a background thread and records the peak."""

    def __init__(self, interval: float = 0.002):
        self.interval = interval
        self.baseline = 0
        self.peak = 0
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True)

    def _run(self):
        while not self._stop.is_set():
            rss = current_rss()
            if rss > self.peak:
                self.peak = rss
            time.sleep(self.interval)

    def __enter__(self):
        self.baseline = current_rss()
        self.peak = self.baseline
        self._thread.start()
        return self

    def __exit__(self, *exc):
        self._stop.set()
        self._thread.join()
        self.peak = max(self.peak, current_rss())

    @property
    def extra_peak(self) -> int:
        return max(0, self.peak - self.baseline)
