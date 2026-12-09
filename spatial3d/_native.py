"""
spatial3d._native
-----------------
通过 ctypes 加载并绑定 spatial3d/native/spatial3d_core.c 编译出的本地库。

设计要点:
  * 不依赖 numpy/scipy 或任何第三方包, 仅用标准库 ctypes;
  * 库缺失或源码更新时, 自动调用系统 C 编译器构建一次(结果留在包目录);
  * 批量查询走扁平 ABI(一次 Python->C 封送处理整批), 结果为
    ``(offsets, ids, d2)`` 切片视图所需的 Python 列表;
  * 所有 C 侧内存在调用结束后由 ``s3d_batch_free`` 释放。

若本机没有可用 C 编译器, ``NATIVE_AVAILABLE`` 为 False, 上层会回退到
纯 Python 精确实现(结果仍正确, 仅性能不达标)。
"""

from __future__ import annotations

import ctypes
import os
import shutil
import subprocess
import sys
import threading
from pathlib import Path
from typing import List, Optional, Sequence

PKG_DIR = Path(__file__).resolve().parent
NATIVE_DIR = PKG_DIR / "native"
SOURCE = NATIVE_DIR / "spatial3d_core.c"

_LIB_LOCK = threading.Lock()
_lib: Optional[ctypes.CDLL] = None
_load_error: Optional[str] = None


def _library_candidates() -> List[Path]:
    env_path = os.environ.get("SPATIAL3D_NATIVE_LIB")
    candidates: List[Path] = []
    if env_path:
        candidates.append(Path(env_path))
    if sys.platform == "darwin":
        candidates.append(NATIVE_DIR / "libspatial3d.dylib")
        candidates.append(NATIVE_DIR / "spatial3d_core.dylib")
    elif sys.platform.startswith("win"):
        candidates.append(NATIVE_DIR / "spatial3d_core.dll")
    else:
        candidates.append(NATIVE_DIR / "libspatial3d_core.so")
        candidates.append(NATIVE_DIR / "spatial3d_core.so")
    # 用户缓存目录里的自动构建产物
    cache_root = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache"))
    cache_dir = cache_root / "spatial3d" / "native"
    if sys.platform == "darwin":
        candidates.append(cache_dir / "libspatial3d.dylib")
    elif sys.platform.startswith("win"):
        candidates.append(cache_dir / "spatial3d_core.dll")
    else:
        candidates.append(cache_dir / "libspatial3d_core.so")
    return candidates


def _compile_library() -> Optional[Path]:
    """尝试用系统编译器把 C 源码编译到包目录; 失败则尝试缓存目录。"""
    cc = os.environ.get("CC") or shutil.which("cc") or shutil.which("clang") or shutil.which("gcc")
    if not cc or not SOURCE.exists():
        return None

    common = ["-O3", "-std=c11", "-ffp-contract=off",
              "-fvisibility=hidden", "-fPIC"]
    if sys.platform == "darwin":
        out = NATIVE_DIR / "libspatial3d.dylib"
        cmd = [cc, *common, "-shared", str(SOURCE), "-o", str(out), "-lm"]
    elif sys.platform.startswith("win"):
        out = NATIVE_DIR / "spatial3d_core.dll"
        cmd = [cc, *common, "-shared", str(SOURCE), "-o", str(out)]
    else:
        out = NATIVE_DIR / "libspatial3d_core.so"
        cmd = [cc, *common, "-shared", str(SOURCE), "-o", str(out), "-lm"]

    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
        if proc.returncode == 0 and out.exists():
            return out
        build_err = proc.stderr.strip() or proc.stdout.strip()
    except (OSError, subprocess.SubprocessError) as exc:  # pragma: no cover
        build_err = str(exc)

    # 包目录不可写等情况下, 退到缓存目录构建
    cache_dir = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache")) / "spatial3d" / "native"
    try:
        cache_dir.mkdir(parents=True, exist_ok=True)
        if sys.platform == "darwin":
            cout = cache_dir / "libspatial3d.dylib"
        elif sys.platform.startswith("win"):
            cout = cache_dir / "spatial3d_core.dll"
        else:
            cout = cache_dir / "libspatial3d_core.so"
        cmd_cache = list(cmd)
        cmd_cache[cmd_cache.index("-o") + 1] = str(cout)
        proc = subprocess.run(cmd_cache, capture_output=True, text=True, timeout=120)
        if proc.returncode == 0 and cout.exists():
            return cout
        build_err = (build_err + "\n" + (proc.stderr.strip() or proc.stdout.strip())).strip()
    except (OSError, subprocess.SubprocessError) as exc:
        build_err = (build_err + "\n" + str(exc)).strip()

    global _load_error
    _load_error = f"native core build failed: {build_err}"[:2000]
    return None


