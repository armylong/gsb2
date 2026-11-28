#!/usr/bin/env python3
"""启动双面拼版校样页 GUI。"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from imposition.ui import run  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(run())
