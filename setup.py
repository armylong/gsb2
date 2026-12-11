from setuptools import setup
from pybind11.setup_helpers import Pybind11Extension, build_ext

ext_modules = [
    Pybind11Extension(
        "factory_time_matcher",
        ["cpp/time_matcher.cpp"],
        extra_compile_args=["-O3"],
        cxx_std=17,
    ),
]

setup(
    name="factory_time_matcher",
    version="1.0.0",
    description="Deterministic cross-line timestamp matcher (C++ core, Python API)",
    ext_modules=ext_modules,
    cmdclass={"build_ext": build_ext},
)
