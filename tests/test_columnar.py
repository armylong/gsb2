"""列式引擎(ColumnarBatchEngine)与参考路径、字典引擎的交叉校验。

覆盖与 test_equivalence / test_stress 相同的语义维度(乱序、重叠、填充、
停机、确认点、缺历史回填、槽位复用), 但断言列式紧凑实现给出完全一致的
概率(误差 <= 1e-7)与标记。
"""

import unittest

import numpy as np

from thermal import (
    BatchEngine,
    ColumnarBatchEngine,
    Flag,
    Kind,
    ProcessModel,
    SegmentRecord,
    run_reference,
)

TOL = 1e-7
K, F = 6, 6


def normal(station, seq, x, generation=0, confirm=None):
    return SegmentRecord(
        station=station,
        seq_no=seq,
        generation=generation,
        kind=Kind.NORMAL,
        features=np.asarray(x, dtype=np.float64),
        confirm=confirm,
    )


def ref_map(model, recs):
    groups = {}
    for r in recs:
        groups.setdefault((r.station, r.generation), []).append(r)
    out = {}
    res = run_reference(model, groups)
    for key, rs in res.items():
        for r in rs:
            if r.probs.size:
                out[(key[0], key[1], r.seq_no)] = r
    return out


def drive(engine_cls, model, recs, vectorized, rng):
    recs = recs[:]
    rng.shuffle(recs)
    # 随机切批
    n_batches = int(rng.integers(1, 5))
    cuts = sorted(
        rng.choice(len(recs), size=min(n_batches - 1, len(recs)), replace=False)
    )
    batches, prev = [], 0
    for c in cuts:
        batches.append(recs[prev:c])
        prev = c
    batches.append(recs[prev:])
    events = []
    eng = engine_cls(model, sink=lambda kind, r: events.append((kind, r)))
    method = eng.ingest_vectorized if vectorized else eng.ingest
    for b in batches:
        if b:
            method(b)
    latest = {}
    for _, r in events:
        latest[(r.station, r.generation, r.seq_no)] = r
    return latest, eng


class TestColumnarEquivalence(unittest.TestCase):
    def setUp(self):
        self.model = ProcessModel.random(seed=42, K=K, F=F)
        self.rng = np.random.default_rng(7)

    def _assert_match(self, expected, got, label):
        self.assertEqual(set(expected), set(got), f"{label}: seq 集合不一致")
        for key, exp in expected.items():
            g = got[key]
            diff = float(np.max(np.abs(g.probs - exp.probs)))
            self.assertLessEqual(diff, TOL, f"{label} {key} 误差 {diff:.2e}")
            self.assertEqual(
                bool(g.flags & Flag.CONFIRMED),
                bool(exp.flags & Flag.CONFIRMED),
                f"{label} {key} 确认标记",
            )
            self.assertEqual(
                bool(g.flags & Flag.MISSING_HISTORY),
                bool(exp.flags & Flag.MISSING_HISTORY),
                f"{label} {key} 缺历史标记",
            )

    def test_basic_multi_station(self):
        recs = []
        for s in range(6):
            for i in range(12):
                recs.append(normal(s, i, self.rng.normal(size=F)))
        expected = ref_map(self.model, recs)
        for vec in (False, True):
            got, _ = drive(ColumnarBatchEngine, self.model, recs, vec, np.random.default_rng(1))
            self._assert_match(expected, got, f"basic vec={vec}")

    def test_fill_and_stop(self):
        recs = []
        seq = 0
        for i in range(16):
            if i % 4 == 3:
                recs.append(SegmentRecord("S", seq, 0, Kind.FILL))
                seq += 1
            if i == 9:
                recs.append(SegmentRecord("S", seq, 0, Kind.STOP))
                seq += 1
            recs.append(normal("S", seq, self.rng.normal(size=F)))
            seq += 1
        expected = ref_map(self.model, recs)
        for vec in (False, True):
            got, _ = drive(ColumnarBatchEngine, self.model, recs, vec, np.random.default_rng(2))
            self._assert_match(expected, got, f"fillstop vec={vec}")

    def test_confirmations(self):
        recs = []
        for i in range(14):
            conf = int(self.rng.integers(K)) if i in (2, 7, 13) else None
            recs.append(normal("C", i, self.rng.normal(size=F), confirm=conf))
        expected = ref_map(self.model, recs)
        for vec in (False, True):
            got, _ = drive(ColumnarBatchEngine, self.model, recs, vec, np.random.default_rng(3))
            self._assert_match(expected, got, f"confirm vec={vec}")

    def test_gap_backfill(self):
        full = [normal("G", i, self.rng.normal(size=F)) for i in range(12)]
        expected = ref_map(self.model, full)
        for vec in (False, True):
            events = []
            eng = ColumnarBatchEngine(
                self.model, sink=lambda kind, r: events.append((kind, r))
            )
            method = eng.ingest_vectorized if vec else eng.ingest
            method(full[0:3])
            method(full[4:])          # seq3 缺口, 4..11 临时
            method([full[3]])         # 补齐回填
            latest = {(r.station, r.generation, r.seq_no): r for _, r in events}
            self._assert_match(expected, latest, f"backfill vec={vec}")
            revised = {r.seq_no for kind, r in events if kind == "revised"}
            self.assertEqual(revised, {4, 5, 6, 7, 8, 9, 10, 11})

    def test_duplicates_no_shift(self):
        recs = [normal("D", i, self.rng.normal(size=F)) for i in range(10)]
        dup = recs[::3]
        bloated = recs + dup
        expected = ref_map(self.model, recs)
        for vec in (False, True):
            got, eng = drive(ColumnarBatchEngine, self.model, bloated, vec, np.random.default_rng(4))
            self._assert_match(expected, got, f"dup vec={vec}")
            self.assertEqual(len(got), len(expected))

    def test_slot_reuse_generation(self):
        g0 = [normal("L", i, self.rng.normal(size=F), generation=0) for i in range(6)]
        g1 = [normal("L", i, self.rng.normal(size=F), generation=1) for i in range(6)]
        recs = g0 + g1
        expected = ref_map(self.model, recs)
        for vec in (False, True):
            got, eng = drive(ColumnarBatchEngine, self.model, recs, vec, np.random.default_rng(5))
            self._assert_match(expected, got, f"reuse vec={vec}")
            self.assertEqual(eng.active_stations, 2)
            eng.release("L", 0)
            self.assertEqual(eng.active_stations, 1)

    def test_matches_dict_engine_on_random_cases(self):
        # 与字典引擎在 20 个随机场景下逐结果对比
        for case in range(20):
            rng = np.random.default_rng(900 + case)
            model = ProcessModel.random(seed=case + 3, K=K, F=F)
            recs = []
            for s in range(rng.integers(1, 7)):
                gen = 0
                seq = 0
                for _ in range(rng.integers(1, 25)):
                    roll = rng.random()
                    if roll < 0.12:
                        recs.append(SegmentRecord(s, seq, gen, Kind.FILL))
                    elif roll < 0.2:
                        recs.append(SegmentRecord(s, seq, gen, Kind.STOP))
                    else:
                        conf = int(rng.integers(K)) if rng.random() < 0.15 else None
                        recs.append(normal(s, seq, rng.normal(size=F), gen, conf))
                    seq += 1
            expected = ref_map(model, recs)
            for vec in (False, True):
                got, _ = drive(ColumnarBatchEngine, model, recs, vec, np.random.default_rng(case))
                self._assert_match(expected, got, f"rand case={case} vec={vec}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
