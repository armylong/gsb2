"""setuptools 打包入口(可选)。

本项目默认用 ``bash scripts/build.sh`` 直接调用 clang++ 构建, 不依赖 setuptools。
若环境中有 setuptools, 也可以:

    python3 -m pip install -e .
    # 或
    python3 setup.py build_ext --inplace
"""

from setuptools import Extension, setup

ext = Extension(
    "sensor_window._core",
    sources=["src/core.cpp"],
    language="c++",
    extra_compile_args=["-std=c++17", "-O3", "-ffp-contract=off"],
    extra_link_args=["-undefined", "dynamic_lookup"] if __import__("sys").platform == "darwin" else [],
)

setup(
    name="sensor-window-fast",
    version="1.0.0",
    description="High-performance sliding-window sensor statistics and consecutive-breach alerting (C++ core, stdlib-only Python API)",
    packages=["sensor_window"],
    ext_modules=[ext],
    python_requires=">=3.9",
    license="MIT",
)
