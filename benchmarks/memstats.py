"""Peak resident-memory sampling for the benchmark.

The acceptance budget speaks about *peak extra memory* of the whole workflow,
so Python-side allocations (tracemalloc) are not enough: the native index lives
outside Python's allocator.  This module samples the process resident size
(`task_info` on macOS, `/proc/self/statm` elsewhere) from a background thread
and reports the increase over a baseline.  A fallback to `resource.getrusage`
keeps the tool usable on unusual platforms.
"""

from __future__ import annotations

import ctypes
import ctypes.util
import os
import platform
import resource
import sys
import threading
import time

__all__ = ["resident_bytes", "PeakSampler"]


def _macos_rss() -> int:
    libc = ctypes.CDLL(ctypes.util.find_library("System"))
    # mach_task_basic_info: size, resident_size, resident_size_max, ...
    class TaskBasicInfo(ctypes.Structure):
        _fields_ = [
            ("virtual_size", ctypes.c_uint64),
            ("resident_size", ctypes.c_uint64),
            ("resident_size_max", ctypes.c_uint64),
            ("user_time", ctypes.c_uint32),
            ("system_time", ctypes.c_uint32),
            ("policy", ctypes.c_int),
            ("suspend_count", ctypes.c_int),
        ]

    info = TaskBasicInfo()
    count = ctypes.c_uint32(ctypes.sizeof(info) // ctypes.sizeof(ctypes.c_int))
    # MACH_TASK_BASIC_INFO = 20
    libc.task_info.argtypes = [ctypes.c_uint32, ctypes.c_uint32,
                               ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint32)]
    libc.task_info.restype = ctypes.c_int
    result = libc.task_info(ctypes.c_uint32(0), ctypes.c_uint32(20),
                            ctypes.byref(info), ctypes.byref(count))
    if result != 0:
        raise OSError("task_info failed")
    return int(info.resident_size)


def _linux_rss() -> int:
    with open("/proc/self/statm", "r", encoding="ascii") as stream:
        fields = stream.read().split()
    return int(fields[1]) * os.sysconf("SC_PAGE_SIZE")


def resident_bytes() -> int:
    """Current resident set size in bytes."""
    if platform.system() == "Darwin":
        try:
            return _macos_rss()
        except (OSError, AttributeError):
            pass
    elif sys.platform.startswith("linux"):
        try:
            return _linux_rss()
        except (OSError, ValueError, IndexError):
            pass
    usage = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return usage if platform.system() == "Darwin" else usage * 1024


class PeakSampler:
    """Background sampler of resident memory; start()/stop() bracket a section."""

    def __init__(self, interval: float = 0.004) -> None:
        self.interval = interval
        self.baseline = 0
        self.peak = 0
        self._stop = threading.Event()
        self._thread = None
        self._fallback_peak = 0

    def start(self) -> "PeakSampler":
        self.baseline = resident_bytes()
        self.peak = self.baseline
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, daemon=True)
        self._thread.start()
        return self

    def _loop(self) -> None:
        while not self._stop.wait(self.interval):
            try:
                value = resident_bytes()
            except OSError:
                value = 0
            if value > self.peak:
                self.peak = value

    def stop(self) -> float:
        """Stop sampling and return the peak extra bytes over the baseline."""
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=1.0)
        value = resident_bytes()
        if value > self.peak:
            self.peak = value
        return max(0, self.peak - self.baseline)

    def __enter__(self):
        return self.start()

    def __exit__(self, *exc):
        self.extra = self.stop()
        return False
