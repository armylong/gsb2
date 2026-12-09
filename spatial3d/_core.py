"""
spatial3d._core — 面向 Python 调用方的高层 API。

主入口:

    from spatial3d import PointIndex
    idx = PointIndex(points)          # points: [(x, y, z), ...]
    idx.radius(q, r)                 # -> [点编号, ...]  按(距离, 编号)排序
    idx.radius_pairs(q, r)           # -> [(编号, 欧氏距离), ...]
    idx.box(lo, hi)                  # -> [点编号, ...]  按编号升序
    idx.knn(q, k)                    # -> [(编号, 欧氏距离), ...]
    idx.knn_indices(q, k)            # -> [点编号, ...]
    idx.radius_batch(qs, r)          # 整批一次封送, -> [[编号, ...], ...]
    idx.box_batch(boxes)             # boxes: [(lo, hi), ...]
    idx.knn_batch(qs, k)             # -> [[(编号, 距离), ...], ...]

默认使用编译好的 C KD-tree 核心; 若环境无编译器/库, 自动回退到
spatial3d.reference 的纯 Python 精确暴力实现(结果一致)。
"""

from __future__ import annotations

import math
import operator
import warnings
from typing import Any, Dict, List, Optional, Sequence, Tuple

from . import _native

Point3 = Tuple[float, float, float]
Pair = Tuple[int, float]


def _as_float(v: Any, what: str) -> float:
    if isinstance(v, bool):
        f = float(v)
    elif isinstance(v, (int, float)):
        f = float(v)
    else:
        try:
            f = float(v)
        except (TypeError, ValueError) as exc:
            raise TypeError(f"{what} 必须是数值, 收到 {type(v).__name__}") from exc
    if not math.isfinite(f):
        raise ValueError(f"{what} 必须是有限数值, 收到 {v!r}")
    return f


def normalize_points(points: Any) -> Tuple[List[float], List[float], List[float]]:
    """把输入点集规范化为三个 float 列表(xs, ys, zs)。

    支持:
      * 行式序列: [(x, y, z), ...] (元素可为 tuple/list);
      * 列式元组: (xs, ys, zs), 三个等长数值序列。
    点编号即行下标(列式时即列下标)。
    """
    # 列式: 仅接受三元组, 避免与"恰好 3 个点"的行式列表歧义
    if isinstance(points, tuple) and len(points) == 3:
        a, b, c = points
        if isinstance(a, (list, tuple)) and isinstance(b, (list, tuple)) \
                and isinstance(c, (list, tuple)):
            n = len(a)
            if len(b) != n or len(c) != n:
                raise ValueError("列式输入 (xs, ys, zs) 三个序列长度必须一致")
            xs = [_as_float(v, "x 坐标") for v in a]
            ys = [_as_float(v, "y 坐标") for v in b]
            zs = [_as_float(v, "z 坐标") for v in c]
            return xs, ys, zs

    try:
        rows = list(points)
    except TypeError as exc:
        raise TypeError("points 必须是点的可迭代序列 [(x, y, z), ...]") from exc

    n = len(rows)
    xs = [0.0] * n
    ys = [0.0] * n
    zs = [0.0] * n
    for i, row in enumerate(rows):
        try:
            if len(row) != 3:
                raise ValueError
        except TypeError as exc:
            raise TypeError(f"第 {i} 个点必须是包含 3 个坐标的序列") from exc
        xs[i] = _as_float(row[0], f"第 {i} 个点的 x")
        ys[i] = _as_float(row[1], f"第 {i} 个点的 y")
        zs[i] = _as_float(row[2], f"第 {i} 个点的 z")
    return xs, ys, zs


def _normalize_query(q: Any) -> Point3:
    try:
        if len(q) != 3:
            raise ValueError
    except TypeError as exc:
        raise TypeError("查询点必须是包含 3 个坐标的序列 (x, y, z)") from exc
    return (_as_float(q[0], "查询点 x"),
            _as_float(q[1], "查询点 y"),
            _as_float(q[2], "查询点 z"))


