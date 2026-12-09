"""地理围栏场景的兼容入口, 等价于 ``spatial3d`` 包。

示例:
    from geofence import PointIndex
    fence = PointIndex(points)
    inside = fence.box((xmin, ymin, zmin), (xmax, ymax, zmax))
    nearby = fence.radius(agent, radius)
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
    __version__,
)

__all__ = [
    "PointIndex", "build_index", "radius_query", "box_query", "knn_query",
    "native_status", "native_info", "native_available", "__version__",
]
