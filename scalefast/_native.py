"""Low-level ctypes binding to the scalefast C++ engine.

The engine is a plain C++17 shared library exposing an extern "C" ABI; no
Python headers or third-party build dependencies are needed. NumPy arrays
are passed by raw pointer (zero copy) and results are read through pointers
that stay valid until the result set is released.
"""
from __future__ import annotations

import ctypes
import os
import subprocess
import sys
import threading
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
PKG_DIR = Path(__file__).resolve().parent
NATIVE_DIR = PKG_DIR / "native"

DTYPE_INT16 = 0
DTYPE_INT32 = 1
DTYPE_INT64 = 2

MODE_SIGNED_MAX = 0
MODE_SIGNED_MIN = 1
MODE_ABS_MAX = 2

MISSING_PAIR = 0
MISSING_COMPLETE = 1

STATUS_OK = 0
STATUS_NO_WINDOW = 1

OK = 0
ERR_ARG = 1
ERR_OVERFLOW = 2
ERR_INTERNAL = 3

_MEM_LIMIT_BYTES = 160 * 1024 * 1024


class ScaleFastError(RuntimeError):
    """Raised when the native engine rejects a call or fails to load."""


class ScaleSegmentStruct(ctypes.Structure):
    _fields_ = [
        ("start", ctypes.c_int64),
        ("end", ctypes.c_int64),
        ("gain_q", ctypes.c_int64),
        ("offset_q", ctypes.c_int64),
        ("segment_id", ctypes.c_int32),
        ("port_id", ctypes.c_int32),
    ]


class ScaleResultStruct(ctypes.Structure):
    _fields_ = [
        ("best_delta_q", ctypes.c_int64),
        ("best_start", ctypes.c_int64),
        ("best_end", ctypes.c_int64),
        ("tie_count", ctypes.c_int64),
        ("tie_offset", ctypes.c_int64),
        ("gap_count", ctypes.c_int64),
        ("segment_index", ctypes.c_int32),
        ("segment_id", ctypes.c_int32),
        ("port_id", ctypes.c_int32),
        ("span", ctypes.c_int32),
        ("status", ctypes.c_int32),
        ("mode", ctypes.c_int32),
        ("reserved", ctypes.c_int32),
    ]


def library_candidates() -> list[Path]:
    env = os.environ.get("SCALEFAST_LIB")
    if env:
        return [Path(env)]
    name = "libscalefast.dylib" if sys.platform == "darwin" else "libscalefast.so"
    return [NATIVE_DIR / name, ROOT / "build" / name]


def build_library(force: bool = False, asan: bool = False) -> Path:
    script = ROOT / "tools" / "build_native.py"
    cmd = [sys.executable, str(script)]
    if force:
        cmd.append("--force")
    if asan:
        cmd.append("--asan")
    proc = subprocess.run(cmd, cwd=str(ROOT), capture_output=True, text=True)
    if proc.returncode != 0:
        raise ScaleFastError(
            f"native build failed (rc={proc.returncode})\n"
            f"stdout:\n{proc.stdout}\nstderr:\n{proc.stderr}"
        )
    name = "libscalefast_asan.dylib" if sys.platform == "darwin" and asan else (
        "libscalefast_asan.so" if asan else
        ("libscalefast.dylib" if sys.platform == "darwin" else "libscalefast.so")
    )
    return NATIVE_DIR / name


class NativeView:
    """Live view of one result set; releases the native handle on close."""

    def __init__(self, lib: "NativeEngine", handle: int,
                 result_ptr: ctypes.POINTER(ScaleResultStruct),
                 result_count: int,
                 tie_ptr: ctypes.POINTER(ctypes.c_int64),
                 tie_delta_ptr: ctypes.POINTER(ctypes.c_int64),
                 tie_count: int):
        self._lib = lib
        self._handle = handle
        self.result_ptr = result_ptr
        self.result_count = result_count
        self.tie_starts_np = np.ctypeslib.as_array(
            ctypes.cast(tie_ptr, ctypes.POINTER(ctypes.c_int64)),
            shape=(tie_count,),
        ) if tie_count else np.empty(0, dtype=np.int64)
        self.tie_deltas_np = np.ctypeslib.as_array(
            ctypes.cast(tie_delta_ptr, ctypes.POINTER(ctypes.c_int64)),
            shape=(tie_count,),
        ) if tie_count else np.empty(0, dtype=np.int64)
        self._closed = False

    def result(self, index: int) -> ScaleResultStruct:
        return self.result_ptr[index]

    def close(self) -> None:
        if not self._closed:
            self._closed = True
            self._lib.release(self._handle)

    def __enter__(self) -> "NativeView":
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        self.close()