def _normalize_queries(queries: Any) -> Tuple[List[float], List[float], List[float]]:
    try:
        qs = list(queries)
    except TypeError as exc:
        raise TypeError("queries 必须是查询点的可迭代序列") from exc
    nq = len(qs)
    qx = [0.0] * nq
    qy = [0.0] * nq
    qz = [0.0] * nq
    for i, q in enumerate(qs):
        qx[i], qy[i], qz[i] = _normalize_query(q)
    return qx, qy, qz


class _PureBackend:
    """无原生库时的兜底: 与 C 核心同语义的纯 Python 暴力扫描。

    返回结构与 ``_native.NativeIndex`` 完全一致:
    ``(per_query_ids, per_query_d2)``(box 的 d2 为 None),
    且 d2 直接使用同一运算顺序的原始 double, 不做 sqrt 往返。
    """

    name = "pure-python"

    def __init__(self, xs, ys, zs):
        self.points = list(zip(xs, ys, zs))
        self.n = len(self.points)

    def close(self):
        pass

    @staticmethod
    def _d2(x, y, z, qx, qy, qz):
        dx = x - qx
        dy = y - qy
        dz = z - qz
        d2 = dx * dx
        d2 += dy * dy
        d2 += dz * dz
        return d2

    def radius_batch(self, qx, qy, qz, r2, want_d2=True):
        ids_all, d2_all = [], []
        for j in range(len(qx)):
            qxj, qyj, qzj = qx[j], qy[j], qz[j]
            rr = r2[j]
            hits = []
            for i, (x, y, z) in enumerate(self.points):
                d2 = self._d2(x, y, z, qxj, qyj, qzj)
                if d2 <= rr:
                    hits.append((i, d2))
            hits.sort(key=lambda t: (t[1], t[0]))
            ids_all.append([i for i, _ in hits])
            if want_d2:
                d2_all.append([d2 for _, d2 in hits])
        return ids_all, d2_all if want_d2 else None

    def box_batch(self, lx, ly, lz, hx, hy, hz):
        ids_all = []
        for j in range(len(lx)):
            lxj, lyj, lzj = lx[j], ly[j], lz[j]
            hxj, hyj, hzj = hx[j], hy[j], hz[j]
            ids = [i for i, (x, y, z) in enumerate(self.points)
                   if lxj <= x <= hxj and lyj <= y <= hyj and lzj <= z <= hzj]
            ids_all.append(ids)
        return ids_all, None

    def knn_batch(self, qx, qy, qz, k):
        kc = min(k, self.n)
        ids_all, d2_all = [], []
        for j in range(len(qx)):
            qxj, qyj, qzj = qx[j], qy[j], qz[j]
            rows = [(i, self._d2(x, y, z, qxj, qyj, qzj))
                    for i, (x, y, z) in enumerate(self.points)]
            rows.sort(key=lambda t: (t[1], t[0]))
            rows = rows[:kc]
            ids_all.append([i for i, _ in rows])
            d2_all.append([d2 for _, d2 in rows])
        return ids_all, d2_all


