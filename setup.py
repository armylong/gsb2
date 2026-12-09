"""Standard setuptools build for environments where setuptools is available.

The repository also builds without any third-party packaging via
``build_native.sh`` (plain clang++ + python3-config), which is useful on
restricted / offline machines.
"""

from setuptools import setup, Extension

ext = Extension(
    name="fastsearch._native",
    sources=["fastsearch/_native.cpp"],
    language="c++",
    extra_compile_args=["-O3", "-std=c++17", "-fvisibility=hidden"],
    define_macros=[("NDEBUG", "1")],
)

setup(
    name="fastsearch",
    version="1.0.0",
    description="High-performance local boolean/phrase/BM25 retrieval engine",
    packages=["fastsearch"],
    ext_modules=[ext],
    python_requires=">=3.9",
)
