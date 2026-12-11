#!/usr/bin/env python3
"""Build the native fast path and report what was produced.

    python build.py                 # compile into build/alignfast_core.*
    python build.py --install       # also copy into alignfast/_lib/
    python build.py --plain         # single-architecture, no universal try

The smoke check runs in a fresh interpreter because ``alignfast._native``
resolves its library path when it is first imported; importing it in this
process before the artifact exists would cache the "unavailable" decision.
"""

from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--install", action="store_true",
                        help="copy the library into alignfast/_lib")
    parser.add_argument("--plain", action="store_true",
                        help="skip the universal binary attempt on macOS")
    args = parser.parse_args(argv)

    sys.path.insert(0, str(ROOT))
    from alignfast._native import build_library, library_name

    target = build_library(ROOT / "native", ROOT / "build" / library_name(),
                           universal=not args.plain)
    print(f"built {target}")
    if args.install:
        destination = ROOT / "alignfast" / "_lib" / library_name()
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(target, destination)
        print(f"installed {destination}")

    code = (
        "import alignfast\n"
        "from alignfast import AlignIndex\n"
        "print('native_available=' + str(alignfast.native_available()))\n"
        "if alignfast.native_available():\n"
        "    print('smoke: ' + repr(AlignIndex([0.0, 1.0], [10.0, 20.0], [0, 0])))\n"
    )
    result = subprocess.run([sys.executable, "-c", code], cwd=str(ROOT),
                            capture_output=True, text=True)
    print(result.stdout.rstrip())
    if result.returncode != 0:
        print(result.stderr.rstrip(), file=sys.stderr)
    return result.returncode


if __name__ == "__main__":
    raise SystemExit(main())
