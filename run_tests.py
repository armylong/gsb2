#!/usr/bin/env python3
"""测试入口，兼容 ``python3 -I``（隔离模式下 cwd 不在 sys.path 中）。

用法::

    python3 -I run_tests.py                # 除百万回放外的全部用例
    python3 -I run_tests.py --all          # 含百万级内存回放（较慢）
    python3 -I run_tests.py tests.test_resume
"""

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

if __name__ == "__main__":
    args = sys.argv[1:]
    if args and args[0] == "--all":
        names = [
            "tests.test_chunking_attribution",
            "tests.test_freeze_no_update",
            "tests.test_determinism",
            "tests.test_resume",
            "tests.test_schema_swap",
            "tests.test_million_replay",
        ]
    elif args:
        names = args
    else:
        names = [
            "tests.test_chunking_attribution",
            "tests.test_freeze_no_update",
            "tests.test_determinism",
            "tests.test_resume",
            "tests.test_schema_swap",
        ]
    loader = unittest.TestLoader()
    suite = unittest.TestSuite(loader.loadTestsFromName(n) for n in names)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    sys.exit(0 if result.wasSuccessful() else 1)
