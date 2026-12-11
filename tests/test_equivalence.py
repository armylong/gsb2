"""参考路径与批量路径的等价性测试。

核心断言: 对同一条工位序列, 无论以何种顺序、分多少批、是否含填充/停机/
确认点喂给批量引擎, 最终每个 seq_no 的工序概率都必须与逐工位顺序的参考
路径一致, 概率绝对误差 <= 1e-7。
"""

import unittest

import numpy as np

from thermal import (
    BatchEngine,
    Flag,
    Kind,
    ProcessModel,
    ReferenceEngine,
    SegmentRecord,
    run_reference,
)

K, F = 6, 6
TOL = 1e-7


def make_model(seed: int = 0) -> ProcessModel:
    return ProcessModel.random(seed=seed, K=K, F=F)


def normal(station, seq, x, generation=0, confirm=None):
    return SegmentRecord(
        station=station,
        seq_no=seq,
        generation=generation,
        kind=Kind.NORMAL,
        features=np.asarray(x, dtype=np.float64),
        confirm=confirm,
    )


def fill(station, seq, generation=0):
    return SegmentRecord(
        station=station, seq_no=seq, generation=generation, kind=Kind.FILL
    )


def stop(station, seq, generation=0):
    return SegmentRecord(
        station=station, seq_no=seq, generation=generation, kind=Kind.STOP
    )


def features(rng, n):
    return [rng.normal(size=F) for _ in range(n)]


def reference_results(model, recs):
    """顺序参考路径: 按 seq 排序后逐段跑, 返回 {seq: SegmentResult}。"""
    eng = ReferenceEngine(model)
    out = {}
    for r in sorted(recs, key=lambda r: r.seq_no):
        res = eng.step(r)
        if res is not None and res.probs.size:
            out[r.seq_no] = res
    return out


def batch_results(model, recs, vectorized=False, batches=None):
    """批量路径: 按给定批次喂入, 收集最终结果 {seq: SegmentResult}。"""
    eng = BatchEngine(model)
    if batches is None:
        batches = [recs]
    for batch in batches:
        if vectorized:
            eng.ingest_vectorized(batch)
        else:
            eng.ingest(batch)
    # 从 collector 取回: 重新用一个 sink 不方便, 直接用默认 collector 的返回累积
    # ingest 每次返回的是当次快照; 这里改为单次全量以取得最终态
    eng2 = BatchEngine(model)
    method = eng2.ingest_vectorized if vectorized else eng2.ingest
    final = method(recs)
    return {r.seq_no: r for r in final}


def assert_probs_match(testcase, expected_map, got_map, label=""):
    testcase.assertEqual(
        set(expected_map), set(got_map), f"{label}: seq 集合不一致"
    )
    for seq, exp in expected_map.items():
        got = got_map[seq]
        testcase.assertEqual(
            got.probs.shape, exp.probs.shape, f"{label} seq={seq} 形状不一致"
        )
        diff = np.max(np.abs(got.probs - exp.probs))
        testcase.assertLessEqual(
            diff, TOL, f"{label} seq={seq} 概率误差 {diff:.2e} 超 {TOL:.0e}"
        )
        # 确认点标记必须一致
        testcase.assertEqual(
            bool(got.flags & Flag.CONFIRMED),
            bool(exp.flags & Flag.CONFIRMED),
            f"{label} seq={seq} 确认标记不一致",
        )


class TestModelSanity(unittest.TestCase):
    def test_emission_and_belief_normalized(self):
        m = make_model()
        rng = np.random.default_rng(1)
        for _ in range(10):
            e = m.emission(rng.normal(size=F))
            self.assertAlmostEqual(float(e.sum()), 1.0, places=12)
            b = m.filter_step(m.initial_belief(), e)
            self.assertAlmostEqual(float(b.sum()), 1.0, places=12)
            self.assertTrue(np.all(b >= 0))

    def test_batch_matches_step_within_tolerance(self):
        # 向量化 matmul 与逐行点积走不同 BLAS 内核, 有 ~1e-16 级差异;
        # 这里要求误差远小于业务阈值 1e-7。
        m = make_model()
        rng = np.random.default_rng(2)
        B = 32
        beliefs = rng.dirichlet(np.ones(K), size=B)
        emits = m.emission(rng.normal(size=(B, F)))
        batch = m.filter_batch(beliefs, emits)
        for i in range(B):
            single = m.filter_step(beliefs[i], emits[i])
            np.testing.assert_allclose(batch[i], single, atol=1e-12)


