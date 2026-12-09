#!/usr/bin/env python3
"""Build the C extension without requiring setuptools/pip.

Runs the platform C compiler directly against ``sysconfig`` flags and drops
the resulting shared object next to ``fastbpe/_fastbpe.c``.  A conventional
``setup.py`` is also provided for environments where setuptools is available.

Usage:
    python3 tools/build_native.py            # build if stale
    python3 tools/build_native.py --force
"""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
import sysconfig
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "fastbpe" / "_fastbpe.c"
HEADER = ROOT / "fastbpe" / "_unicode_tables.h"
GEN = ROOT / "tools" / "gen_unicode_tables.py"


def output_path() -> Path:
    ext = sysconfig.get_config_var("EXT_SUFFIX") or ".so"
    return ROOT / "fastbpe" / f"_fastbpe{ext}"


def is_stale(out: Path) -> bool:
    if not out.exists():
        return True
    newest_src = max(SRC.stat().st_mtime, HEADER.stat().st_mtime)
    return out.stat().st_mtime < newest_src


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    if not HEADER.exists() or args.force:
        subprocess.check_call([sys.executable, str(GEN)])

    out = output_path()
    if not args.force and not is_stale(out):
        print(f"up to date: {out.relative_to(ROOT)}")
        return 0

    cc = sysconfig.get_config_var("CC") or os.environ.get("CC") or "cc"
    cflags = sysconfig.get_config_var("CFLAGS") or ""
    includes = subprocess.check_output(
        [sys.executable, "-c",
         "import sysconfig; print(sysconfig.get_path('include'))"],
        text=True,
    ).strip()
    include_cflags = f"-I{includes} -I{ROOT / 'fastbpe'}"
    # -fPIC is needed for shared objects on Linux; harmless on macOS.
    extra = ["-O3", "-fPIC", "-fvisibility=hidden", "-Wall", "-Wextra",
             "-Wno-unused-parameter", "-pthread"]
    if sys.platform == "darwin":
        min_os = sysconfig.get_config_var("MACOSX_DEPLOYMENT_TARGET")
        if min_os:
            extra.append(f"-mmacosx-version-min={min_os}")
        extra += ["-dynamiclib", "-undefined", "dynamic_lookup"]
    else:
        extra += ["-shared"]
        ldflags = sysconfig.get_config_var("LDFLAGS") or ""
        if ldflags:
            extra += ldflags.split()

    cmd = [cc] + cflags.split() + extra + include_cflags.split() + [
        str(SRC), "-o", str(out)
    ]
    print(" ".join(cmd))
    rc = subprocess.call(cmd)
    if rc != 0:
        return rc
    print(f"built {out.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
