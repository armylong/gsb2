"""Low-level ctypes binding to the toolscan C++ engine.

The engine is a small C++17 shared library exposing a stable ``extern "C"``
ABI; no pybind11 or Python headers are needed.  NumPy arrays are passed by
raw pointer (zero copy) and the caller (``toolscan.api``) owns every output
buffer.  The engine keeps no global per-batch state.
"""
from __future__ import annotations

import ctypes
import os
import subprocess
import sys
import threading
from dataclasses import dataclass
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
PKG_DIR = Path(__file__).resolve().parent
NATIVE_DIR = PKG_DIR / "native"

# Must match ToolscanDtype in cpp/tool_core.h.
DTYPE_CODES = {
    np.int8: 0,
    np.int16: 1,
    np.int32: 2,
    np.int64: 3,
    np.uint8: 4,
    np.uint16: 5,
    np.uint32: 6,
    np.bool_: 4,  # bool is one byte; read as uint8
}

ORIENT_FORWARD = 0
ORIENT_REVERSE = 1

STATUS_OK = 0
STATUS_EMPTY = 1

RC_OK = 0
RC_ERR_ARG = -1
RC_ERR_INTERNAL = -2


class ToolScanError(RuntimeError):
    """Raised when the native engine cannot be loaded or rejects a call."""


@dataclass
class NativeArrays:
    """Output arrays filled by one native call (caller-visible results)."""

    safety: np.ndarray      # int64  [Q] signed clearance at the winner
    point_index: np.ndarray  # int64  [Q] winning array index (-1 empty)
    point_grid: np.ndarray  # int64  [Q] winning physical grid z (-1 empty)
    offset: np.ndarray     # int32  [Q] winning tool offset k (-1 empty)
    tie_count: np.ndarray   # int32  [Q] number of equal-best candidates
    tie: np.ndarray         # uint8  [Q] 1 iff tie_count >= 2
    status: np.ndarray      # uint8  [Q] 0 ok / 1 empty


def library_candidates() -> list[Path]:
    env = os.environ.get("TOOLSCAN_LIB")
    if env:
        return [Path(env)]
    name = "libtoolscan.dylib" if sys.platform == "darwin" else "libtoolscan.so"
    return [NATIVE_DIR / name, ROOT / "build" / name]


def build_library(force: bool = False) -> Path:
    script = ROOT / "tools" / "build_native.py"
    cmd = [sys.executable, str(script)]
    if force:
        cmd.append("--force")
    proc = subprocess.run(cmd, cwd=str(ROOT), capture_output=True, text=True)
    if proc.returncode != 0:
        raise ToolScanError(
            f"native build failed (rc={proc.returncode})\n"
            f"stdout:\n{proc.stdout}\nstderr:\n{proc.stderr}"
        )
    name = "libtoolscan.dylib" if sys.platform == "darwin" else "libtoolscan.so"
    return NATIVE_DIR / name


