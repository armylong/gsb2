#!/usr/bin/env python3
"""CLI 启动器：在隔离模式（-I）下也能找到仓库内的 retest_flow 包。

用法与 ``python -m retest_flow.cli`` 完全一致，例如::

    python3 -I rtflow.py init-run --db run/train.db --events run/events.jsonl \
        --n-features 16 --n-classes 5
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from retest_flow.cli import main  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(main())