class NativeEngine:
    _instance: "NativeEngine | None" = None
    _instance_lock = threading.Lock()

    def __init__(self) -> None:
        path = None
        for candidate in library_candidates():
            if candidate.exists():
                path = candidate
                break
        if path is None:
            path = build_library()
        try:
            self._lib = ctypes.CDLL(str(path))
        except OSError as exc:
            raise ScaleFastError(f"cannot load native library {path}: {exc}") from exc
        self.path = path
        self._configure()

    @classmethod
    def instance(cls) -> "NativeEngine":
        if cls._instance is None:
            with cls._instance_lock:
                if cls._instance is None:
                    cls._instance = cls()
        return cls._instance

    def _configure(self) -> None:
        L = self._lib
        L.scalefast_compute.argtypes = [
            ctypes.c_void_p,          # raw
            ctypes.c_int32,           # dtype
            ctypes.c_void_p,          # valid
            ctypes.c_int64,           # n
            ctypes.POINTER(ScaleSegmentStruct),
            ctypes.c_int32,           # nseg
            ctypes.POINTER(ctypes.c_int32),
            ctypes.c_int32,           # nspan
            ctypes.POINTER(ctypes.c_int32),
            ctypes.c_int32,           # nreport
            ctypes.c_int64,          # attr_lo
            ctypes.c_int64,           # attr_hi
            ctypes.c_int32,           # mode
            ctypes.c_int32,           # policy
            ctypes.c_int32,           # threads
            ctypes.POINTER(ctypes.c_void_p),
        ]
        L.scalefast_compute.restype = ctypes.c_int

        L.scalefast_results.argtypes = [ctypes.c_void_p,
                                        ctypes.POINTER(ctypes.c_int64)]
        L.scalefast_results.restype = ctypes.POINTER(ScaleResultStruct)
        for name in ("scalefast_tie_starts", "scalefast_tie_deltas"):
            fn = getattr(L, name)
            fn.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_int64)]
            fn.restype = ctypes.POINTER(ctypes.c_int64)

        L.scalefast_release.argtypes = [ctypes.c_void_p]
        L.scalefast_release.restype = None
        L.scalefast_error.argtypes = []
        L.scalefast_error.restype = ctypes.c_char_p
        L.scalefast_version.argtypes = []
        L.scalefast_version.restype = ctypes.c_char_p
        for name in ("scalefast_tracked_current_bytes",
                     "scalefast_tracked_peak_bytes"):
            getattr(L, name).argtypes = []
            getattr(L, name).restype = ctypes.c_int64
        L.scalefast_tracked_reset.argtypes = []
        L.scalefast_tracked_reset.restype = None

    def version(self) -> str:
        return self._lib.scalefast_version().decode("ascii")

    def error_string(self) -> str:
        raw = self._lib.scalefast_error()
        return raw.decode("utf-8", "replace") if raw else "unknown native error"

    def release(self, handle: int) -> None:
        self._lib.scalefast_release(ctypes.c_void_p(handle))

    def tracked_peak_bytes(self) -> int:
        return int(self._lib.scalefast_tracked_peak_bytes())

    def tracked_current_bytes(self) -> int:
        return int(self._lib.scalefast_tracked_current_bytes())

    def tracked_reset(self) -> None:
        self._lib.scalefast_tracked_reset()

    def compute(self, raw: np.ndarray, valid: np.ndarray,
                segments: list[ScaleSegmentStruct] | ctypes.Array,
                spans: np.ndarray, *, report_indices: np.ndarray | None = None,
                attr_lo: int = 0, attr_hi: int | None = None,
                mode: int = MODE_SIGNED_MAX,
                missing_policy: int = MISSING_PAIR,
                threads: int = 0) -> NativeView:
        n = int(raw.shape[0])
        if attr_hi is None:
            attr_hi = n

        if isinstance(segments, list):
            seg_arr = (ScaleSegmentStruct * len(segments))(*segments)
        else:
            seg_arr = segments
        nseg = len(seg_arr)

        span_arr = np.ascontiguousarray(spans, dtype=np.int32)
        if span_arr.ndim != 1 or span_arr.size == 0:
            raise ScaleFastError("spans must be a non-empty 1-D array")

        if report_indices is None:
            report_ptr = None
            nreport = 0
        else:
            rep_arr = np.ascontiguousarray(report_indices, dtype=np.int32)
            report_ptr = rep_arr.ctypes.data_as(ctypes.POINTER(ctypes.c_int32))
            nreport = int(rep_arr.size)

        dtype_code = {
            np.int16: DTYPE_INT16,
            np.int32: DTYPE_INT32,
            np.int64: DTYPE_INT64,
        }.get(raw.dtype.type)
        if dtype_code is None:
            raise ScaleFastError(
                f"raw must be a signed integer numpy array (int16/int32/int64), "
                f"got {raw.dtype}")

        handle = ctypes.c_void_p(0)
        rc = self._lib.scalefast_compute(
            ctypes.c_void_p(raw.ctypes.data),
            dtype_code,
            ctypes.c_void_p(valid.ctypes.data),
            n,
            ctypes.cast(seg_arr, ctypes.POINTER(ScaleSegmentStruct)),
            nseg,
            span_arr.ctypes.data_as(ctypes.POINTER(ctypes.c_int32)),
            int(span_arr.size),
            report_ptr,
            nreport,
            int(attr_lo), int(attr_hi),
            int(mode), int(missing_policy), int(threads),
            ctypes.byref(handle),
        )
        if rc != OK:
            raise ScaleFastError(f"scalefast_compute failed rc={rc}: "
                                f"{self.error_string()}")
        if not handle.value:
            raise ScaleFastError("native engine returned a null result set")

        count = ctypes.c_int64(0)
        res_ptr = self._lib.scalefast_results(
            handle, ctypes.byref(count))
        tie_count = ctypes.c_int64(0)
        tie_ptr = self._lib.scalefast_tie_starts(
            handle, ctypes.byref(tie_count))
        delta_count = ctypes.c_int64(0)
        delta_ptr = self._lib.scalefast_tie_deltas(
            handle, ctypes.byref(delta_count))
        if tie_count.value != delta_count.value:
            raise ScaleFastError("tie start/delta array length mismatch")

        return NativeView(
            self, handle.value, res_ptr, int(count.value),
            tie_ptr, delta_ptr, int(tie_count.value),
        )


def engine() -> NativeEngine:
    return NativeEngine.instance()
