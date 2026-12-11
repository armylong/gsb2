"""regcheck.native —— libregcheck C ABI 的 ctypes 绑定。

只依赖 numpy + ctypes（Python 标准库），不需要 pybind11。
库查找顺序：环境变量 REGCHECK_LIB -> 仓库 build/ 下的产物 -> 系统库路径。
"""
from __future__ import annotations

import ctypes
import os
import sys
from pathlib import Path

import numpy as np

REPO_ROOT = Path(__file__).resolve().parent.parent
BUILD_DIR = REPO_ROOT / "build"


class RegCheckError(RuntimeError):
    """C++ 核心返回参数错误等失败时抛出。"""


class _Candidate(ctypes.Structure):
    _fields_ = [
        ("dx", ctypes.c_int32),
        ("dy", ctypes.c_int32),
        ("valid", ctypes.c_int32),
        ("matches", ctypes.c_int32),
        ("total_checked", ctypes.c_int32),
        ("ratio", ctypes.c_double),
    ]


class _MarkResult(ctypes.Structure):
    _fields_ = [
        ("mark_id", ctypes.c_int32),
        ("status", ctypes.c_int32),
        ("best_count", ctypes.c_int32),
        ("best", ctypes.POINTER(_Candidate)),
        ("valid_candidate_count", ctypes.c_int32),
    ]


class _ResultSet(ctypes.Structure):
    _fields_ = [
        ("count", ctypes.c_int32),
        ("marks", ctypes.POINTER(_MarkResult)),
    ]


class _MarkInput(ctypes.Structure):
    _fields_ = [
        ("mark_id", ctypes.c_int32),
        ("x", ctypes.c_int32),
        ("y", ctypes.c_int32),
        ("radius", ctypes.c_int32),
        ("pw", ctypes.c_int32),
        ("ph", ctypes.c_int32),
        ("proof", ctypes.POINTER(ctypes.c_uint8)),
    ]


def _candidate_lib_paths() -> list[Path]:
    paths = []
    env = os.environ.get("REGCHECK_LIB")
    if env:
        paths.append(Path(env))
    ext = "dylib" if sys.platform == "darwin" else ("dll" if os.name == "nt" else "so")
    paths.append(BUILD_DIR / f"libregcheck.{ext}")
    paths.append(BUILD_DIR / "libregcheck.so")
    return paths


def _try_load_candidates():
    """成功返回 (lib, None)；全部失败返回 (None, last_error)。"""
    last_err = None
    for p in _candidate_lib_paths():
        if p.exists():
            try:
                lib = ctypes.CDLL(str(p))
                _configure(lib)
                return lib, None
            except OSError as exc:  # 架构不符等
                last_err = exc
    found = ctypes.util.find_library("regcheck") if hasattr(ctypes, "util") else None
    if found:
        try:
            lib = ctypes.CDLL(found)
            _configure(lib)
            return lib, None
        except OSError as exc:
            last_err = exc
    return None, last_err


def _auto_build() -> bool:
    """仓库内有 scripts/build.sh 时尝试就地编译（无 cmake/pybind11 依赖）。"""
    import subprocess
    build_sh = REPO_ROOT / "scripts" / "build.sh"
    if not build_sh.exists():
        return False
    try:
        subprocess.run(["bash", str(build_sh)], check=True,
                       capture_output=True, text=True, cwd=str(REPO_ROOT))
        return True
    except (OSError, subprocess.CalledProcessError):
        return False


def load_library():
    """加载并签名 libregcheck；缺失时自动构建一次，失败再给出构建提示。"""
    loaded, last_err = _try_load_candidates()
    if loaded is not None:
        return loaded
    if not os.environ.get("REGCHECK_LIB") and _auto_build():
        loaded, last_err = _try_load_candidates()
        if loaded is not None:
            return loaded
    raise RegCheckError(
        "找不到 libregcheck 共享库且自动构建失败。请先在仓库根目录执行 "
        "`make lib`（或 `bash scripts/build.sh`）构建 C++ 核心。"
        + (f" 最近错误: {last_err}" if last_err else "")
    )


def _configure(lib: ctypes.CDLL) -> None:
    lib.rc_check_plate.argtypes = [
        ctypes.c_void_p,                       # image
        ctypes.c_int32, ctypes.c_int32,        # w, h
        ctypes.c_void_p,                       # invalid (可空)
        ctypes.c_uint32,                       # threshold
        ctypes.POINTER(_MarkInput),            # marks
        ctypes.c_int32,                        # n_marks
        ctypes.POINTER(ctypes.POINTER(_ResultSet)),
    ]
    lib.rc_check_plate.restype = ctypes.c_int

    lib.rc_free_result_set.argtypes = [ctypes.POINTER(_ResultSet)]
    lib.rc_free_result_set.restype = None

    lib.rc_set_threads.argtypes = [ctypes.c_int32]
    lib.rc_set_threads.restype = None

    lib.rc_get_threads.argtypes = []
    lib.rc_get_threads.restype = ctypes.c_int32

    lib.rc_version.argtypes = []
    lib.rc_version.restype = ctypes.c_char_p

    lib.rc_last_error.argtypes = []
    lib.rc_last_error.restype = ctypes.c_char_p


