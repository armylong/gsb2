"""邻域分析兼容入口, 等价于 ``spatial3d`` 包。

示例:
    from neighborhood import PointIndex
    idx = PointIndex(points)
    neighbors = idx.radius(query, radius)          # 半径邻域(按距离/编号排序)
    nearest = idx.knn(query, k)                   # 精确 k 近邻
"""

from spatial3d import (  # noqa: F401
    PointIndex,
    build_index,
    box_query,
    knn_query,
    radius_query,
    native_status,
    native_info,
    native_available,
    reference,
    __version__,
)

__all__ = [
    "PointIndex", "build_index", "radius_query", "box_query", "knn_query",
    "native_status", "native_info", "native_available", "reference",
    "__version__",
]
