#!/usr/bin/env python3
"""
最小上手示例：构造订单流 -> 分别用参考引擎与加速引擎回放 -> 比对 -> 取结果。

运行：python3 examples/quickstart.py
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from matching_engine import ReferenceEngine, FastEngine, events as E
from matching_engine.fast import events_to_columns


def main():
    # 1. 构造订单流（6 元组：事件类型, 单号, 方向, 委托类型, 价格, 数量）
    events = [
        E.new_order(1, E.SIDE_BUY, E.TYPE_LIMIT, 100, 10),   # 买挂单
        E.new_order(2, E.SIDE_BUY, E.TYPE_LIMIT, 99, 5),
        E.new_order(3, E.SIDE_SELL, E.TYPE_LIMIT, 100, 4),   # 卖单穿买一
        E.new_order(4, E.SIDE_SELL, E.TYPE_IOC, 100, 100),   # IOC 吃残量即撤
        E.modify(2, 101, 5),                                 # 改价穿越
        E.cancel(99),                                        # 未知撤单 -> 拒绝
    ]

    # 2. 纯 Python 参考引擎
    ref = ReferenceEngine(record_snapshots=True)
    ref.run(events)

    # 3. C++ 加速引擎：逐 tuple 入口
    fast = FastEngine(record_snapshots=True)
    fast.run(events)

    # 3b. 列式入口（参数扫描热路径；array('q') 零拷贝，一次拆分多次复用）
    fast_col = FastEngine(record_snapshots=True)
    fast_col.run_columns(events_to_columns(events))

    # 4. 逐字段一致性
    assert ref.result() == fast.result() == fast_col.result()
    assert ref.get_book() == fast.get_book()

    print("成交明细 (seq, 吃单号, 挂单号, 方向, 价格, 数量):")
    for trade in fast.trades:
        print("  ", trade)
    print("\n拒绝记录 (seq, 单号, 原因码):")
    for rej in fast.rejects:
        print("  ", rej)
    print("\n最终盘口 (bids, asks):", fast.get_book())
    print("\n参考引擎与加速引擎输出 100% 一致 ✓")


if __name__ == "__main__":
    main()
