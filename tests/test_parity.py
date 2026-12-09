"""
参考引擎与 C++ 加速引擎的逐条一致性测试。

比对口径：trades / rejects / 每事件盘口快照 / 最终簿子 / 活跃订单
全部使用 Python == 比较，任何一条字段（含拒绝原因码、seq、双方单号、
成交价、成交量）不一致即失败。
"""

import os
import random
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from matching_engine import ReferenceEngine, FastEngine, events as E
from tests import streamgen


def _run_pair(events, snapshots=True):
    ref = ReferenceEngine(record_snapshots=snapshots)
    fast = FastEngine(record_snapshots=snapshots)
    ref.run(events)
    fast.run(events)
    return ref, fast


class TestParity(unittest.TestCase):

    def assertEnginesEqual(self, ref, fast):
        self.assertEqual(ref.trades, fast.trades, "trades 分歧")
        self.assertEqual(ref.rejects, fast.rejects, "rejects 分歧")
        self.assertEqual(ref.snapshots, fast.snapshots, "snapshots 分歧")
        self.assertEqual(ref.get_book(), fast.get_book(), "book 分歧")
        self.assertEqual(ref.get_orders(), fast.get_orders(),
                         "active orders 分歧")
        self.assertEqual(ref.result(), fast.result(), "result() 分歧")

    def test_empty_stream(self):
        ref, fast = _run_pair([])
        self.assertEnginesEqual(ref, fast)

    def test_basic_cross(self):
        events = [
            E.new_order(1, E.SIDE_BUY, E.TYPE_LIMIT, 100, 10),
            E.new_order(2, E.SIDE_SELL, E.TYPE_LIMIT, 99, 4),
            E.new_order(3, E.SIDE_SELL, E.TYPE_LIMIT, 100, 3),
        ]
        ref, fast = _run_pair(events)
        self.assertEnginesEqual(ref, fast)
        # 成交价恒取 maker 挂单价：卖单 99 主动穿买一 100 -> 成交价 100；
        # 随后卖单 100 与买单残量按 100 成交
        self.assertEqual(ref.trades, [
            (2, 2, 1, -1, 100, 4),
            (3, 3, 1, -1, 100, 3),
        ])
        # 买一残量 3 挂在 100
        self.assertEqual(ref.get_book(), ([(100, 3)], []))

    def test_price_time_priority(self):
        events = [
            E.new_order(1, E.SIDE_SELL, E.TYPE_LIMIT, 100, 5),
            E.new_order(2, E.SIDE_SELL, E.TYPE_LIMIT, 100, 5),
            E.new_order(3, E.SIDE_SELL, E.TYPE_LIMIT, 99, 5),
            E.new_order(4, E.SIDE_BUY, E.TYPE_LIMIT, 100, 12),
        ]
        ref, fast = _run_pair(events)
        self.assertEnginesEqual(ref, fast)
        # 99 的 3 号先成交 5；同价 100 上 1 号先于 2 号
        self.assertEqual([t[2] for t in ref.trades], [3, 1, 2])
        self.assertEqual([t[4] for t in ref.trades], [99, 100, 100])

    def test_ioc_never_rests(self):
        events = [
            E.new_order(1, E.SIDE_SELL, E.TYPE_LIMIT, 100, 5),
            E.new_order(2, E.SIDE_BUY, E.TYPE_IOC, 100, 10),
            E.new_order(3, E.SIDE_BUY, E.TYPE_IOC, 1, 10),  # 零成交即撤
        ]
        ref, fast = _run_pair(events)
        self.assertEnginesEqual(ref, fast)
        self.assertEqual(len(ref.trades), 1)
        bids, asks = ref.get_book()
        self.assertEqual(bids, [])  # IOC 残量不挂单

    def test_fok_all_or_nothing(self):
        events = [
            E.new_order(1, E.SIDE_SELL, E.TYPE_LIMIT, 100, 5),
            E.new_order(2, E.SIDE_SELL, E.TYPE_LIMIT, 101, 5),
            # 限制价 100 只能吃 5，需要 12 -> 整单拒绝、零成交
            E.new_order(3, E.SIDE_BUY, E.TYPE_FOK, 100, 12),
            # 恰好 10 -> 全吃
            E.new_order(4, E.SIDE_BUY, E.TYPE_FOK, 101, 10),
        ]
        ref, fast = _run_pair(events)
        self.assertEnginesEqual(ref, fast)
        self.assertIn((3, 3, E.REJ_FOK_CANNOT_FILL), ref.rejects)
        self.assertEqual(len(ref.trades), 2)
        self.assertEqual(sum(t[5] for t in ref.trades), 10)

    def test_cancel_and_modify(self):
        events = [
            E.new_order(1, E.SIDE_BUY, E.TYPE_LIMIT, 100, 10),
            E.new_order(2, E.SIDE_BUY, E.TYPE_LIMIT, 100, 10),
            E.cancel(1),                      # 撤队头
            E.new_order(3, E.SIDE_SELL, E.TYPE_LIMIT, 100, 10),
            E.modify(2, 101, 10),             # 改价穿越 -> 主动吃
            E.modify(99, 100, 1),             # 未知改单
            E.cancel(99),                     # 未知撤单
        ]
        ref, fast = _run_pair(events)
        self.assertEnginesEqual(ref, fast)
        # 3 号卖单只能与 2 号成交（1 号已撤，绝不能出现在成交里）
        self.assertTrue(all(t[2] != 1 for t in ref.trades))

    def test_modify_invalid_keeps_original(self):
        events = [
            E.new_order(1, E.SIDE_BUY, E.TYPE_LIMIT, 100, 10),
            E.modify(1, 0, 5),
            E.modify(1, 100, 0),
            E.modify(1, -1, -1),
        ]
        ref, fast = _run_pair(events)
        self.assertEnginesEqual(ref, fast)
        self.assertEqual(len(ref.rejects), 3)
        self.assertEqual(ref.get_book(), ([(100, 10)], []))

    def test_duplicate_and_reused_ids(self):
        events = [
            E.new_order(1, E.SIDE_BUY, E.TYPE_LIMIT, 100, 10),
            E.new_order(1, E.SIDE_SELL, E.TYPE_LIMIT, 90, 10),  # 重复
            E.cancel(1),
            E.new_order(1, E.SIDE_SELL, E.TYPE_LIMIT, 90, 7),   # 复用
        ]
        ref, fast = _run_pair(events)
        self.assertEnginesEqual(ref, fast)
        self.assertIn((2, 1, E.REJ_DUPLICATE_ID), ref.rejects)

    def test_sweep_stream(self):
        ref, fast = _run_pair(streamgen.sweep_stream())
        self.assertEnginesEqual(ref, fast)

    def test_deep_book_stream(self):
        # 深厚簿下朴素引擎为 O(n^2)，关闭快照（快照一致性已由其他用例覆盖），
        # 建仓规模控制在快速回归区间
        events = streamgen.deep_book_stream(
            events_n=3000, seed=11, n_levels=80, per_level=20)
        ref, fast = _run_pair(events, snapshots=False)
        self.assertEqual(ref.trades, fast.trades)
        self.assertEqual(ref.rejects, fast.rejects)
        self.assertEqual(ref.get_book(), fast.get_book())
        self.assertEqual(ref.get_orders(), fast.get_orders())

    def test_column_entry_matches_tuple_entry(self):
        # 列式入口与逐 tuple 入口、参考引擎三者必须一致
        from matching_engine.fast import events_to_columns
        events = streamgen.mixed_stream(5000, seed=99)
        cols = events_to_columns(events)
        ref = ReferenceEngine(record_snapshots=True)
        fast_tup = FastEngine(record_snapshots=True)
        fast_col = FastEngine(record_snapshots=True)
        ref.run(events)
        fast_tup.run(events)
        fast_col.run_columns(cols)
        self.assertEqual(ref.result(), fast_col.result())
        self.assertEqual(fast_tup.result(), fast_col.result())
        self.assertEqual(ref.get_orders(), fast_col.get_orders())

    def test_churn_stream(self):
        ref, fast = _run_pair(streamgen.churn_stream())
        self.assertEnginesEqual(ref, fast)

    def test_adversarial_stream(self):
        ref, fast = _run_pair(streamgen.adversarial_stream())
        self.assertEnginesEqual(ref, fast)
        # 七种拒绝原因码都应被覆盖到
        reasons = {r[2] for r in ref.rejects}
        for code in (E.REJ_BAD_EVENT, E.REJ_BAD_SIDE, E.REJ_BAD_TYPE,
                     E.REJ_BAD_PRICE, E.REJ_BAD_QTY, E.REJ_UNKNOWN_ID,
                     E.REJ_DUPLICATE_ID, E.REJ_FOK_CANNOT_FILL):
            self.assertIn(code, reasons, f"未覆盖拒绝码 {code}")

    def test_cancel_all_releases_book(self):
        ref, fast = _run_pair(streamgen.cancel_all_then_verify())
        self.assertEnginesEqual(ref, fast)
        self.assertEqual(ref.get_book(), ([], []))
        self.assertEqual(ref.get_orders(), {})

    def test_randomized_parity_many_seeds(self):
        # 朴素参考引擎为 O(n^2)，规模保持在快速回归区间，靠 seed 覆盖面
        for seed in range(30):
            events = streamgen.mixed_stream(1500, seed=seed)
            ref, fast = _run_pair(events)
            self.assertEnginesEqual(ref, fast)

    def test_large_parity_no_snapshots(self):
        # 较大流量关闭快照，验证成交 / 拒绝 / 终态一致
        events = streamgen.mixed_stream(8000, seed=1234)
        ref, fast = _run_pair(events, snapshots=False)
        self.assertEqual(ref.trades, fast.trades)
        self.assertEqual(ref.rejects, fast.rejects)
        self.assertEqual(ref.get_book(), fast.get_book())
        self.assertEqual(ref.get_orders(), fast.get_orders())

    def test_reset_is_clean(self):
        events = streamgen.mixed_stream(2000, seed=5)
        ref = ReferenceEngine(record_snapshots=True)
        fast = FastEngine(record_snapshots=True)
        ref.run(events); fast.run(events)
        ref.reset(); fast.reset()
        self.assertEnginesEqual(ref, fast)
        # reset 后再跑一段，槽位复用路径也必须一致
        events2 = streamgen.mixed_stream(2000, seed=6)
        ref.run(events2); fast.run(events2)
        self.assertEnginesEqual(ref, fast)

    def test_single_process_matches_batch_run(self):
        events = streamgen.mixed_stream(1000, seed=8)
        ref = ReferenceEngine(record_snapshots=True)
        fast = FastEngine(record_snapshots=True)
        for ev in events:
            ref.process(ev)
            fast.process(ev)
        self.assertEnginesEqual(ref, fast)

    def test_slot_reuse_after_cancel_all(self):
        # 全部成交/撤单后订单槽位释放；reset 后同编号重新建仓，
        # 验证 free-list 槽位复用不串号、与全新引擎逐字段一致
        events = streamgen.cancel_all_then_verify()
        fast = FastEngine()
        fast.run(events)
        self.assertEqual(fast.get_book(), ([], []))
        self.assertEqual(fast.get_orders(), {})
        fast.reset()
        fast.run(events[:200])
        ref = ReferenceEngine()
        ref.run(events[:200])
        self.assertEqual(fast.get_orders(), ref.get_orders())
        self.assertEqual(fast.get_book(), ref.get_book())
        self.assertEqual(fast.trades, ref.trades)


if __name__ == "__main__":
    unittest.main(verbosity=2)
