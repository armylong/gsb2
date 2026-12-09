"""pytest 兼容: 把仓库根目录加入 sys.path, 使 `import sensor_window` 可用。

零依赖运行请直接 `python3 tests/test_suite.py`(或 `python3 scripts/verify.py`)。
"""

import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)