class PointIndex:
    """三维点云空间索引(半径球 / AABB / 精确 kNN)。

    参数
    ----
    points : 序列
        行式 ``[(x, y, z), ...]`` 或列式 ``(xs, ys, zs)``。点编号即下标。
    backend : "auto" | "native" | "pure"
        默认 auto: 优先 C 核心, 不可用时回退纯 Python。
    """

    def __init__(self, points: Any, *, backend: str = "auto"):
        xs, ys, zs = normalize_points(points)
        self._xs = xs
        self._ys = ys
        self._zs = zs
        self.n = len(xs)
        self.backend_name = "pure-python"

        if backend not in ("auto", "native", "pure"):
            raise ValueError(f"backend 只能是 auto/native/pure, 收到 {backend!r}")

        self._engine = None
        if backend in ("auto", "native"):
            try:
                self._engine = _native.NativeIndex(xs, ys, zs)
                self.backend_name = "c-kdtree"
            except Exception as exc:  # 编译器/库缺失等
                if backend == "native":
                    raise
                warnings.warn(
                    f"spatial3d 原生核心不可用({exc}); 已回退纯 Python 精确后端, "
                    "性能将显著降低。请确认系统有 cc/clang 且包内 C 源码完整。",
                    RuntimeWarning, stacklevel=2,
                )
                self._engine = _PureBackend(xs, ys, zs)
        else:
            self._engine = _PureBackend(xs, ys, zs)

    # -- 生命周期 -----------------------------------------------------------
    def close(self) -> None:
        if self._engine is not None:
            self._engine.close()
            self._engine = None

    def __enter__(self) -> "PointIndex":
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        self.close()

    def __del__(self):
        try:
            self.close()
        except Exception:
            pass

    def __len__(self) -> int:
        return self.n

    def __repr__(self) -> str:
        return f"<PointIndex n={self.n} backend={self.backend_name!r}>"

    # -- 内部工具 -----------------------------------------------------------
    @staticmethod
    def _check_radius(radius: Any) -> float:
        r = _as_float(radius, "radius")
        if r < 0.0:
            raise ValueError("radius 不能为负数")
        return r

    @staticmethod
    def _check_k(k: Any) -> int:
        try:
            kv = operator.index(k)
        except TypeError as exc:
            raise TypeError(f"k 必须是整数, 收到 {k!r}") from exc
        if kv < 0:
            raise ValueError("k 不能为负数")
        return kv

    def _pairs_from_d2(self, ids: Sequence[int], d2: Optional[Sequence[float]]) -> List[Pair]:
        if d2 is None:
            return [(i, math.nan) for i in ids]
        return [(int(i), math.sqrt(float(d))) for i, d in zip(ids, d2)]

    # -- 单查询 API ---------------------------------------------------------
    def radius(self, query: Any, radius: Any) -> List[int]:
        """半径球查询(闭区间), 返回按 ``(距离平方, 点编号)`` 升序的点编号。"""
        return self.radius_batch([query], radius)[0]

    def radius_pairs(self, query: Any, radius: Any) -> List[Pair]:
        """半径球查询, 返回 ``[(点编号, 欧氏距离), ...]``。"""
        return self.radius_pairs_batch([query], radius)[0]

    def box(self, lo: Any, hi: Any) -> List[int]:
        """轴对齐包围盒查询(三轴闭区间), 返回按点编号升序的下标。"""
        lx, ly, lz = _normalize_query(lo)
        hx, hy, hz = _normalize_query(hi)
        (ids_list, _) = self._engine.box_batch(
            [lx], [ly], [lz], [hx], [hy], [hz])
        return [int(i) for i in ids_list[0]]

    def knn(self, query: Any, k: Any) -> List[Pair]:
        """精确 k 近邻, 返回 ``[(点编号, 欧氏距离), ...]``(至多 min(k,n) 个)。"""
        kv = self._check_k(k)
        qx, qy, qz = _normalize_query(query)
        if kv == 0 or self.n == 0:
            return []
        kc = min(kv, self.n)
        (ids_list, d2_list) = self._engine.knn_batch(
            [qx], [qy], [qz], kc)
        ids = ids_list[0]
        d2 = d2_list[0] if d2_list is not None else None
        return self._pairs_from_d2(ids, d2)

    def knn_indices(self, query: Any, k: Any) -> List[int]:
        """精确 k 近邻的点编号列表(排序规则同 :meth:`knn`)。"""
        return [i for i, _ in self.knn(query, k)]

    # -- 批量 API(高性能入口: 整批一次封送) --------------------------------
    def radius_batch(self, queries: Any, radius: Any) -> List[List[int]]:
        """批量半径查询。``radius`` 可为标量或与 queries 等长的序列。

        返回与 queries 等长的列表, 每个元素是按 ``(距离, 编号)`` 排序的编号。
        """
        qx, qy, qz = _normalize_queries(queries)
        nq = len(qx)
        if isinstance(radius, (list, tuple)):
            radii = [self._check_radius(r) for r in radius]
            if len(radii) != nq:
                raise ValueError("radius 序列长度必须与 queries 一致")
        else:
            r = self._check_radius(radius)
            radii = [r] * nq
        r2 = [r * r for r in radii]
        if nq == 0:
            return []
        ids_list, _ = self._engine.radius_batch(qx, qy, qz, r2, want_d2=False)
        return [[int(i) for i in ids] for ids in ids_list]

    def radius_pairs_batch(self, queries: Any, radius: Any) -> List[List[Pair]]:
        """批量半径查询, 每个结果为 ``[(编号, 欧氏距离), ...]``。"""
        qx, qy, qz = _normalize_queries(queries)
        nq = len(qx)
        if isinstance(radius, (list, tuple)):
            radii = [self._check_radius(r) for r in radius]
            if len(radii) != nq:
                raise ValueError("radius 序列长度必须与 queries 一致")
        else:
            r = self._check_radius(radius)
            radii = [r] * nq
        r2 = [r * r for r in radii]
        if nq == 0:
            return []
        ids_list, d2_list = self._engine.radius_batch(qx, qy, qz, r2)
        out: List[List[Pair]] = []
        for ids, d2 in zip(ids_list, d2_list):
            out.append(self._pairs_from_d2(ids, d2))
        return out

    def box_batch(self, boxes: Any) -> List[List[int]]:
        """批量包围盒查询。``boxes`` 为可迭代的 ``(lo, hi)``, 各为三元组。"""
        box_list = list(boxes)
        nq = len(box_list)
        lx = [0.0] * nq; ly = [0.0] * nq; lz = [0.0] * nq
        hx = [0.0] * nq; hy = [0.0] * nq; hz = [0.0] * nq
        for j, box in enumerate(box_list):
            try:
                lo, hi = box
            except (TypeError, ValueError) as exc:
                raise ValueError(f"第 {j} 个 box 必须是 (lo, hi)") from exc
            lx[j], ly[j], lz[j] = _normalize_query(lo)
            hx[j], hy[j], hz[j] = _normalize_query(hi)
        if nq == 0:
            return []
        ids_list, _ = self._engine.box_batch(lx, ly, lz, hx, hy, hz)
        return [[int(i) for i in ids] for ids in ids_list]

    def knn_batch(self, queries: Any, k: Any) -> List[List[Pair]]:
        """批量精确 kNN, 返回每个查询的 ``[(编号, 欧氏距离), ...]``。"""
        kv = self._check_k(k)
        qx, qy, qz = _normalize_queries(queries)
        nq = len(qx)
        if nq == 0 or kv == 0 or self.n == 0:
            return [[] for _ in range(nq)]
        kc = min(kv, self.n)
        ids_list, d2_list = self._engine.knn_batch(qx, qy, qz, kc)
        out: List[List[Pair]] = []
        for ids, d2 in zip(ids_list, d2_list):
            out.append(self._pairs_from_d2(ids, d2))
        return out

    def knn_indices_batch(self, queries: Any, k: Any) -> List[List[int]]:
        return [[i for i, _ in pairs] for pairs in self.knn_batch(queries, k)]


# ---------------------------------------------------------------------------
# 面向一次性调用的模块级便利函数(每次调用构建索引; 批量场景请用 PointIndex)
# ---------------------------------------------------------------------------

def build_index(points: Any, *, backend: str = "auto") -> PointIndex:
    return PointIndex(points, backend=backend)


def radius_query(points: Any, query: Any, radius: Any, *, backend: str = "auto") -> List[int]:
    return PointIndex(points, backend=backend).radius(query, radius)


def box_query(points: Any, lo: Any, hi: Any, *, backend: str = "auto") -> List[int]:
    return PointIndex(points, backend=backend).box(lo, hi)


def knn_query(points: Any, query: Any, k: Any, *, backend: str = "auto") -> List[Pair]:
    return PointIndex(points, backend=backend).knn(query, k)


def native_status() -> Dict[str, Any]:
    return _native.native_info()
