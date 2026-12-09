"""点云检索兼容入口, 等价于 ``spatial3d`` 包。"""

from spatial3d import (  # noqa: F401
    PointIndex,
    build_index,
    box_query,
    knn_query,
    radius_query,
    native_status,
    native_info,
    native_available,
    normalize_points,
    reference,
    __version__,
)

__all__ = [
    "PointIndex", "build_index", "radius_query", "box_query", "knn_query",
    "native_status", "native_info", "native_available", "normalize_points",
    "reference", "__version__",
]
