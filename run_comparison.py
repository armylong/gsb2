#!/usr/bin/env python3
"""一键运行: 缺陷版 vs 修复版 全量统计不变量对比.

用法:
    python3 run_comparison.py          # 完整模式 (数万次独立重复试验, 约1分钟)
    python3 run_comparison.py --quick  # 快速冒烟模式
"""

from statsketch.compare import main

if __name__ == "__main__":
    raise SystemExit(main())