def _resolve_library() -> Optional[Path]:
    candidates = _library_candidates()
    # 已有且不比源码旧的库直接用
    for path in candidates:
        try:
            if path.exists() and path.is_file():
                if SOURCE.exists() and path.stat().st_mtime + 1.0 < SOURCE.stat().st_mtime:
                    continue  # 源码更新, 重新构建
                return path
        except OSError:
            continue
    built = _compile_library()
    if built is not None:
        return built
    # 构建失败但存在某个旧库(例如时间戳异常), 仍可尝试加载
    for path in candidates:
        if path.exists() and path.is_file():
            return path
    return None


class _BatchStruct(ctypes.Structure):
    _fields_ = [
        ("nq", ctypes.c_int32),
        ("offsets", ctypes.POINTER(ctypes.c_int64)),
        ("ids", ctypes.POINTER(ctypes.c_int32)),
        ("d2", ctypes.POINTER(ctypes.c_double)),
        ("total", ctypes.c_size_t),
    ]


_BatchPtr = ctypes.POINTER(_BatchStruct)


def _load() -> Optional[ctypes.CDLL]:
    global _lib
    if _lib is not None:
        return _lib
    with _LIB_LOCK:
        if _lib is not None:
            return _lib
        path = _resolve_library()
        if path is None:
            return None
        try:
            lib = ctypes.CDLL(str(path))
        except OSError as exc:
            global _load_error
            _load_error = f"cannot load native library {path}: {exc}"
            return None

        lib.s3d_version.restype = ctypes.c_char_p
        lib.s3d_last_error.restype = ctypes.c_char_p

        lib.s3d_build.argtypes = [
            ctypes.c_int32,
            ctypes.POINTER(ctypes.c_double),
            ctypes.POINTER(ctypes.c_double),
            ctypes.POINTER(ctypes.c_double),
        ]
        lib.s3d_build.restype = ctypes.c_void_p

        lib.s3d_free.argtypes = [ctypes.c_void_p]
        lib.s3d_free.restype = None

        lib.s3d_batch_free.argtypes = [_BatchPtr]
        lib.s3d_batch_free.restype = None

        lib.s3d_radius_batch.argtypes = [
            ctypes.c_void_p, ctypes.c_int32,
            ctypes.POINTER(ctypes.c_double), ctypes.POINTER(ctypes.c_double),
            ctypes.POINTER(ctypes.c_double), ctypes.POINTER(ctypes.c_double),
        ]
        lib.s3d_radius_batch.restype = _BatchPtr

        lib.s3d_box_batch.argtypes = [
            ctypes.c_void_p, ctypes.c_int32,
            ctypes.POINTER(ctypes.c_double), ctypes.POINTER(ctypes.c_double),
            ctypes.POINTER(ctypes.c_double), ctypes.POINTER(ctypes.c_double),
            ctypes.POINTER(ctypes.c_double), ctypes.POINTER(ctypes.c_double),
        ]
        lib.s3d_box_batch.restype = _BatchPtr

        lib.s3d_knn_batch.argtypes = [
            ctypes.c_void_p, ctypes.c_int32,
            ctypes.POINTER(ctypes.c_double), ctypes.POINTER(ctypes.c_double),
            ctypes.POINTER(ctypes.c_double), ctypes.c_int32,
        ]
        lib.s3d_knn_batch.restype = _BatchPtr

        _lib = lib
        return lib


def native_available() -> bool:
    return _load() is not None


def native_info() -> dict:
    lib = _load()
    if lib is None:
        return {"available": False, "error": _load_error or "native library unavailable"}
    try:
        version = lib.s3d_version().decode("utf-8", "replace")
    except Exception:  # pragma: no cover
        version = "unknown"
    return {"available": True, "version": version,
            "library": str(_resolve_library() or "")}