class NativeEngine:
    """Process-wide singleton wrapping the loaded shared library."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._lib: ctypes.CDLL | None = None
        self._path: Path | None = None
        self._configure()

    def _configure(self) -> None:
        lib = None
        path = None
        broken = False
        for cand in library_candidates():
            if cand.exists():
                try:
                    lib = ctypes.CDLL(str(cand))
                    path = cand
                    break
                except OSError:
                    broken = True
                    lib = None
        if lib is None:
            # Missing or unloadable (e.g. wrong arch / stale build): rebuild.
            path = build_library(force=broken)
            lib = ctypes.CDLL(str(path))
        self._lib = lib
        self._path = path
        # Every pointer parameter is accepted as a raw void pointer; the
        # Python layer passes ``arr.ctypes.data`` (or None for valid=NULL).
        lib.toolscan_scan.argtypes = [
            ctypes.c_void_p,   # heights
            ctypes.c_int,      # h_dtype
            ctypes.c_int64,    # n
            ctypes.c_void_p,   # valid
            ctypes.c_void_p,   # tool_width (int32*)
            ctypes.c_void_p,   # tool_start (int64*)
            ctypes.c_void_p,   # tool_prof (int32*)
            ctypes.c_int,      # k_tools
            ctypes.c_int64,    # prof_len
            ctypes.c_void_p,   # q_tool
            ctypes.c_void_p,   # q_pos
            ctypes.c_int64,    # q
            ctypes.c_int,      # orientation
            ctypes.c_int,      # threads
            ctypes.c_void_p,   # out_safety
            ctypes.c_void_p,   # out_point
            ctypes.c_void_p,   # out_grid
            ctypes.c_void_p,   # out_offset
            ctypes.c_void_p,   # out_tie_cnt
            ctypes.c_void_p,   # out_tie
            ctypes.c_void_p,   # out_status
        ]
        lib.toolscan_scan.restype = ctypes.c_int
        lib.toolscan_version.argtypes = []
        lib.toolscan_version.restype = ctypes.c_char_p
        lib.toolscan_last_threads.argtypes = []
        lib.toolscan_last_threads.restype = ctypes.c_int

    @property
    def path(self) -> str:
        return str(self._path) if self._path else "?"

    def version(self) -> str:
        return self._lib.toolscan_version().decode("utf-8")

    def last_threads(self) -> int:
        return int(self._lib.toolscan_last_threads())

    def scan(
        self,
        heights: np.ndarray,
        height_dtype_code: int,
        valid: np.ndarray | None,
        tool_width: np.ndarray,
        tool_start: np.ndarray,
        tool_prof: np.ndarray,
        q_tool: np.ndarray,
        q_pos: np.ndarray,
        orientation: int,
        threads: int,
    ) -> NativeArrays:
        q = int(q_pos.shape[0])
        out = NativeArrays(
            safety=np.empty(q, dtype=np.int64),
            point_index=np.empty(q, dtype=np.int64),
            point_grid=np.empty(q, dtype=np.int64),
            offset=np.empty(q, dtype=np.int32),
            tie_count=np.empty(q, dtype=np.int32),
            tie=np.empty(q, dtype=np.uint8),
            status=np.empty(q, dtype=np.uint8),
        )

        def ptr(arr: np.ndarray | None):
            if arr is None:
                return None
            return ctypes.c_void_p(arr.ctypes.data)

        rc = self._lib.toolscan_scan(  # type: ignore[union-attr]
            ctypes.c_void_p(heights.ctypes.data),
            ctypes.c_int(height_dtype_code),
            ctypes.c_int64(heights.shape[0]),
            ptr(valid),
            ptr(tool_width),
            ptr(tool_start),
            ptr(tool_prof),
            ctypes.c_int(tool_width.shape[0]),
            ctypes.c_int64(tool_prof.shape[0]),
            ptr(q_tool),
            ptr(q_pos),
            ctypes.c_int64(q),
            ctypes.c_int(orientation),
            ctypes.c_int(threads),
            ptr(out.safety),
            ptr(out.point_index),
            ptr(out.point_grid),
            ptr(out.offset),
            ptr(out.tie_count),
            ptr(out.tie),
            ptr(out.status),
        )
        if rc == RC_ERR_ARG:
            raise ToolScanError(
                "toolscan_scan rejected the arguments (null pointer, "
                "unsupported dtype or inconsistent tool descriptors)"
            )
        if rc != RC_OK:
            raise ToolScanError(f"toolscan_scan failed with code {rc}")
        return out


_ENGINE: NativeEngine | None = None
_ENGINE_LOCK = threading.Lock()


def engine() -> NativeEngine:
    """Return the process-wide native engine, building the library if needed."""
    global _ENGINE
    if _ENGINE is None:
        with _ENGINE_LOCK:
            if _ENGINE is None:
                _ENGINE = NativeEngine()
    return _ENGINE


def dtype_code(arr: np.ndarray) -> int:
    try:
        return DTYPE_CODES[arr.dtype.type]
    except KeyError:
        raise ToolScanError(
            f"unsupported integer dtype {arr.dtype}; supported: "
            "int8/int16/int32/int64/uint8/uint16/uint32/bool"
        ) from None
