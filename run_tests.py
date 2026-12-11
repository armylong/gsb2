#!/usr/bin/env python3
"""测试入口，兼容 ``python3 -I run_tests.py``（隔离模式下 cwd 不在 sys.path）。

用法::

    python3 run_tests.py                # 快速全套（不含百万片内存子进程）
    python3 -I run_tests.py             # 隔离模式同样可跑
    python3 run_tests.py --all          # 追加百万片 × 二十台 160MB 内存实测
    python3 run_tests.py tests.test_calibration
"""

import os
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

FAST_MODULES = [
    "tests.test_math",
    "tests.test_accumulator",
    "tests.test_analysis",
    "tests.test_symmetry",
    "tests.test_calibration",
    "tests.test_cli",
    "tests.test_scale_memory",  # 其中百万用例默认 skip，十万用例照常跑
]
ALL_MODULES = FAST_MODULES + []  # test_scale_memory 内的百万用例由环境变量开启


def main() -> int:
    args = sys.argv[1:]
    run_all = bool(args and args[0] == "--all")
    if run_all:
        os.environ["CERAMIC_RUN_SCALE"] = "1"
        names = FAST_MODULES
        args = args[1:]
    elif args:
        names = args
    else:
        names = FAST_MODULES

    loader = unittest.TestLoader()
    suite = unittest.TestSuite(loader.loadTestsFromName(name) for name in names)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    raise SystemExit(main())
