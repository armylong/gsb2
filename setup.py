"""Setup script.

Users run ``pip install .`` (or ``python3 build.py`` for an in-place build).
The extension is a single C++17 translation unit with no third-party
dependency, so the build works on stock CPython + a C++ compiler.
"""

from __future__ import annotations

import sys

from setuptools import setup, Extension

extra_compile_args = []
if sys.platform == "darwin":
    # setuptools already emits -bundle -undefined dynamic_lookup for macOS
    extra_compile_args = ["-std=c++17", "-O3", "-fvisibility=hidden",
                          "-Wall", "-Wextra", "-Wno-unused-parameter"]
    extra_link_args = ["-Wl,-dead_strip"]
elif sys.platform == "win32":
    extra_compile_args = ["/std:c++17", "/O2"]
    extra_link_args = []
else:
    extra_compile_args = ["-std=c++17", "-O3", "-fvisibility=hidden",
                          "-Wall", "-Wextra", "-Wno-unused-parameter"]
    extra_link_args = ["-pthread"]

ext = Extension(
    "graphcore._graphcore",
    sources=["src/_graphcore.cpp"],
    depends=["src/graphcore.hpp"],
    include_dirs=["src"],
    language="c++",
    extra_compile_args=extra_compile_args,
    extra_link_args=extra_link_args,
)

setup(
    name="graphcore",
    version="1.0.0",
    description="Native graph analysis core: shortest paths, SCCs, critical path",
    packages=["graphcore"],
    ext_modules=[ext],
    python_requires=">=3.9",
)
