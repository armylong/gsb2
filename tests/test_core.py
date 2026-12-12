"""数据规范层、数值核与分区的单元测试。"""

import json
import random
import shutil
import tempfile
import unittest
from pathlib import Path

import numpy as np

import _bootstrap  # noqa: F401  (sys.path 准备)
from sev_rank.canonical import DataError, load_dataset, pack_all
from sev_rank.model import (
    contributions_core,
    stable_sigmoid,
    stable_softplus_neg,
)
from sev_rank.parallel import contiguous_ranges
from sev_rank.synthesize import build_small_dataset


class CanonicalDataTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="sev_test_core_"))
        self.data = self.tmp / "data"
        # 使用生成器默认种子，配对数与 README/验收中的固定拓扑一致
        build_small_dataset(self.data)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_loads_tricky_topology(self):
        ds = load_dataset(self.data)
        self.assertEqual(len(ds.photos), 96)
        self.assertEqual(ds.photos.dim, 8)
        self.assertEqual(len(ds.rounds), 6)
        pair_counts = [sum(len(g.comparisons) for g in r.groups) for r in ds.rounds]
        self.assertEqual(pair_counts, [52, 0, 3, 136, 58, 28])
        self.assertEqual(ds.photos.ids, sorted(ds.photos.ids))
        for rd in ds.rounds:
            gids = [g.group_id for g in rd.groups]
            self.assertEqual(gids, sorted(gids))
            for g in rd.groups:
                cids = [c.cmp_id for c in g.comparisons]
                self.assertEqual(cids, sorted(cids))
        # g_nolabel 有权重但全程缺标；g_zero_w 权重为 0，关系仍在
        self.assertIn("g_nolabel", ds.group_weights)
        used = {g.group_id for rd in ds.rounds for g in rd.groups}
        self.assertNotIn("g_nolabel", used)
        self.assertEqual(ds.group_weights["g_zero_w"], 0.0)
        self.assertIn("g_zero_w", used)

    def test_shuffled_rows_have_same_canonical_hash(self):
        ds1 = load_dataset(self.data)
        shuffled = self.tmp / "data_shuf"
        shutil.copytree(self.data, shuffled)
        rng = random.Random(7)
        for path in (shuffled / "rounds").glob("*.jsonl"):
            rows = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()
                    if line.strip()]
            buckets: dict[str, list] = {}
            for row in rows:
                buckets.setdefault(row["group_id"], []).append(row)
            blocks = list(buckets.values())
            for block in blocks:
                rng.shuffle(block)
            rng.shuffle(blocks)
            out = [row for block in blocks for row in block]
            path.write_text(
                "\n".join(json.dumps(r, ensure_ascii=False) for r in out)
                + ("\n" if out else ""), encoding="utf-8")
        ds2 = load_dataset(shuffled)
        self.assertEqual(ds1.dataset_hash, ds2.dataset_hash)
        p1, p2 = pack_all(ds1), pack_all(ds2)
        self.assertEqual([p.group_ids for p in p1], [p.group_ids for p in p2])
        for a, b in zip(p1, p2):
            np.testing.assert_array_equal(a.hi, b.hi)
            np.testing.assert_array_equal(a.lo, b.lo)
            np.testing.assert_array_equal(a.counts, b.counts)

    def test_feature_row_order_independent(self):
        ds = load_dataset(self.data)
        ids, X = ds.photos.ids, ds.photos.X
        perm = np.random.default_rng(0).permutation(len(ids))
        out = self.tmp / "data_reorder_feat"
        out.mkdir()
        np.savez(out / "features.npz",
                 photo_id=np.asarray([ids[i] for i in perm]), X=X[perm])
        shutil.copy(self.data / "groups.jsonl", out / "groups.jsonl")
        shutil.copytree(self.data / "rounds", out / "rounds")
        ds2 = load_dataset(out)
        self.assertEqual(ds2.photos.ids, ids)
        np.testing.assert_allclose(ds2.photos.X, X)
        np.testing.assert_array_equal(pack_all(ds2)[0].hi, pack_all(ds)[0].hi)

    def test_validation_errors(self):
        bad = self.tmp / "bad"
        bad.mkdir()
        np.savez(bad / "features.npz", photo_id=np.array(["a", "b"]),
                 X=np.zeros((2, 3)))
        (bad / "groups.jsonl").write_text(
            json.dumps({"group_id": "g1", "weight": 1.0}) + "\n", encoding="utf-8")
        rdir = bad / "rounds"
        rdir.mkdir()

        def write_round(payload):
            (rdir / "r0.jsonl").write_text(payload, encoding="utf-8")

        write_round(json.dumps({"cmp_id": "c1", "group_id": "g1",
                                "higher": "a", "lower": "zzz"}) + "\n")
        with self.assertRaises(DataError):
            load_dataset(bad)

        write_round(
            json.dumps({"cmp_id": "c1", "group_id": "g1", "higher": "a", "lower": "b"}) + "\n"
            + json.dumps({"cmp_id": "c1", "group_id": "g1", "higher": "b", "lower": "a"}) + "\n")
        with self.assertRaises(DataError):
            load_dataset(bad)

        write_round(json.dumps({"cmp_id": "c1", "group_id": "ghost",
                                "higher": "a", "lower": "b"}) + "\n")
        with self.assertRaises(DataError):
            load_dataset(bad)
        ds = load_dataset(bad, allow_unknown_group=True)
        self.assertEqual(ds.group_weights["ghost"], 1.0)


