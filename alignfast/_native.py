"""ctypes bridge to native/align_core.cpp.

The module is optional: when the shared library is missing, :mod:`alignfast`
falls back to the pure Python reference (see :mod:`alignfast.reference`).
Build the library with ``python build.py`` at the repository root.

Binding strategy
----------------
All columns travel as ``array.array`` objects and are passed to C by pointer,
so ctypes never boxes or converts a single element.  Output columns are
allocated once per query batch by :mod:`alignfast.core` and filled in place by
the C loop.  This is the reason the fast path keeps Python overhead near
zero: one ``ctypes`` call builds the index, one call answers a whole batch.

The library is looked up in ``alignfast/_lib/alignfast_core.*`` first (the
wheel/install location), then in ``build/`` at the repository root.
"""

from __future__ import annotations

import ctypes
import os
import platform
import shutil
import subprocess
from array import array
from pathlib import Path
from typing import Optional, Sequence

__all__ = ["NativeUnavailable", "NativeCore", "load_native",
           "build_library", "library_name"]


def library_name() -> str:
    if os.name == "nt":
        return "alignfast_core.dll"
    if platform.system() == "Darwin":
        return "alignfast_core.dylib"
    return "alignfast_core.so"


_C_DOUBLE_P = ctypes.POINTER(ctypes.c_double)
_C_INT64_P = ctypes.POINTER(ctypes.c_int64)
_C_U8_P = ctypes.POINTER(ctypes.c_uint8)
_C_INT_P = ctypes.POINTER(ctypes.c_int)


class NativeUnavailable(RuntimeError):
    """Raised when the shared library cannot be built or loaded."""


def _candidate_paths() -> Sequence[Path]:
    env = os.environ.get("ALIGNFAST_LIB")
    if env:
        yield Path(env)  # explicit override for unusual environments
    here = Path(__file__).resolve().parent
    yield here / "_lib" / library_name()
    root = here.parent
    yield root / "build" / library_name()


def load_native() -> Optional["NativeCore"]:
    """Return the loaded native core, or ``None`` when no artifact exists.

    A present but broken artifact raises :class:`NativeUnavailable` instead of
    silently falling back: switching algorithms must be an explicit decision,
    never a side effect of a failed ``dlopen``.
    """
    for path in _candidate_paths():
        if path.is_file():
            try:
                return NativeCore(path)
            except OSError as error:
                raise NativeUnavailable(f"cannot load {path}: {error}") from error
    return None


class NativeCore:
    """Typed wrapper around the exported C functions."""

    def __init__(self, path: Path) -> None:
        self.path = str(path)
        self._lib = ctypes.CDLL(self.path)
        lib = self._lib

        lib.align_index_build.restype = ctypes.c_void_p
        lib.align_index_build.argtypes = [
            _C_DOUBLE_P, _C_DOUBLE_P, _C_INT64_P, ctypes.c_size_t,
            _C_INT64_P, _C_DOUBLE_P, _C_DOUBLE_P, ctypes.c_size_t,
            ctypes.c_double, _C_INT_P,
        ]
        lib.align_index_free.restype = None
        lib.align_index_free.argtypes = [ctypes.c_void_p]
        lib.align_query.restype = ctypes.c_int
        lib.align_query.argtypes = [
            ctypes.c_void_p, _C_DOUBLE_P, _C_INT64_P, ctypes.c_size_t,
            ctypes.c_int, _C_DOUBLE_P, _C_INT64_P, _C_INT64_P,
            _C_U8_P, _C_U8_P, _C_U8_P,
        ]
        lib.align_index_records.restype = ctypes.c_size_t
        lib.align_index_records.argtypes = [ctypes.c_void_p]
        lib.align_index_series.restype = ctypes.c_size_t
        lib.align_index_series.argtypes = [ctypes.c_void_p]
        lib.align_version.restype = ctypes.c_char_p
        lib.align_version.argtypes = []
        self.version = lib.align_version().decode("ascii", "replace")

    def build(self, timestamps, values, series, gaps, max_gap, error_out):
        _check_doubles(timestamps, "timestamps")
        _check_doubles(values, "values")
        _check_int64(series, "series")
        if not (len(timestamps) == len(values) == len(series)):
            raise ValueError("timestamps, values and series must be equal length")
        n_gaps = len(gaps)
        gap_series = array("q", (int(g.series) for g in gaps))
        gap_start = array("d", (g.start for g in gaps))
        gap_end = array("d", (g.end for g in gaps))
        # Keep every array alive until the native call returns; the pointers
        # below come from buffer_info() and do not pin the objects on their own.
        pointers = (_as_double_pointer(timestamps), _as_double_pointer(values),
                    _as_int64_pointer(series),
                    _as_int64_pointer(gap_series) if n_gaps else None,
                    _as_double_pointer(gap_start) if n_gaps else None,
                    _as_double_pointer(gap_end) if n_gaps else None)
        keepalive = (timestamps, values, series, gap_series, gap_start,
                     gap_end, pointers)  # noqa: F841 - lifetime pin only
        return self._lib.align_index_build(
            pointers[0], pointers[1], pointers[2], len(timestamps),
            pointers[3], pointers[4], pointers[5],
            n_gaps, float(max_gap), error_out,
        )

    def query(self, handle, q_time, q_series, mode, out_value, out_position,
              out_right_position, out_kind, out_reason, out_missing) -> int:
        _check_doubles(q_time, "query times")
        _check_int64(q_series, "query series")
        if len(q_time) != len(q_series):
            raise ValueError("query times and series must be equal length")
        # Keep every array alive until the native call returns; the pointers
        # below come from buffer_info() and do not pin the objects on their own.
        pointers = (_as_double_pointer(q_time), _as_int64_pointer(q_series),
                    _as_double_pointer(out_value),
                    _as_int64_pointer(out_position),
                    _as_int64_pointer(out_right_position),
                    _as_uint8_pointer(out_kind),
                    _as_uint8_pointer(out_reason),
                    _as_uint8_pointer(out_missing))
        keepalive = (q_time, q_series, out_value, out_position,
                     out_right_position, out_kind, out_reason, out_missing,
                     pointers)  # noqa: F841 - lifetime pin only
        return self._lib.align_query(
            handle, pointers[0], pointers[1], len(q_time), mode,
            pointers[2], pointers[3], pointers[4], pointers[5], pointers[6],
            pointers[7],
        )

    def free(self, handle) -> None:
        if handle:
            self._lib.align_index_free(handle)

    def n_records(self, handle) -> int:
        return int(self._lib.align_index_records(handle))

    def n_series(self, handle) -> int:
        return int(self._lib.align_index_series(handle))


