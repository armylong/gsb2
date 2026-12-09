"""兼容别名: 规范实现位于 ``spatial3d`` 包。

``import spatial_index`` 与 ``from spatial3d import ...`` 完全等价。
"""

from spatial3d import (  # noqa: F401
    PointIndex,
    build_index,
    box_query,
    knn_query,
    native_available,
    native_info,
    normalize_points,
    radius_query,
    reference,
    __version__,
)
from spatial3d._core import _PureBackend  # noqa: F401
from spatial3d._native import NativeIndex  # noqa: F401

__all__ = [
    "PointIndex", "build_index", "radius_query", "box_query", "knn_query",
    "native_available", "native_info", "normalize_points", "reference",
    "NativeIndex", "_PureBackend", "__version__",
]
