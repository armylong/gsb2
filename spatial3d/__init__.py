"""
spatial3d — 高性能本地三维点云空间检索模块(纯 Python 调用 + C KD-tree 核心)

公开 API:
    PointIndex(points)                 构建不可变空间索引
    PointIndex.radius(q, r)            半径球查询 -> 点编号列表(按距离/编号排序)
    PointIndex.radius_pairs(q, r)      半径球查询 -> [(编号, 欧氏距离), ...]
    PointIndex.box(lo, hi)             AABB 查询 -> 编号列表(按编号升序)
    PointIndex.knn(q, k)               精确 kNN -> [(编号, 欧氏距离), ...]
    PointIndex.knn_indices(q, k)       精确 kNN -> 编号列表
    PointIndex.radius_batch(qs, r)     批量半径查询
    PointIndex.box_batch(boxes)        批量 AABB 查询
    PointIndex.knn_batch(qs, k)        批量 kNN

便利函数: build_index / radius_query / box_query / knn_query / native_status

正确性以 ``spatial3d.reference`` 的纯 Python 精确实现为黄金标准;
不依赖 numpy/scipy 等外部科学计算包。
"""

from ._core import (
    PointIndex,
    build_index,
    radius_query,
    box_query,
    knn_query,
    native_status,
    normalize_points,
)
from ._native import native_available, native_info
from . import reference

__version__ = "1.0.0"

__all__ = [
    "PointIndex",
    "build_index",
    "radius_query",
    "box_query",
    "knn_query",
    "native_status",
    "native_available",
    "native_info",
    "normalize_points",
    "reference",
    "__version__",
]
