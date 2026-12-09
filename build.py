#!/usr/bin/env python3
"""Build the native extension in place.

The project has no third-party build dependency: one C++ translation unit is
compiled with the platform compiler into
``graphcore/_graphcore<EXT_SUFFIX>``.

    python3 build.py            # incremental
    python3 build.py --force    # always rebuild
"""

from __future__ import annotations

import os
import subprocess
import sys
import sysconfig

ROOT = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(ROOT, "src", "_graphcore.cpp")
HDR = os.path.join(ROOT, "src", "graphcore.hpp")
OUT_DIR = os.path.join(ROOT, "graphcore")


def ext_path() -> str:
    suffix = sysconfig.get_config_var("EXT_SUFFIX") or ".so"
    return os.path.join(OUT_DIR, "_graphcore" + suffix)


def compile_command() -> list[str]:
    cc = os.environ.get("CXX") or sysconfig.get_config_var("CXX") or sysconfig.get_config_var("CC") or "c++"
    # sysconfig's CXX often carries flags; keep only the compiler token.
    cc = cc.split()[0] if isinstance(cc, str) else "c++"
    py_inc = sysconfig.get_paths()["include"]
    plat_inc = sysconfig.get_paths().get("platinclude")
    includes = [py_inc]
    if plat_inc and plat_inc != py_inc:
        includes.append(plat_inc)

    if sys.platform == "darwin":
        link = ["-bundle", "-undefined", "dynamic_lookup", "-Wl,-dead_strip"]
    elif sys.platform == "win32":
        raise SystemExit(
            "Windows: build with `pip install .` (setup.py drives MSVC)"
        )
    else:
        link = ["-shared", "-pthread"]

    cmd = [
        cc, "-O3", "-std=c++17", "-fvisibility=hidden", "-Wall", "-Wextra",
        "-Wno-unused-parameter", "-Wno-missing-field-initializers",
    ]
    cmd += [f"-I{inc}" for inc in includes]
    cmd += [SRC, "-o", ext_path()]
    cmd += link
    return cmd


def build(force: bool = False) -> str:
    out = ext_path()
    os.makedirs(OUT_DIR, exist_ok=True)
    if (
        not force
        and os.path.exists(out)
        and os.path.getmtime(out) >= os.path.getmtime(SRC)
        and os.path.getmtime(out) >= os.path.getmtime(HDR)
    ):
        return out
    cmd = compile_command()
    print(" ".join(cmd), file=sys.stderr)
    subprocess.run(cmd, check=True)
    return out


def main(argv: list[str]) -> int:
    path = build(force="--force" in argv or "-f" in argv)
    print(f"built {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
