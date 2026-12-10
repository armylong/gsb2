"""高速窗口局部统计（C++ 核心 + ctypes 绑定）与对照实现。

公开接口：
    SpotStatsImage   持有一张底图（C++ 侧拷贝），可反复发起批次
    SpotStatsError   原生层错误
    alive_images     当前存活的原生图像句柄数
    reference_stats  纯 Python 对照（标准库实现，无 numpy 依赖）
    numpy_stats      numpy 向量化对照（需要 numpy）

为保证 ``reference_stats`` 在没有 numpy 的解释器里也能独立使用，
对 numpy 有依赖的原生绑定采用惰性导入：只有真正访问
``SpotStatsImage`` 等名称时才加载 numpy 与共享库。
"""

from .reference import reference_stats, numpy_stats  # noqa: F401

__all__ = [
    "SpotStatsImage",
    "SpotStatsError",
    "alive_images",
    "reference_stats",
    "numpy_stats",
]


def __getattr__(name):
    # PEP 562 模块级 __getattr__：惰性加载需要 numpy 的原生绑定。
    if name in ("SpotStatsImage", "SpotStatsError", "alive_images"):
        from . import native
        return getattr(native, name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
