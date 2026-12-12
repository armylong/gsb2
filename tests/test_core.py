#!/usr/bin/env python3
"""任务 71337 核心核对套件入口 (无需 pytest)。

用法:
    cd repo && PYTHONPATH=src python3 tests/test_core.py
"""

from __future__ import annotations

import sys
from pathlib import Path

SRC = Path(__file__).resolve().parents[1] / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))

from dryer_batch.selftest import run_all  # noqa: E402

if __name__ == "__main__":
    report = run_all(verbose=True)
    sys.exit(1 if report.n_fail else 0)