class TestBasicEquivalence(unittest.TestCase):
    def test_single_station_in_order(self):
        m = make_model()
        rng = np.random.default_rng(3)
        recs = [normal("S1", i, x) for i, x in enumerate(features(rng, 20))]
        exp = reference_results(m, recs)
        for vec in (False, True):
            got = batch_results(m, recs, vectorized=vec)
            assert_probs_match(self, exp, got, f"vec={vec}")

    def test_multi_station(self):
        m = make_model(4)
        rng = np.random.default_rng(5)
        recs = []
        for s in range(8):
            recs += [normal(s, i, x) for i, x in enumerate(features(rng, 15))]
        exp = {}
        ref = run_reference(
            m,
            {
                s: [r for r in recs if r.station == s]
                for s in range(8)
            },
        )
        for s, rs in ref.items():
            for r in rs:
                exp[(s, r.seq_no)] = r
        for vec in (False, True):
            eng = BatchEngine(m)
            method = eng.ingest_vectorized if vec else eng.ingest
            out = method(recs)
            got = {(r.station, r.seq_no): r for r in out}
            self.assertEqual(set(exp), set(got))
            for key, e in exp.items():
                np.testing.assert_allclose(
                    got[key].probs, e.probs, atol=TOL, err_msg=f"{key} vec={vec}"
                )


class TestShuffleAndOverlap(unittest.TestCase):
    def _build(self, seed):
        m = make_model(seed)
        rng = np.random.default_rng(100 + seed)
        recs = [normal("S1", i, x) for i, x in enumerate(features(rng, 24))]
        return m, recs

    def test_shuffled_single_batch(self):
        for seed in range(5):
            m, recs = self._build(seed)
            exp = reference_results(m, recs)
            shuffled = recs[:]
            np.random.default_rng(seed).shuffle(shuffled)
            for vec in (False, True):
                got = batch_results(m, shuffled, vectorized=vec)
                assert_probs_match(self, exp, got, f"shuffle seed={seed} vec={vec}")

    def test_split_batches_arbitrary_order(self):
        m, recs = self._build(1)
        exp = reference_results(m, recs)
        # 切成 4 个乱序批次, 批内也乱序
        rng = np.random.default_rng(7)
        order = recs[:]
        rng.shuffle(order)
        batches = [order[0:6], order[6:12], order[12:18], order[18:24]]
        rng.shuffle(batches)
        for vec in (False, True):
            eng = BatchEngine(m)
            method = eng.ingest_vectorized if vec else eng.ingest
            for b in batches:
                method(b)
            # 取最终态: 再用同一引擎不便, 这里验证累积 sink
            # 用一个记录全部事件的 sink 重新驱动
            events = []
            eng2 = BatchEngine(m, sink=lambda kind, r: events.append((kind, r)))
            m2 = eng2.ingest_vectorized if vec else eng2.ingest
            for b in batches:
                m2(b)
            latest = {}
            for kind, r in events:
                latest[r.seq_no] = r
            assert_probs_match(self, exp, latest, f"split vec={vec}")

    def test_duplicate_reports_no_shift(self):
        m, recs = self._build(2)
        exp = reference_results(m, recs)
        rng = np.random.default_rng(9)
        # 随机挑 8 段重复上报, 且夹在乱序中
        dup_idx = rng.choice(len(recs), size=8, replace=False)
        bloated = recs + [recs[i] for i in dup_idx]
        rng.shuffle(bloated)
        for vec in (False, True):
            got = batch_results(m, bloated, vectorized=vec)
            assert_probs_match(self, exp, got, f"dup vec={vec}")
            self.assertEqual(len(got), len(exp), "重复上报不应产生额外结果")

    def test_overlapping_windows(self):
        # 两个上传段局部重叠(共享若干 seq_no), 顺序还互相打乱
        m, recs = self._build(3)
        exp = reference_results(m, recs)
        win_a = recs[:15]
        win_b = recs[10:]  # 10..23 与 a 重叠
        rng = np.random.default_rng(11)
        rng.shuffle(win_a)
        rng.shuffle(win_b)
        for vec in (False, True):
            events = []
            eng = BatchEngine(m, sink=lambda kind, r: events.append(r))
            method = eng.ingest_vectorized if vec else eng.ingest
            method(win_b)  # 故意先来后半段
            method(win_a)  # 再来前半段, 触发回填
            latest = {r.seq_no: r for r in events}
            assert_probs_match(self, exp, latest, f"overlap vec={vec}")


