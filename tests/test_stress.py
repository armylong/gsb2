"""30 种长短组合 + 暂停重开 + 输入重排的随机压力测试。

每个用例随机决定:
* 工位数量与每个工位的小段数(长短组合);
* 填充位置、真停机、确认点的分布;
* 上传批次的切分、批间与批内的乱序方式、重复上报比例。

断言两条批量路径(标量 / 向量化)对每个 seq_no 的概率都与逐工位参考路径
一致, 绝对误差 <= 1e-7, 且缺历史/确认标记一致。
"""

import unittest
from itertools import count

import numpy as np

from thermal import (
    BatchEngine,
    Flag,
    Kind,
    ProcessModel,
    SegmentRecord,
    run_reference,
)

TOL = 1e-7
K, F = 6, 6
N_CASES = 30


def _build_case(seed: int):
    rng = np.random.default_rng(seed)
    model = ProcessModel.random(seed=seed * 7 + 1, K=K, F=F)

    n_stations = rng.integers(1, 9)
    by_station = {}
    all_records = []
    for s in range(n_stations):
        length = int(rng.integers(1, 40))  # 长短组合
        recs = []
        seq = 0
        gen = 0
        for _ in range(length):
            roll = rng.random()
            if roll < 0.12:
                recs.append(
                    SegmentRecord(
                        station=s, seq_no=seq, generation=gen, kind=Kind.FILL
                    )
                )
            elif roll < 0.20:
                recs.append(
                    SegmentRecord(
                        station=s, seq_no=seq, generation=gen, kind=Kind.STOP
                    )
                )
            else:
                confirm = (
                    int(rng.integers(K)) if rng.random() < 0.15 else None
                )
                recs.append(
                    SegmentRecord(
                        station=s,
                        seq_no=seq,
                        generation=gen,
                        kind=Kind.NORMAL,
                        features=rng.normal(size=F),
                        confirm=confirm,
                    )
                )
            seq += 1
        # 偶发槽位复用: 同一工位号, 代次 +1, 新生命周期编号从 0 重新开始
        if rng.random() < 0.3:
            gen = 1
            seq = 0  # 新工位占用槽位, 编号独立重启
            for _ in range(int(rng.integers(1, 6))):
                recs.append(
                    SegmentRecord(
                        station=s,
                        seq_no=seq,
                        generation=gen,
                        kind=Kind.NORMAL,
                        features=rng.normal(size=F),
                    )
                )
                seq += 1
        by_station[s] = recs
        all_records.extend(recs)
    return model, by_station, all_records, rng


def _scramble(records, rng):
    """切成随机批次, 批间批内都乱序, 并随机注入重复上报。"""
    recs = records[:]
    rng.shuffle(recs)
    # 注入重复片段
    if recs and rng.random() < 0.7:
        n_dup = int(rng.integers(1, max(2, len(recs) // 3 + 1)))
        dups = [recs[int(i)] for i in rng.integers(0, len(recs), size=n_dup)]
        recs = recs + dups
        rng.shuffle(recs)
    # 切批
    n_batches = int(rng.integers(1, 6))
    cuts = sorted(rng.choice(len(recs), size=min(n_batches - 1, len(recs)), replace=False))
    batches = []
    prev = 0
    for c in cuts:
        batches.append(recs[prev:c])
        prev = c
    batches.append(recs[prev:])
    return [b for b in batches if b]


def _run_batch(model, records, rng, vectorized):
    batches = _scramble(records, rng)
    events = []
    eng = BatchEngine(model, sink=lambda kind, r: events.append((kind, r)))
    method = eng.ingest_vectorized if vectorized else eng.ingest
    for b in batches:
        method(b)
    # 每个 (station, generation, seq) 取最新版本
    latest = {}
    for _, r in events:
        latest[(r.station, r.generation, r.seq_no)] = r
    return latest, eng


class TestThirtyCombinations(unittest.TestCase):
    def test_all_cases_match_reference(self):
        max_diff_seen = 0.0
        for case_id in range(N_CASES):
            model, by_station, all_records, _ = _build_case(1000 + case_id)

            # 参考路径: 严格按 (station, generation, seq) 排序
            ref_groups = {}
            for s, recs in by_station.items():
                for gen in {r.generation for r in recs}:
                    ref_groups[(s, gen)] = sorted(
                        [r for r in recs if r.generation == gen],
                        key=lambda r: r.seq_no,
                    )
            ref_out = run_reference(model, ref_groups)
            expected = {}
            for key, results in ref_out.items():
                for r in results:
                    if r.probs.size:
                        expected[(key[0], key[1], r.seq_no)] = r

            for vectorized in (False, True):
                rng = np.random.default_rng(5000 + case_id)
                got, eng = _run_batch(model, all_records, rng, vectorized)
                label = f"case={case_id} vec={vectorized}"
                self.assertEqual(
                    set(expected), set(got), f"{label}: seq 集合不一致"
                )
                for ekey, exp in expected.items():
                    g = got[ekey]
                    diff = float(np.max(np.abs(g.probs - exp.probs)))
                    max_diff_seen = max(max_diff_seen, diff)
                    self.assertLessEqual(
                        diff, TOL, f"{label} key={ekey} 误差 {diff:.2e}"
                    )
                    self.assertEqual(
                        bool(g.flags & Flag.CONFIRMED),
                        bool(exp.flags & Flag.CONFIRMED),
                        f"{label} key={ekey} 确认标记不一致",
                    )
                    self.assertEqual(
                        bool(g.flags & Flag.MISSING_HISTORY),
                        bool(exp.flags & Flag.MISSING_HISTORY),
                        f"{label} key={ekey} 缺历史标记不一致",
                    )
        # 留痕: 实际最大误差应远低于阈值
        self.assertLess(max_diff_seen, TOL)


if __name__ == "__main__":
    unittest.main(verbosity=2)
