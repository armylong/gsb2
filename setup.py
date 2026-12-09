"""Standard setuptools build (prefer tools/build_native.py when setuptools
is unavailable -- e.g. PEP 668 externally-managed environments)."""
from setuptools import Extension, setup

setup(
    name="fastbpe",
    version="1.0.0",
    description="High-throughput byte-level BPE encoder/decoder with a "
                "pure-Python reference implementation",
    packages=["fastbpe"],
    ext_modules=[
        Extension(
            "fastbpe._fastbpe",
            sources=["fastbpe/_fastbpe.c"],
            include_dirs=["fastbpe"],
            extra_compile_args=["-O3", "-Wall"],
        )
    ],
    python_requires=">=3.9",
)
