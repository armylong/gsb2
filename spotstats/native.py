"""C++ 共享库的 ctypes 绑定。

ctypes 在调用外部函数期间自动释放 GIL，因此多个 Python 线程可以
同时对同一张（或不同张）底图发起批次，真正并行执行。
"""

from __future__ import annotations

import ctypes
import os
from typing import Iterable, Sequence, Tuple

import numpy as np

# ---------------- 共享库加载 ----------------

_LIB_CANDIDATES = ("libspotstats.dylib", "libspotstats.so", "spotstats.dll")
_HERE = os.path.dirname(os.path.abspath(__file__))


def _load_library() -> ctypes.CDLL:
    last_error = None
    for name in _LIB_CANDIDATES:
        path = os.path.join(_HERE, name)
        if os.path.exists(path):
            return ctypes.CDLL(path)
    raise SpotStatsError(
        "找不到编译后的共享库，请先在仓库根目录执行 ./build.sh"
    )


_lib = _load_library()

# 错误码
_SS_OK = 0
_SS_ERR_HANDLE = -1
_SS_ERR_ARG = -2
_SS_ERR_MEMORY = -3

_lib.ss_version.restype = ctypes.c_int
_lib.ss_version.argtypes = []

_lib.ss_create_image.restype = ctypes.c_int
_lib.ss_create_image.argtypes = [
    ctypes.c_void_p,          # data（归一化后的正步长基址）
    ctypes.c_int32,           # dtype
    ctypes.c_int32,           # height
    ctypes.c_int32,           # width
    ctypes.c_int64,           # row_stride (bytes, >0)
    ctypes.c_int64,           # col_stride (bytes, >0)
    ctypes.c_int64,           # buffer_prefix (bytes)
    ctypes.c_int32,           # copy_data
    ctypes.POINTER(ctypes.c_uint64),  # out_handle
]

_lib.ss_destroy_image.restype = ctypes.c_int
_lib.ss_destroy_image.argtypes = [ctypes.c_uint64]

_lib.ss_alive_images.restype = ctypes.c_int64
_lib.ss_alive_images.argtypes = []

_lib.ss_batch.restype = ctypes.c_int
_lib.ss_batch.argtypes = [
    ctypes.c_uint64,          # handle
    ctypes.c_int64,           # n
    ctypes.POINTER(ctypes.c_int32),  # ys
    ctypes.POINTER(ctypes.c_int32),  # xs
    ctypes.POINTER(ctypes.c_int32),  # hs
    ctypes.POINTER(ctypes.c_int32),  # ws
    ctypes.POINTER(ctypes.c_int64),  # out_counts
    ctypes.POINTER(ctypes.c_double),  # out_mins
    ctypes.POINTER(ctypes.c_double),  # out_maxs
    ctypes.POINTER(ctypes.c_double),  # out_medians
    ctypes.c_int32,           # n_threads
]

_DTYPE_CODE = {
    np.dtype(np.uint8): 0,
    np.dtype(np.uint16): 1,
}

_RESULT_DTYPE = np.dtype([
    ("count", np.int64),
    ("min", np.float64),
    ("max", np.float64),
    ("median", np.float64),
])


class SpotStatsError(RuntimeError):
    """原生层返回错误时抛出。"""


def _check(code: int, what: str) -> None:
    if code == _SS_OK:
        return
    messages = {
        _SS_ERR_HANDLE: "无效的图像句柄（可能已被销毁）",
        _SS_ERR_ARG: f"参数非法: {what}",
        _SS_ERR_MEMORY: "原生层内存分配失败",
    }
    raise SpotStatsError(messages.get(code, f"未知错误码 {code}: {what}"))


def alive_images() -> int:
    """当前 C++ 注册表里仍然存活的图像数（用于测试资源回收）。"""
    return int(_lib.ss_alive_images())


Window = Tuple[int, int, int, int]


