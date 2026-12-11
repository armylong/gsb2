#!/usr/bin/env python3
"""Build the scalefast C++ engine as a Python-loadable shared library.

Only a C++17 compiler is required (no pybind11 / Python headers): the engine
exposes a stable extern "C" ABI consumed via ctypes.

Usage:
    python3 tools/build_native.py            # build if the library is stale
    python3 tools/build_native.py --force    # rebuild even if up to date
    python3 tools/build_native.py --asan      # Address+Undefined sanitizer build
    python3 tools/build_native.py --print-path
"""
from __future__ import annotations

import argparse
import os
import platform
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "cpp" / "scale_core.cpp"
HEADER = ROOT / "cpp" / "scale_core.h"
OUT_DIR = ROOT / "scalefast" / "native"


def lib_name(asan: bool) -> str:
    if sys.platform == "darwin":
        return "libscalefast_asan.dylib" if asan else "libscalefast.dylib"
    return "libscalefast_asan.so" if asan else "libscalefast.so"


def output_path(asan: bool = False) -> Path:
    return OUT_DIR / lib_name(asan)


def is_stale(out: Path) -> bool:
    if not out.exists():
        return True
    newest = max(SRC.stat().st_mtime, HEADER.stat().st_mtime)
    return out.stat().st_mtime < newest


def _supports_flag(cxx: str, flag: str) -> bool:
    """True if the compiler accepts ``flag`` on a trivial translation unit."""
    try:
        proc = subprocess.run(
            [cxx, flag, "-std=c++17", "-fsyntax-only", "-x", "c++", "-"],
            input="int main() { return 0; }\n",
            text=True, capture_output=True, timeout=30,
        )
        return proc.returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--asan", action="store_true",
                        help="build with -fsanitize=address,undefined")
    parser.add_argument("--print-path", action="store_true",
                        help="print the library path and exit")
    args = parser.parse_args()

    out = output_path(args.asan)
    if args.print_path:
        print(out)
        return 0

    OUT_DIR.mkdir(parents=True, exist_ok=True)

    if not args.force and not args.asan and not is_stale(out):
        print(f"up to date: {out.relative_to(ROOT)}")
        return 0

    cxx = os.environ.get("CXX") or os.environ.get("CC") or "clang++"
    cmd = [
        cxx, "-std=c++17", "-O3", "-fPIC",
        "-fvisibility=hidden",
        "-Wall", "-Wextra", "-Wno-unused-parameter",
        "-I", str(ROOT / "cpp"),
    ]
    if args.asan:
        cmd += ["-g", "-O1", "-fsanitize=address,undefined",
                "-fno-omit-frame-pointer"]
    else:
        # A little extra tuning for the tight integer scan. The evaluation
        # runs on the build machine; probe support so the script still works
        # on compilers that reject -march=native.
        cmd += ["-DNDEBUG"]
        if _supports_flag(cxx, "-march=native") and \
                os.environ.get("SCALEFAST_NO_NATIVE_ARCH") != "1":
            cmd += ["-march=native"]

    if sys.platform == "darwin":
        cmd += ["-dynamiclib", "-o", str(out)]
        min_os = os.environ.get("MACOSX_DEPLOYMENT_TARGET")
        if min_os:
            cmd.insert(1, f"-mmacosx-version-min={min_os}")
    else:
        cmd += ["-shared", "-pthread", "-o", str(out)]

    cmd += [str(SRC)]

    print(" ".join(cmd))
    rc = subprocess.call(cmd)
    if rc != 0:
        print("native build failed", file=sys.stderr)
        return rc

    # Ad-hoc code signature on Apple Silicon so the dylib loads locally.
    if sys.platform == "darwin":
        subprocess.call(["codesign", "--force", "--sign", "-", str(out)],
                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    print(f"built {out.relative_to(ROOT)} ({out.stat().st_size / 1e6:.2f} MB, "
          f"{platform.machine()})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
