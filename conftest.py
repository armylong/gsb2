"""pytest 根引导: 保证从仓库根运行 `pytest tests` 时能 import falseaudit。

unittest 走 `python3 -m unittest discover -s tests` 时 cwd 已在 sys.path,
不需要本文件; 这里仅为 pytest 控制台脚本入口补齐仓库根路径。
"""

import os
import sys

_ROOT = os.path.dirname(os.path.abspath(__file__))
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)
