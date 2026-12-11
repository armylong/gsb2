#!/usr/bin/env python3
"""Build the native engine (if needed) and run the zero-dependency unittest
suite. Works with plain Python 3.12 + NumPy; pytest is not required.

Usage:
    python3 tools/run_tests.py                 # build if stale, run tests
    python3 tools/run_tests.py --no-build
    python3 tools/run_tests.py -v               # verbose unittest output
"""
from __future__ import annotations

import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))


def main() -> int:
    args = sys.argv[1:]
    do_build = "--no-build" not in args
    if "--no-build" in args:
        args.remove("--no-build")
    if do_build:
        rc = subprocess.call([sys.executable, str(ROOT / "tools" / "build_native.py")])
        if rc != 0:
            return rc

    loader = unittest.TestLoader()
    suite = loader.discover(start_dir=str(ROOT / "tests"),
                           pattern="test_*.py", top_level_dir=str(ROOT))
    runner = unittest.TextTestRunner(verbosity=2 if "-v" in args or "--verbose" in args else 1)
    result = runner.run(suite)
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    raise SystemExit(main())