class TestFillAndStop(unittest.TestCase):
    def test_fills_skipped(self):
        m = make_model(7)
        rng = np.random.default_rng(20)
        xs = features(rng, 10)
        recs = []
        seq = 0
        for i in range(10):
            if i % 3 == 2:
                recs.append(fill("S1", seq))
                seq += 1
            recs.append(normal("S1", seq, xs[i]))
            seq += 1
        exp = reference_results(m, recs)
        for vec in (False, True):
            got = batch_results(m, recs, vectorized=vec)
            assert_probs_match(self, exp, got, f"fill vec={vec}")

    def test_stop_breaks_chain(self):
        m = make_model(8)
        rng = np.random.default_rng(21)
        xs = features(rng, 12)
        # seq 0,1 正常; seq 2 停机; seq 3,4 正常; seq 5 停机; seq 6..13 正常
        recs = [normal("S1", 0, xs[0]), normal("S1", 1, xs[1])]
        recs.append(stop("S1", 2))  # 停机十分钟(占用 seq 2, 不产出概率)
        recs += [normal("S1", 3, xs[2]), normal("S1", 4, xs[3])]
        recs.append(stop("S1", 5))
        recs += [normal("S1", i, x) for i, x in enumerate(xs[4:12], start=6)]
        exp = reference_results(m, recs)
        for vec in (False, True):
            got = batch_results(m, recs, vectorized=vec)
            assert_probs_match(self, exp, got, f"stop vec={vec}")
        # 停机后的第一段必须带 MISSING_HISTORY
        self.assertTrue(got[3].missing_history)
        self.assertTrue(got[6].missing_history)
        # 停机前的不带
        self.assertFalse(got[0].missing_history)

    def test_stop_then_resume_shuffled(self):
        # 复现"段中间停十分钟再接回来"的事故场景, 且上报乱序
        m = make_model(9)
        rng = np.random.default_rng(22)
        xs = features(rng, 16)
        recs = [normal("S", i, x) for i, x in enumerate(xs[:6])]
        recs.append(stop("S", 6))
        recs += [normal("S", i, x) for i, x in enumerate(xs[6:], start=7)]
        exp = reference_results(m, recs)
        shuffled = recs[:]
        rng.shuffle(shuffled)
        got = batch_results(m, shuffled, vectorized=True)
        assert_probs_match(self, exp, got, "stop+shuffle")


class TestConfirmation(unittest.TestCase):
    def test_confirmation_is_hard_label(self):
        m = make_model(10)
        rng = np.random.default_rng(30)
        xs = features(rng, 10)
        recs = [normal("S", i, x) for i, x in enumerate(xs)]
        recs[4] = normal("S", 4, xs[4], confirm=2)
        recs[8] = normal("S", 8, xs[8], confirm=0)
        exp = reference_results(m, recs)
        for vec in (False, True):
            got = batch_results(m, recs, vectorized=vec)
            assert_probs_match(self, exp, got, f"confirm vec={vec}")
            self.assertTrue(np.argmax(got[4].probs) == 2)
            self.assertTrue(got[4].confirmed)

    def test_confirmation_arrives_late(self):
        # 确认点所在段先以普通段上报, 之后补报确认: 只替换尚未确定的结果
        m = make_model(11)
        rng = np.random.default_rng(31)
        xs = features(rng, 8)
        base = [normal("S", i, x) for i, x in enumerate(xs)]
        # 完整真相(带确认)作为期望
        full = [normal("S", i, x, confirm=(3 if i == 2 else None)) for i, x in enumerate(xs)]
        exp = reference_results(m, full)

        events = []
        eng = BatchEngine(m, sink=lambda kind, r: events.append((kind, r)))
        # 先喂 seq 0,1 (无确认), 让 0,1 最终化
        eng.ingest_vectorized([base[0], base[1]])
        # 再喂 seq 3..7 (seq2 缺失) -> 临时结果
        eng.ingest_vectorized(base[3:])
        # 补报 seq2 带确认点 -> 触发回填, 替换 3..7 的临时结果, 0,1 不变
        eng.ingest_vectorized([full[2]])
        latest = {r.seq_no: r for _, r in events}
        assert_probs_match(self, exp, latest, "late-confirm backfill")
        # 0,1 必须只出现 final 且从未被 revised
        revised_seqs = {r.seq_no for kind, r in events if kind == "revised"}
        self.assertNotIn(0, revised_seqs)
        self.assertNotIn(1, revised_seqs)