def _last_error(lib: ctypes.CDLL) -> str:
    try:
        raw = lib.s3d_last_error()
        return raw.decode("utf-8", "replace") if raw else "unknown native error"
    except Exception:  # pragma: no cover
        return "unknown native error"


class NativeIndex:
    """C KD-tree 索引的薄封装; 负责数组封送与批量结果解码。"""

    def __init__(self, xs: Sequence[float], ys: Sequence[float], zs: Sequence[float]):
        lib = _load()
        if lib is None:
            raise RuntimeError(_load_error or "native core is unavailable")
        self._lib = lib
        n = len(xs)
        self._n = n
        # ctypes 数组按值复制; C 侧 s3d_build 也会再 memcpy 一份, 调用返回后即可释放
        self._ax = (ctypes.c_double * n)(*xs) if n else (ctypes.c_double * 0)()
        self._ay = (ctypes.c_double * n)(*ys) if n else (ctypes.c_double * 0)()
        self._az = (ctypes.c_double * n)(*zs) if n else (ctypes.c_double * 0)()
        handle = lib.s3d_build(n, self._ax, self._ay, self._az)
        if not handle:
            raise RuntimeError(f"s3d_build failed: {_last_error(lib)}")
        self._handle = handle

    @property
    def n(self) -> int:
        return self._n

    def close(self) -> None:
        handle = getattr(self, "_handle", None)
        if handle:
            self._lib.s3d_free(handle)
            self._handle = None

    def __del__(self):
        try:
            self.close()
        except Exception:
            pass

    def __enter__(self) -> "NativeIndex":
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        self.close()

    # ---- 结果解码 ----
    @staticmethod
    def _decode(res: _BatchPtr, want_d2: bool):
        if not res:
            return None
        b = res.contents
        nq = b.nq
        off = b.offsets
        ids_ptr = b.ids
        d2_ptr = b.d2 if want_d2 else None
        per_query_ids: List[List[int]] = []
        per_query_d2: Optional[List[Optional[List[float]]]] = [] if want_d2 else None
        for j in range(nq):
            s = off[j]
            e = off[j + 1]
            per_query_ids.append(ids_ptr[s:e])
            if want_d2:
                per_query_d2.append(d2_ptr[s:e])  # type: ignore[index]
        return per_query_ids, per_query_d2

    def _call_batch(self, fn_name: str, nq: int, extra_args, want_d2: bool):
        lib = self._lib
        fn = getattr(lib, fn_name)
        res = fn(self._handle, nq, *extra_args)
        if not res:
            raise RuntimeError(f"{fn_name} failed: {_last_error(lib)}")
        try:
            decoded = self._decode(res, want_d2)
        finally:
            lib.s3d_batch_free(res)
        return decoded

    # ---- 三类批量查询 ----
    def radius_batch(self, qx, qy, qz, r2, want_d2=True):
        nq = len(qx)
        aq_x = (ctypes.c_double * nq)(*qx) if nq else (ctypes.c_double * 0)()
        aq_y = (ctypes.c_double * nq)(*qy) if nq else (ctypes.c_double * 0)()
        aq_z = (ctypes.c_double * nq)(*qz) if nq else (ctypes.c_double * 0)()
        ar = (ctypes.c_double * nq)(*r2) if nq else (ctypes.c_double * 0)()
        return self._call_batch(
            "s3d_radius_batch", nq, [aq_x, aq_y, aq_z, ar], want_d2=want_d2,
        )

    def box_batch(self, lx, ly, lz, hx, hy, hz):
        nq = len(lx)
        arrays = [
            (ctypes.c_double * nq)(*v) if nq else (ctypes.c_double * 0)()
            for v in (lx, ly, lz, hx, hy, hz)
        ]
        return self._call_batch("s3d_box_batch", nq, arrays, want_d2=False)

    def knn_batch(self, qx, qy, qz, k: int):
        nq = len(qx)
        aq_x = (ctypes.c_double * nq)(*qx) if nq else (ctypes.c_double * 0)()
        aq_y = (ctypes.c_double * nq)(*qy) if nq else (ctypes.c_double * 0)()
        aq_z = (ctypes.c_double * nq)(*qz) if nq else (ctypes.c_double * 0)()
        return self._call_batch(
            "s3d_knn_batch", nq,
            [aq_x, aq_y, aq_z, ctypes.c_int32(k)], want_d2=True,
        )
