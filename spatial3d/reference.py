"""
spatial3d.reference — 纯 Python 精确参考实现(无任何第三方依赖)。

这是判定 native 实现正确性的黄金标准, 同时在本机缺少 C 编译器时作为
兜底后端(结果与 C 核心逐位一致, 但速度是纯 Python 暴力扫描级别)。

语义约定:
  * 点编号 = 输入点序列的下标;
  * 距离平方按 ``dx*dx + dy*dy + dz*dz`` 的顺序逐次舍入;
  * 半径查询为闭区间 ``d2 <= r*r``, 结果按 ``(d2, 编号)`` 升序;
  * 包围盒为三轴闭区间, 结果按编号升序;
  * kNN 取按 ``(d2, 编号)`` 排序后的前 ``min(k, n)`` 个, 距离返回欧氏距离。
"""

from __future__ import annotations

import math
from typing import Iterable, List, Sequence, Tuple

Point = Sequence[float]
Pair = Tuple[int, float]


def squared_distance(p: Point, q: Point) -> float:
    """与 C 核心完全相同的运算顺序, 保证 double 舍入一致。"""
    dx = p[0] - q[0]
    dy = p[1] - q[1]
    dz = p[2] - q[2]
    d2 = dx * dx
    d2 += dy * dy
    d2 += dz * dz
    return d2


def radius_pairs_ref(points: Sequence[Point], query: Point, radius: float) -> List[Pair]:
    """半径球查询, 返回 [(点编号, 欧氏距离), ...], 按 (d2, 编号) 升序。"""
    r2 = float(radius) * float(radius)
    hits: List[Tuple[int, float]] = []
    for i, p in enumerate(points):
        d2 = squared_distance(p, query)
        if d2 <= r2:
            hits.append((i, d2))
    hits.sort(key=lambda t: (t[1], t[0]))
    return [(i, math.sqrt(d2)) for i, d2 in hits]


def radius_indices_ref(points: Sequence[Point], query: Point, radius: float) -> List[int]:
    return [i for i, _ in radius_pairs_ref(points, query, radius)]


def box_indices_ref(points: Sequence[Point], lo: Point, hi: Point) -> List[int]:
    """轴对齐包围盒查询(闭区间), 返回按编号升序的点下标。"""
    lx, ly, lz = lo
    hx, hy, hz = hi
    out: List[int] = []
    for i, p in enumerate(points):
        if lx <= p[0] <= hx and ly <= p[1] <= hy and lz <= p[2] <= hz:
            out.append(i)
    return out


def knn_pairs_ref(points: Sequence[Point], query: Point, k: int) -> List[Pair]:
    """精确 k 近邻, 返回 [(点编号, 欧氏距离), ...], 按 (d2, 编号) 升序。"""
    n = len(points)
    if k <= 0 or n == 0:
        return []
    rows: List[Tuple[int, float]] = []
    for i, p in enumerate(points):
        rows.append((i, squared_distance(p, query)))
    rows.sort(key=lambda t: (t[1], t[0]))
    take = min(k, n)
    return [(i, math.sqrt(d2)) for i, d2 in rows[:take]]


def knn_indices_ref(points: Sequence[Point], query: Point, k: int) -> List[int]:
    return [i for i, _ in knn_pairs_ref(points, query, k)]


# ---------------------------------------------------------------------------
# 批量版本(供基准对比; 循环内联算术以尽量贴近"原始纯 Python 实现"的性能)
# ---------------------------------------------------------------------------

def radius_batch_ref(points, queries, radii):
    if isinstance(radii, (int, float)):
        radii = [float(radii)] * len(queries)
    out = []
    n = len(points)
    for q, r in zip(queries, radii):
        r2 = float(r) * float(r)
        hits = []
        qx, qy, qz = q
        for i in range(n):
            p = points[i]
            dx = p[0] - qx
            dy = p[1] - qy
            dz = p[2] - qz
            d2 = dx * dx
            d2 += dy * dy
            d2 += dz * dz
            if d2 <= r2:
                hits.append((i, d2))
        hits.sort(key=lambda t: (t[1], t[0]))
        out.append([i for i, _ in hits])
    return out


def box_batch_ref(points, boxes):
    out = []
    n = len(points)
    for lo, hi in boxes:
        lx, ly, lz = lo
        hx, hy, hz = hi
        ids = []
        for i in range(n):
            p = points[i]
            if lx <= p[0] <= hx and ly <= p[1] <= hy and lz <= p[2] <= hz:
                ids.append(i)
        out.append(ids)
    return out


def knn_batch_ref(points, queries, k):
    out = []
    n = len(points)
    take = min(k, n)
    for q in queries:
        qx, qy, qz = q
        rows = []
        for i in range(n):
            p = points[i]
            dx = p[0] - qx
            dy = p[1] - qy
            dz = p[2] - qz
            d2 = dx * dx
            d2 += dy * dy
            d2 += dz * dz
            rows.append((i, d2))
        rows.sort(key=lambda t: (t[1], t[0]))
        out.append([(i, math.sqrt(d2)) for i, d2 in rows[:take]])
    return out
