"""gsb.py — 展板盖片遮挡统计的 Python 封装（ctypes 调用 native/libgsb）。

语义（与 native/gsb.cpp 一致）：
  * 矩形为半开区间 [x0, x1) x [y0, y1)，只贴边不算交叠。
  * 盖片超出展板的部分不计入；完全在外的盖片等同未放置。
  * 层序：z 大者在上；z 相同则编号大者在上（确定性归属）。
  * 版次 0 为空版面；commit() 在父版次上应用整批更新生成新版次，
    旧版次永久保留、可随时查询。
  * 查询返回 (visible, covered, blank)：
      visible = 窗内该编号实际露出的像素数（未知编号为 0）
      covered = 窗内被任意盖片盖住的像素数
      blank   = 窗内空白像素数 = 窗口面积 - covered
    窗口先与展板求交；空窗返回 (0, 0, 0)。
"""

import ctypes
import os
import struct
import sys

_HERE = os.path.dirname(os.path.abspath(__file__))


def _default_lib_path():
    ext = ".dylib" if sys.platform == "darwin" else ".so"
    return os.path.join(_HERE, os.pardir, "native", "libgsb" + ext)


_lib = ctypes.CDLL(os.environ.get("GSB_LIB", _default_lib_path()))
_lib.gsb_open.restype = ctypes.c_uint64
_lib.gsb_open.argtypes = [ctypes.c_int32, ctypes.c_int32]
_lib.gsb_commit.restype = ctypes.c_int32
_lib.gsb_commit.argtypes = [ctypes.c_uint64, ctypes.c_int32, ctypes.c_char_p, ctypes.c_int32]
_lib.gsb_query.restype = ctypes.c_int32
_lib.gsb_query.argtypes = [ctypes.c_uint64, ctypes.c_char_p, ctypes.c_int32, ctypes.c_char_p]
_lib.gsb_version_count.restype = ctypes.c_int32
_lib.gsb_version_count.argtypes = [ctypes.c_uint64]
_lib.gsb_close.restype = None
_lib.gsb_close.argtypes = [ctypes.c_uint64]

_UPDATE_FMT = "<I6i"   # id(u32) op x0 y0 x1 y1 z
_UPDATE_SIZE = struct.calcsize(_UPDATE_FMT)          # 28
_QUERY_FMT = "<5iI"    # version x0 y0 x1 y1 id(u32)
_QUERY_SIZE = struct.calcsize(_QUERY_FMT)            # 24
_RESULT_FMT = "<3q"    # visible covered blank
_RESULT_SIZE = struct.calcsize(_RESULT_FMT)          # 24

REMOVE = 0
UPSERT = 1


class Board:
    """一块 W x H 的展板，支持多版次盖片与批量查询。"""

    def __init__(self, width, height):
        self._h = _lib.gsb_open(int(width), int(height))
        if not self._h:
            raise ValueError("invalid board size")
        self.width = int(width)
        self.height = int(height)

    def __del__(self):
        self.close()

    def close(self):
        h = getattr(self, "_h", 0)
        if h:
            self._h = 0
            _lib.gsb_close(h)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    @property
    def version_count(self):
        return _lib.gsb_version_count(self._h)

    @property
    def latest(self):
        return _lib.gsb_version_count(self._h) - 1

    def commit(self, updates, parent=None):
        """在 parent（默认最新版次）上应用一批更新，返回新版次号。

        updates: 可迭代，元素为
            (id, x0, y0, x1, y1, z)  放置/更新（换位置、换层次同此）
            (id, None)               撤下
        同一编号在一批中出现多次时，靠后的生效；整批在查询里一起生效。
        """
        if parent is None:
            parent = self.latest
        flat = []
        n = 0
        for u in updates:
            if u[1] is None:
                flat.append(struct.pack(_UPDATE_FMT, u[0], REMOVE, 0, 0, 0, 0, 0))
            else:
                uid, x0, y0, x1, y1, z = u
                flat.append(struct.pack(_UPDATE_FMT, uid, UPSERT, x0, y0, x1, y1, z))
            n += 1
        buf = b"".join(flat)
        v = _lib.gsb_commit(self._h, int(parent), buf, n)
        if v < 0:
            raise ValueError("commit failed: bad parent version")
        return v

    def query(self, queries):
        """批量查询，结果严格按输入顺序返回。

        queries: 可迭代，元素为 (version, x0, y0, x1, y1, id)。
        返回 [(visible, covered, blank), ...]，与输入一一对应。
        """
        flat = []
        n = 0
        for q in queries:
            ver, x0, y0, x1, y1, uid = q
            flat.append(struct.pack(_QUERY_FMT, ver, x0, y0, x1, y1, uid))
            n += 1
        inbuf = b"".join(flat)
        outbuf = ctypes.create_string_buffer(_RESULT_SIZE * max(n, 1))
        rc = _lib.gsb_query(self._h, inbuf, n, outbuf)
        if rc != 0:
            raise ValueError("query failed: bad version (%d)" % rc)
        return [struct.unpack_from(_RESULT_FMT, outbuf, i * _RESULT_SIZE) for i in range(n)]
