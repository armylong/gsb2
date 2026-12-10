"""dedup.py — 工位交班记录查重引擎的 Python 封装(ctypes,无第三方依赖)。

用法:
    eng = DedupEngine()
    v1 = eng.build([(1001, "夜班交接:锅炉压力正常"), ...])
    results = eng.query(v1, ["夜班交接:锅炉压力正常。"])
    # results[i] = [(记录编号, 改动次数), ...] 最多 5 条,按 (距离, 编号) 排序
    v2 = eng.update(v1, adds=[(1002, "新记录")], remove_ids=[1001])
    eng.release(v1)

约定:
  - 距离:任意位置增/删/换一个字符计 1 次,相邻两字符交换计 1 次(OSA);
    字符按 Unicode 码位计,多语言文字、emoji、空记录均有确定结果。
  - 每条查询返回最接近的前 5 项;同样次数按原始编号升序。
  - 版本快照不可变:更新产生新版本号,进行中的旧版本批次结果不变。
  - 更新时 remove_ids 会删除该编号下的全部记录(允许重复编号)。
"""

from __future__ import annotations

import ctypes
import struct
import sys
from pathlib import Path

TOPK = 5
_SLOT = 4 + TOPK * 12  # 每条查询的定长输出槽:cnt + 5 * (id, dist)


def _lib_path() -> Path:
    here = Path(__file__).resolve().parent
    name = "libdedup.dylib" if sys.platform == "darwin" else "libdedup.so"
    return here.parent / "cpp" / name


def _load() -> ctypes.CDLL:
    lib = ctypes.CDLL(str(_lib_path()))
    lib.dd_new.restype = ctypes.c_void_p
    lib.dd_new.argtypes = []
    lib.dd_free.restype = None
    lib.dd_free.argtypes = [ctypes.c_void_p]
    lib.dd_build.restype = ctypes.c_uint64
    lib.dd_build.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_size_t]
    lib.dd_update.restype = ctypes.c_uint64
    lib.dd_update.argtypes = [ctypes.c_void_p, ctypes.c_uint64,
                              ctypes.c_char_p, ctypes.c_size_t]
    lib.dd_query.restype = ctypes.c_size_t
    lib.dd_query.argtypes = [ctypes.c_void_p, ctypes.c_uint64,
                             ctypes.c_char_p, ctypes.c_size_t,
                             ctypes.c_char_p, ctypes.c_size_t]
    lib.dd_release.restype = None
    lib.dd_release.argtypes = [ctypes.c_void_p, ctypes.c_uint64]
    return lib


def _pack_records(records) -> bytes:
    parts = [struct.pack("<I", len(records))]
    for rid, text in records:
        b = text.encode("utf-8", "surrogatepass")
        parts.append(struct.pack("<QI", rid, len(b)))
        parts.append(b)
    return b"".join(parts)


class DedupEngine:
    def __init__(self) -> None:
        self._lib = _load()
        self._h = self._lib.dd_new()
        if not self._h:
            raise RuntimeError("dd_new failed")

    def close(self) -> None:
        if self._h:
            self._lib.dd_free(self._h)
            self._h = None

    def __enter__(self) -> "DedupEngine":
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    def __del__(self) -> None:  # noqa: D105
        try:
            self.close()
        except Exception:
            pass

    def build(self, records) -> int:
        """用 [(编号, 文本), ...] 建库,返回版本号(>0)。"""
        buf = _pack_records(records)
        v = self._lib.dd_build(self._h, buf, len(buf))
        if v == 0:
            raise ValueError("build failed: malformed input")
        return v

    def update(self, version: int, adds=(), remove_ids=()) -> int:
        """基于 version 生成新版本:adds 为 [(编号, 文本)],remove_ids 为 [编号]。"""
        parts = [struct.pack("<I", len(remove_ids))]
        for rid in remove_ids:
            parts.append(struct.pack("<Q", rid))
        parts.append(_pack_records(adds))
        buf = b"".join(parts)
        v = self._lib.dd_update(self._h, version, buf, len(buf))
        if v == 0:
            raise ValueError(f"update failed: unknown version {version}")
        return v

    def query(self, version: int, queries):
        """对指定版本批量查询,返回 [[(编号, 改动次数), ...](<=5 条), ...]。"""
        parts = [struct.pack("<I", len(queries))]
        for q in queries:
            b = q.encode("utf-8", "surrogatepass")
            parts.append(struct.pack("<I", len(b)))
            parts.append(b)
        qbuf = b"".join(parts)
        out = ctypes.create_string_buffer(_SLOT * len(queries))
        n = self._lib.dd_query(self._h, version, qbuf, len(qbuf), out, len(out))
        if n == 0:
            raise ValueError(f"query failed: unknown version {version}")
        raw = out.raw
        results = []
        off = 0
        for _ in queries:
            (cnt,) = struct.unpack_from("<I", raw, off)
            hits = []
            p = off + 4
            for _ in range(cnt):
                rid, dist = struct.unpack_from("<QI", raw, p)
                hits.append((rid, dist))
                p += 12
            results.append(hits)
            off += _SLOT
        return results

    def release(self, version: int) -> None:
        """释放不再使用的版本快照。"""
        self._lib.dd_release(self._h, version)