class SpotStatsImage:
    """一张灰度底图的原生句柄，可反复对它发起不同尺寸的批次。

    参数
    ----
    image:
        二维 numpy 数组（uint8 或 uint16），或可被 ``np.asarray`` 转换的
        嵌套序列。非连续视图（带行/列间距）也支持：按元素字节 stride 寻址。
        构造时数据会被完整拷贝到 C++ 侧，之后原数组可随时释放。

    线程安全：
        同一实例可被多个 Python 线程并发调用 ``batch_stats``。
    """

    def __init__(self, image: np.ndarray | Sequence):
        arr = np.asarray(image)
        if arr.ndim != 2:
            raise SpotStatsError(f"只支持二维灰度图，收到 ndim={arr.ndim}")
        dtype = np.dtype(arr.dtype)
        if dtype not in _DTYPE_CODE:
            raise SpotStatsError(
                f"只支持 uint8/uint16，收到 dtype={dtype}"
            )
        # 保证底层缓冲在调用期间有效（copy_data=1，调用结束即可释放）。
        self._keep_alive = arr
        self._height, self._width = int(arr.shape[0]), int(arr.shape[1])
        self._handle = ctypes.c_uint64(0)

        # 直接传 numpy 的带符号字节步长（支持翻转/转置/跨步视图）；
        # C++ 侧按原 stride 逐元素读取并重建成内部连续缓冲。
        row_stride, col_stride = int(arr.strides[0]), int(arr.strides[1])
        base_addr = int(arr.ctypes.data)

        code = _lib.ss_create_image(
            ctypes.c_void_p(base_addr),
            _DTYPE_CODE[dtype],
            self._height,
            self._width,
            row_stride,
            col_stride,
            0,  # buffer_prefix：保留 ABI 位，当前实现不使用
            1,
            ctypes.byref(self._handle),
        )
        _check(code, "ss_create_image")
        self._closed = False

    @property
    def shape(self) -> Tuple[int, int]:
        return self._height, self._width

    @property
    def handle(self) -> int:
        return int(self._handle.value)

    def batch_stats(
        self,
        windows: Iterable[Window],
        n_threads: int = 0,
    ) -> np.ndarray:
        """对一批窗口计算 (count, min, max, median)。

        窗口格式为 ``(y, x, height, width)``，允许越界、重叠、反向编号、
        尺寸为零或负（按空窗口处理），输出顺序与请求顺序严格一致。

        参数
        ----
        windows:
            窗口序列，每项 4 个整数。
        n_threads:
            传给原生层的线程提示，<=0 表示使用全局线程池默认大小。

        返回
        ----
        numpy 结构化数组，字段为 count(int64)、min/max/median(float64)，
        空窗口的三个浮点字段为 NaN。
        """
        if self._closed:
            raise SpotStatsError("该图像句柄已关闭")

        win = np.asarray(list(windows), dtype=np.int64)
        if win.size == 0:
            return np.empty(0, dtype=_RESULT_DTYPE)
        if win.ndim != 2 or win.shape[1] != 4:
            raise SpotStatsError("每个窗口必须是 (y, x, height, width) 四元组")
        if np.any(win < np.iinfo(np.int32).min) or np.any(
            win > np.iinfo(np.int32).max
        ):
            raise SpotStatsError("窗口坐标/尺寸超出 int32 范围")

        n = int(win.shape[0])
        ys = np.ascontiguousarray(win[:, 0], dtype=np.int32)
        xs = np.ascontiguousarray(win[:, 1], dtype=np.int32)
        hs = np.ascontiguousarray(win[:, 2], dtype=np.int32)
        ws = np.ascontiguousarray(win[:, 3], dtype=np.int32)

        counts = np.empty(n, dtype=np.int64)
        mins = np.empty(n, dtype=np.float64)
        maxs = np.empty(n, dtype=np.float64)
        medians = np.empty(n, dtype=np.float64)

        code = _lib.ss_batch(
            self._handle,
            n,
            ys.ctypes.data_as(ctypes.POINTER(ctypes.c_int32)),
            xs.ctypes.data_as(ctypes.POINTER(ctypes.c_int32)),
            hs.ctypes.data_as(ctypes.POINTER(ctypes.c_int32)),
            ws.ctypes.data_as(ctypes.POINTER(ctypes.c_int32)),
            counts.ctypes.data_as(ctypes.POINTER(ctypes.c_int64)),
            mins.ctypes.data_as(ctypes.POINTER(ctypes.c_double)),
            maxs.ctypes.data_as(ctypes.POINTER(ctypes.c_double)),
            medians.ctypes.data_as(ctypes.POINTER(ctypes.c_double)),
            int(n_threads),
        )
        _check(code, "ss_batch")

        result = np.empty(n, dtype=_RESULT_DTYPE)
        result["count"] = counts
        result["min"] = mins
        result["max"] = maxs
        result["median"] = medians
        return result

    def close(self) -> None:
        """销毁原生句柄并回收其拷贝的图像内存。可重复调用。"""
        if not self._closed:
            code = _lib.ss_destroy_image(self._handle)
            self._closed = True
            self._keep_alive = None
            _check(code, "ss_destroy_image")

    def __enter__(self) -> "SpotStatsImage":
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        self.close()

    def __del__(self) -> None:
        try:
            self.close()
        except Exception:
            pass
