from setuptools import setup
from pybind11.setup_helpers import Pybind11Extension, build_ext
import numpy

ext_modules = [
    Pybind11Extension(
        "gapcheck._core",
        ["src/gapcheck/_core.cpp"],
        cxx_std=17,
        include_dirs=[numpy.get_include()],
        extra_compile_args=["-O3"],
    )
]

setup(ext_modules=ext_modules, cmdclass={"build_ext": build_ext})