_LIB = None


def library():
    global _LIB
    if _LIB is None:
        _LIB = load_library()
    return _LIB


def set_threads(n: int) -> None:
    library().rc_set_threads(ctypes.c_int32(int(n)))


def version() -> str:
    return library().rc_version().decode("utf-8")


def last_error() -> str:
    return library().rc_last_error().decode("utf-8", errors="replace")


def check_plate_native(image: np.ndarray,
                       invalid: np.ndarray | None,
                       threshold: int,
                       marks: list,
                       threads: int | None = None) -> list[dict]:
    """调用 C++ 核心核对一个色版上的一批色标。

    参数:
        image:     uint8 二维数组 (H, W)，灰度扫描图；
        invalid:   uint8 二维数组 (H, W)，非 0 为失效像素；None 表示无失效记录；
        threshold: 该卷深浅分界值，gray < threshold 判深；
        marks:     `regcheck.model.Mark` 列表，proof 为 uint8 二维数组（宽 <= 64）；
        threads:   可选线程数（None 用 C++ 默认）。

    返回: 与 marks 同序的 dict 列表，每个 dict:
        {mark_id, status(int), best: [Candidate dict...], valid_candidate_count}
    所有 C++ 分配的内存在返回前已释放，Python 侧只保留普通数据。
    """
    lib = library()
    if threads is not None:
        lib.rc_set_threads(ctypes.c_int32(int(threads)))

    img = np.ascontiguousarray(image, dtype=np.uint8)
    if img.ndim != 2:
        raise ValueError(f"image 必须是二维 (H,W)，收到 shape={img.shape}")
    H, W = img.shape

    if invalid is None:
        inv_ptr = None
        inv_keep = None
    else:
        inv_keep = np.ascontiguousarray(invalid, dtype=np.uint8)
        if inv_keep.shape != img.shape:
            raise ValueError(
                f"invalid 形状 {inv_keep.shape} 与 image {img.shape} 不一致")
        inv_ptr = inv_keep.ctypes.data_as(ctypes.c_void_p)

    n = len(marks)
    if n == 0:
        return []

    mark_arr = (_MarkInput * n)()
    proof_keep: list[np.ndarray] = []  # 保持所有 proof 数组存活到调用结束
    for i, m in enumerate(marks):
        proof = np.ascontiguousarray(m.proof, dtype=np.uint8)
        if proof.ndim != 2:
            raise ValueError(f"mark {m.mark_id} proof 必须是二维数组")
        ph, pw = proof.shape
        if pw > 64:
            raise ValueError(f"mark {m.mark_id} proof 宽度 {pw} > 64（当前 C++ 实现限制）")
        proof_keep.append(proof)
        mark_arr[i].mark_id = int(m.mark_id)
        mark_arr[i].x = int(m.x)
        mark_arr[i].y = int(m.y)
        mark_arr[i].radius = int(m.radius)
        mark_arr[i].pw = int(pw)
        mark_arr[i].ph = int(ph)
        mark_arr[i].proof = proof.ctypes.data_as(ctypes.POINTER(ctypes.c_uint8))

    rs_ptr = ctypes.POINTER(_ResultSet)()
    # ctypes 调用期间会释放 GIL；C++ 内部并行核对各 mark。
    rc = lib.rc_check_plate(
        img.ctypes.data_as(ctypes.c_void_p),
        ctypes.c_int32(W), ctypes.c_int32(H),
        inv_ptr,
        ctypes.c_uint32(int(threshold)),
        mark_arr, ctypes.c_int32(n),
        ctypes.byref(rs_ptr),
    )
    if rc != 0:
        raise RegCheckError(
            f"rc_check_plate 返回 {rc}: {last_error()} "
            f"(W={W},H={H},n={n},threshold={threshold})")

    try:
        rs = rs_ptr.contents
        out: list[dict] = []
        for i in range(rs.count):
            mr = rs.marks[i]
            best = []
            for j in range(mr.best_count):
                c = mr.best[j]
                best.append({
                    "dx": int(c.dx),
                    "dy": int(c.dy),
                    "valid": int(c.valid),
                    "matches": int(c.matches),
                    "total_checked": int(c.total_checked),
                    "ratio": float(c.ratio),
                })
            out.append({
                "mark_id": int(mr.mark_id),
                "status": int(mr.status),
                "best": best,
                "valid_candidate_count": int(mr.valid_candidate_count),
            })
        return out
    finally:
        lib.rc_free_result_set(rs_ptr)
