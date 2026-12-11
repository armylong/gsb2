"""流式数组入口 ingest_arrays 的正确性与内存回收测试。

验证高速 numpy 入口与逐段对象接口、参考路径给出完全一致的概率与标记,
并确认处理完的连续段被 compact 回收, 常驻内存不随累计段数增长。
"""

import unittest

import numpy as np

from thermal import (
    ColumnarBatchEngine,
    Flag,
    Kind,
    ProcessModel,
    SegmentRecord,
    run_reference,
)

TOL = 1e-7
K, F = 6, 6


class TestIngestArrays(unittest.TestCase):
    def setUp(self):
        self.model = ProcessModel.random(seed=77, K=K, F=F)
        self.rng = np.random.default_rng(77)

    def _reference(self, station, X, confirms=None):
        recs = []
        for i in range(X.shape[0]):
            conf = None if confirms is None else confirms[i]
            recs.append(
                SegmentRecord(
                    station=station,
                    seq_no=i,
                    generation=0,
                    kind=Kind.NORMAL,
                    features=X[i],
                    confirm=conf,
                )
            )
        groups = {(station, 0): recs}
        out = run_reference(self.model, groups)
        return {r.seq_no: r for r in out[(station, 0)]}

    def test_chunked_matches_reference(self):
        per = 500
        X = self.rng.normal(size=(per, F))
        expected = self._reference("S", X)

        eng = ColumnarBatchEngine(self.model)
        got = {}
        for start in range(0, per, 37):  # 非整除块大小
            end = min(start + 37, per)
            out = eng.ingest_arrays(
                "S", 0, np.arange(start, end), X[start:end]
            )
            for r in out:
                got[r.seq_no] = r
        self.assertEqual(set(got), set(expected))
        for seq, exp in expected.items():
            np.testing.assert_allclose(
                got[seq].probs, exp.probs, atol=TOL, err_msg=f"seq={seq}"
            )

    def test_shuffled_block_and_duplicates(self):
        per = 200
        X = self.rng.normal(size=(per, F))
        expected = self._reference("S", X)
        eng = ColumnarBatchEngine(self.model)
        latest = {}
        eng._sink = lambda kind, r: latest.__setitem__(r.seq_no, r)
        # 乱序块 + 块内重复 seq
        blocks = [range(0, 80), range(60, 140), range(120, 200)]  # 边界重叠
        for blk in blocks:
            idx = np.array(list(blk))
            self.rng.shuffle(idx)
            dup = idx[:10]  # 制造重复
            idx = np.concatenate([idx, dup])
            eng.ingest_arrays("S", 0, idx, X[idx])
        got = latest
        self.assertEqual(set(got), set(expected))
        for seq, exp in expected.items():
            np.testing.assert_allclose(got[seq].probs, exp.probs, atol=TOL)
        self.assertEqual(len(got), per)  # 重复未产生额外结果

    def test_confirmations_via_array(self):
        per = 100
        X = self.rng.normal(size=(per, F))
        confirms = np.full(per, -1, dtype=np.int64)
        confirms[10] = 2
        confirms[70] = 0
        expected = self._reference("S", X, confirms=[None if c < 0 else int(c) for c in confirms])
        eng = ColumnarBatchEngine(self.model)
        got = {}
        out = eng.ingest_arrays("S", 0, np.arange(per), X, confirm=confirms)
        for r in out:
            got[r.seq_no] = r
        for seq, exp in expected.items():
            np.testing.assert_allclose(got[seq].probs, exp.probs, atol=TOL)
            self.assertEqual(
                bool(got[seq].flags & Flag.CONFIRMED),
                bool(exp.flags & Flag.CONFIRMED),
            )

    def test_compact_reclaims_memory(self):
        # 持续喂入大量连续段后, 列内未消化记录应趋近于 0(都被 compact)
        eng = ColumnarBatchEngine(self.model)
        total = 20_000
        X = self.rng.normal(size=(total, F))
        chunk = 500
        max_pending = 0
        for start in range(0, total, chunk):
            end = min(start + chunk, total)
            eng.ingest_arrays("S", 0, np.arange(start, end), X[start:end])
            col = eng._cols[("S", 0)]
            max_pending = max(max_pending, col.n)
        col = eng._cols[("S", 0)]
        self.assertEqual(col.n, 0, "连续段处理完应全部 compact 回收")
        self.assertEqual(col.frontier, total - 1)
        # 任何时刻未消化窗口都不超过一个块
        self.assertLessEqual(max_pending, chunk)

    def test_tentative_storage_is_columnar(self):
        # 缺口期大量临时段必须存进列式 numpy 区, 而非逐段 Python 对象。
        # 用 200 工位 × 300 临时段, 断言临时区行数正确且总占用是紧凑数组。
        eng = ColumnarBatchEngine(self.model)
        n_stat, gap_tail = 200, 300
        for s in range(n_stat):
            X = self.rng.normal(size=(gap_tail + 20, F))
            eng.ingest_arrays(s, 0, np.arange(0, 10), X[0:10])
            # seq 10..19 缺失, 20..(20+gap_tail-1) 临时
            eng.ingest_arrays(s, 0, np.arange(20, 20 + gap_tail), X[20:20 + gap_tail])
        total_tent = sum(c.tent_n for c in eng._cols.values())
        self.assertEqual(total_tent, n_stat * gap_tail)
        # 每个工位的临时概率缓冲行数应与临时段数同阶(紧凑, 无 Python 对象列表)
        for c in eng._cols.values():
            self.assertEqual(c.tent_n, gap_tail)
            self.assertGreaterEqual(c.tent_probs.shape[0], gap_tail)
            # 临时结果不允许出现 dict/对象容器
            self.assertIsInstance(c.tent_probs, np.ndarray)

    def test_gap_then_backfill_via_arrays(self):
        per = 50
        X = self.rng.normal(size=(per, F))
        expected = self._reference("S", X)
        events = []
        eng = ColumnarBatchEngine(self.model, sink=lambda k, r: events.append((k, r)))
        eng.ingest_arrays("S", 0, np.arange(0, 10), X[0:10])
        # seq 10..19 缺失, 先到 20..49 -> 临时结果
        eng.ingest_arrays("S", 0, np.arange(20, 50), X[20:50])
        tentative = {r.seq_no for k, r in events if k == "tentative"}
        self.assertEqual(tentative, set(range(20, 50)))
        # 补齐 10..19 -> 回填, 全部收敛到参考值
        eng.ingest_arrays("S", 0, np.arange(10, 20), X[10:20])
        latest = {r.seq_no: r for _, r in events}
        self.assertEqual(set(latest), set(expected))
        for seq, exp in expected.items():
            np.testing.assert_allclose(latest[seq].probs, exp.probs, atol=TOL)


if __name__ == "__main__":
    unittest.main(verbosity=2)