def _as_double_pointer(values):
    return None if len(values) == 0 else ctypes.cast(
        values.buffer_info()[0], _C_DOUBLE_P)


def _as_int64_pointer(values):
    return None if len(values) == 0 else ctypes.cast(
        values.buffer_info()[0], _C_INT64_P)


def _as_uint8_pointer(values):
    return None if len(values) == 0 else ctypes.cast(
        values.buffer_info()[0], _C_U8_P)


def _check_doubles(values, what: str) -> None:
    if not isinstance(values, array) or values.typecode != "d":
        raise TypeError(f"{what} must be an array.array('d'), got {type(values)!r}")


def _check_int64(values, what: str) -> None:
    if not isinstance(values, array) or values.typecode != "q":
        raise TypeError(f"{what} must be an array.array('q'), got {type(values)!r}")


def _compiler() -> str:
    compiler = os.environ.get("CXX") or shutil.which("clang++") or shutil.which("g++")
    if not compiler:
        raise NativeUnavailable("no C++ compiler found (set CXX or install clang++)")
    return compiler


def _command(compiler: str, source: Path, output: Path,
             arch_flags: Sequence[str], extra_flags: Sequence[str]) -> list[str]:
    command = [compiler, "-O3", "-std=c++17", "-fPIC",
               "-ffp-contract=off", "-fno-math-errno",
               *arch_flags, *extra_flags]
    if os.name == "nt":
        command += ["-shared", "-static-libgcc", "-static-libstdc++"]
    elif platform.system() == "Darwin":
        command += ["-dynamiclib", "-Wl,-dead_strip"]
    else:
        command += ["-shared", "-Wl,--exclude-libs,ALL"]
    command += [str(source), "-o", str(output)]
    return command


def build_library(source_dir: Path, output: Path, *, universal: bool = True,
                  extra_flags: Sequence[str] = ()) -> Path:
    """Compile ``native/align_core.cpp`` into ``output``.

    Uses the system C++ compiler; no Python headers or third-party build
    tooling are involved.  On macOS a universal (arm64 + x86_64) binary is
    attempted first, with a single-architecture fallback.
    """
    source = Path(source_dir) / "align_core.cpp"
    if not source.is_file():
        raise NativeUnavailable(f"missing native source {source}")
    compiler = _compiler()
    output.parent.mkdir(parents=True, exist_ok=True)

    attempts: list[list[str]] = []
    if universal and platform.system() == "Darwin":
        attempts.append(["-arch", "arm64", "-arch", "x86_64"])
    attempts.append([])

    last_error = ""
    for arch_flags in attempts:
        command = _command(compiler, source, output, arch_flags, extra_flags)
        result = subprocess.run(command, capture_output=True, text=True)
        if result.returncode == 0:
            return output
        last_error = (result.stderr or result.stdout).strip()
    raise NativeUnavailable(f"native build failed:\n{last_error}")
