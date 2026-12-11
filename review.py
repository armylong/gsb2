#!/usr/bin/env python3
"""仓库根目录 CLI 垫片，兼容 ``python3 -I review.py ...`` 隔离模式。

``python3 -I`` 不会把当前目录加入 ``sys.path``，这里显式把脚本所在目录
（即仓库根）插入路径后再调用包入口。
"""

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from ceramic_review.cli import main  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(main())