class PartitionTests(unittest.TestCase):
    def test_ranges_cover_all_groups(self):
        rng = np.random.default_rng(0)
        for g in range(1, 25):
            counts = rng.integers(1, 200, size=g)
            for workers in (1, 2, 3, 4, 8):
                ranges = contiguous_ranges(counts, workers)
                self.assertEqual(ranges[0][0], 0)
                self.assertEqual(ranges[-1][1], g)
                for (a1, b1), (a2, b2) in zip(ranges, ranges[1:]):
                    self.assertEqual(b1, a2)
                    self.assertLess(a1, b1)
                covered = sum(int(counts[a:b].sum()) for a, b in ranges)
                self.assertEqual(covered, int(counts.sum()))
                self.assertEqual(len(ranges), min(workers, g))
        self.assertEqual(contiguous_ranges(np.zeros(0, dtype=np.int64), 4), [])


class ModelMathTests(unittest.TestCase):
    def test_packed_gradient_matches_finite_difference(self):
        rng = np.random.default_rng(4)
        d, counts = 5, np.array([4, 7, 2])
        m_total = int(counts.sum())
        X = rng.normal(size=(30, d))
        hi = rng.integers(0, 30, size=m_total)
        lo = rng.integers(0, 30, size=m_total)
        weights = np.array([1.0, 0.5, 2.0])
        offsets = np.concatenate([[0], np.cumsum(counts)])
        w = rng.normal(size=d)

        losses, grads = contributions_core(
            hi, lo, weights, counts, offsets, X, w)
        self.assertEqual(losses.shape, (3,))
        self.assertEqual(grads.shape, (3, d))

        def total(ww):
            l, _ = contributions_core(hi, lo, weights, counts, offsets, X, ww)
            return float(l.sum())

        num_grad = np.zeros(d)
        eps = 1e-6
        for j in range(d):
            wp, wm = w.copy(), w.copy()
            wp[j] += eps
            wm[j] -= eps
            num_grad[j] = (total(wp) - total(wm)) / (2 * eps)
        self.assertLess(float(np.max(np.abs(grads.sum(axis=0) - num_grad))), 1e-7)

    def test_activations_stable(self):
        x = np.array([-1000.0, 0.0, 1000.0])
        self.assertTrue(np.all(np.isfinite(stable_softplus_neg(x))))
        self.assertTrue(np.all(np.isfinite(stable_sigmoid(x))))
        self.assertAlmostEqual(float(stable_sigmoid(np.array([0.0]))[0]), 0.5, places=12)
        self.assertAlmostEqual(float(stable_softplus_neg(np.array([0.0]))[0]),
                               float(np.log(2.0)), places=12)


if __name__ == "__main__":
    unittest.main(verbosity=2)
