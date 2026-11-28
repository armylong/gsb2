"""命令行入口。

用法:
    python -m cuesplitter                 # 启动 GUI
    python -m cuesplitter selftest        # 无界面自检 (核心逻辑全量验证)
    python -m cuesplitter demo <目录>     # 只生成演示卷
"""

from __future__ import annotations

import sys


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if argv and argv[0] == "selftest":
        from .selftest import run_selftest
        return run_selftest(argv[1:])
    if argv and argv[0] == "demo":
        from pathlib import Path
        from .demo import generate_demo
        out = argv[1] if len(argv) > 1 else "./demo_out"
        paths = generate_demo(Path(out))
        for k, v in paths.items():
            print(f"{k}: {v}")
        return 0
    from .gui import run
    return run()


if __name__ == "__main__":
    raise SystemExit(main())
