"""setuptools build hook for the C++ core.

``pip install .`` compiles ``src/windowstats.cpp`` into the package.  The
extension is written to the normal build location, so a wheel contains it and
imports never need the on-demand compiler fallback.
"""

from __future__ import annotations

import sys
import sysconfig

from setuptools import Extension, setup
from setuptools.command.build_ext import build_ext


class CoreExtension(Extension):
    def __init__(self):
        super().__init__(
            "windowstats._core",
            sources=["windowstats/src/windowstats.cpp"],
            extra_compile_args=["-O3", "-std=c++17", "-ffp-contract=off",
                                "-fno-fast-math"],
        )
        self.py_limited_api = False

    def _include_dirs(self):
        dirs = []
        include = sysconfig.get_paths().get("include")
        if include and include not in dirs:
            dirs.append(include)
        platinclude = sysconfig.get_paths().get("platinclude")
        if platinclude and platinclude not in dirs:
            dirs.append(platinclude)
        return dirs


class BuildExt(build_ext):
    def build_extensions(self):
        compiler_type = self.compiler.compiler_type
        for ext in self.extensions:
            ext.include_dirs.extend(ext._include_dirs())
            if compiler_type == "unix":
                if sys.platform == "darwin":
                    ext.extra_link_args = ["-undefined", "dynamic_lookup"]
        super().build_extensions()


setup(ext_modules=[CoreExtension()], cmdclass={"build_ext": BuildExt})
