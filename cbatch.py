#!/usr/bin/env python3
"""colorbatch 根启动器，保证 `python3 -I cbatch.py ...` 时能找到包。"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from colorbatch.cli import main  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(main())