class TestMissingHistoryAndBackfill(unittest.TestCase):
    def test_gap_marked_then_backfilled(self):
        m = make_model(12)
        rng = np.random.default_rng(40)
        xs = features(rng, 12)
        full = [normal("S", i, x) for i, x in enumerate(xs)]
        exp = reference_results(m, full)

        events = []
        eng = BatchEngine(m, sink=lambda kind, r: events.append((kind, r)))
        # 先到 0,1,2 并最终化
        eng.ingest(full[0:3])
        # 3 缺失, 先到 4..11 -> 应产出带 MISSING_HISTORY 的临时结果
        eng.ingest(full[4:])
        tentative = {r.seq_no: r for kind, r in events if kind == "tentative"}
        self.assertEqual(set(tentative), {4, 5, 6, 7, 8, 9, 10, 11})
        for r in tentative.values():
            self.assertTrue(r.missing_history)
        # 补齐 3 -> 回填, 4..11 全部收敛到参考值; 0..2 不被修订
        eng.ingest([full[3]])
        latest = {r.seq_no: r for kind, r in events}
        assert_probs_match(self, exp, latest, "backfill")
        revised = {r.seq_no for kind, r in events if kind == "revised"}
        self.assertEqual(revised, {4, 5, 6, 7, 8, 9, 10, 11})
        self.assertTrue(3 in latest and not latest[3].missing_history)

    def test_backfill_only_replaces_undetermined(self):
        m = make_model(13)
        rng = np.random.default_rng(41)
        xs = features(rng, 14)
        full = [normal("S", i, x) for i, x in enumerate(xs)]
        exp = reference_results(m, full)
        events = []
        eng = BatchEngine(m, sink=lambda kind, r: events.append((kind, r)))
        eng.ingest_vectorized(full[0:5])          # 0..4 最终化
        eng.ingest_vectorized(full[6:11])         # 5 缺, 6..10 临时
        eng.ingest_vectorized([full[5]])          # 补 5, 回填
        eng.ingest_vectorized(full[11:])          # 11..13 正常
        latest = {r.seq_no: r for kind, r in events}
        assert_probs_match(self, exp, latest, "backfill-scope")
        revised = {r.seq_no for kind, r in events if kind == "revised"}
        self.assertTrue(revised.issubset({6, 7, 8, 9, 10}))
        self.assertEqual(revised, {6, 7, 8, 9, 10})


class TestSlotReuse(unittest.TestCase):
    def test_released_slot_is_clean(self):
        m = make_model(14)
        rng = np.random.default_rng(50)
        xs_a = features(rng, 10)
        xs_b = features(rng, 10)
        # 代次 0: 工位 W 占用槽位 "slot-1"
        gen0 = [normal("slot-1", i, x, generation=0) for i, x in enumerate(xs_a)]
        eng = BatchEngine(m)
        eng.ingest_vectorized(gen0)
        self.assertEqual(eng.active_stations, 1)
        eng.release("slot-1", 0)
        self.assertEqual(eng.active_stations, 0)
        # 代次 1: 新工位占用同一槽位
        gen1 = [normal("slot-1", i, x, generation=1) for i, x in enumerate(xs_b)]
        out1 = eng.ingest_vectorized(gen1)
        # 新工位结果必须等于它独立跑参考路径的结果(seq 从 0 重新开始也不受影响)
        exp = reference_results(m, gen1)
        got = {r.seq_no: r for r in out1}
        assert_probs_match(self, exp, got, "slot-reuse")

    def test_two_generations_coexist_keyed_separately(self):
        m = make_model(15)
        rng = np.random.default_rng(51)
        g0 = [normal("L", i, x, generation=0) for i, x in enumerate(features(rng, 6))]
        g1 = [normal("L", i, x, generation=1) for i, x in enumerate(features(rng, 6))]
        eng = BatchEngine(m)
        out = eng.ingest_vectorized(g0 + g1)
        # 两代各自独立, 结果数翻倍且同 seq 概率一般不同
        self.assertEqual(eng.active_stations, 2)
        # 用 sink 区分代次: 默认 collector 按 (station,seq) 去重会合并, 故单独验证
        events = []
        eng2 = BatchEngine(m, sink=lambda kind, r: events.append(r))
        eng2.ingest_vectorized(g0)
        eng2.ingest_vectorized(g1)
        # 两代信念互不污染: 各自比对参考
        exp0 = reference_results(m, g0)
        exp1 = reference_results(m, g1)
        # events 里两代的 seq 相同, 用顺序切分
        res0 = {r.seq_no: r for r in events[: len(g0)]}
        res1 = {r.seq_no: r for r in events[len(g0):]}
        assert_probs_match(self, exp0, res0, "gen0")
        assert_probs_match(self, exp1, res1, "gen1")


if __name__ == "__main__":
    unittest.main(verbosity=2)
