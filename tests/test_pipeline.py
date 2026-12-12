"""训练流水线测试：跨进程数对齐、空轮语义、崩溃恢复、行序无关重放。

这些测试通过库 API 驱动 Trainer（进程池为真实子进程）；命令行子进程级的
完整验收在 scripts/acceptance.py。
"""

import json
import random
import shutil
import tempfile
import unittest
from pathlib import Path

import numpy as np

import _bootstrap  # noqa: F401  (sys.path 准备)
from sev_rank.canonical import PackedRound, PhotoTable
from sev_rank.engine import TrainOptions, Trainer, run_round_once
from sev_rank.errors import WorkerFailed
from sev_rank.model import LinearRankModel
from sev_rank.records import RunStore, load_scores, reconcile_run
from sev_rank.parallel import GroupPool
from sev_rank.synthesize import build_small_dataset

TOL = 1e-9
SEED = 20260711


def train(data: Path, run: Path, workers: int, *, resume: bool = False, **kw) -> dict:
    opts = TrainOptions(
        data_dir=str(data), run_dir=str(run), workers=workers,
        seed=SEED, lr=0.2, l2=0.0, resume=resume, quiet=True, **kw,
    )
    return Trainer(opts).run()


def max_record_diffs(ref_dir: Path, other_dir: Path):
    a = RunStore(ref_dir).read_records()
    b = RunStore(other_dir).read_records()
    max_loss = max_grad = max_upd = 0.0
    hash_mismatch = 0
    for ra, rb in zip(a, b):
        if ra["status"] == "updated" and rb["status"] == "updated":
            max_loss = max(max_loss, abs(ra["loss"] - rb["loss"]))
            max_grad = max(max_grad, abs(ra["grad_norm"] - rb["grad_norm"]))
            max_upd = max(max_upd, abs(ra["update_norm"] - rb["update_norm"]))
        hash_mismatch += int(ra["params_after_sha256"] != rb["params_after_sha256"])
    ids_a, sa = load_scores(ref_dir)
    ids_b, sb = load_scores(other_dir)
    pos = {pid: i for i, pid in enumerate(ids_b)}
    aligned = np.asarray([sb[pos[pid]] for pid in ids_a])
    max_score = float(np.max(np.abs(aligned - sa)))
    return {
        "loss": max_loss, "grad": max_grad, "update": max_upd,
        "score": max_score, "hash_mismatch": hash_mismatch,
        "n_records": len(a),
    }


def shuffle_round_files(data_dir: Path, seed: int = 99) -> None:
    rng = random.Random(seed)
    for path in sorted((data_dir / "rounds").glob("*.jsonl")):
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


class AlignmentTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="sev_test_pipe_"))
        self.data = self.tmp / "data"
        build_small_dataset(self.data, seed=SEED)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_workers_1_to_4_align_to_tolerance_and_exact_hashes(self):
        runs = {}
        for w in (1, 2, 3, 4):
            runs[w] = self.tmp / f"w{w}"
            train(self.data, runs[w], w)
        for w in (2, 3, 4):
            d = max_record_diffs(runs[1], runs[w])
            self.assertEqual(d["n_records"], 6, d)
            self.assertLessEqual(d["loss"], TOL, d)
            self.assertLessEqual(d["grad"], TOL, d)
            self.assertLessEqual(d["update"], TOL, d)
            self.assertLessEqual(d["score"], TOL, d)
            # 规范归约设计下实际达到逐位一致
            self.assertEqual(d["hash_mismatch"], 0, d)

    def test_group_pair_counts_preserved_in_records(self):
        run = self.tmp / "w1"
        train(self.data, run, 1)
        for rec in RunStore(run).read_records():
            detail_sum = sum(g["n_pairs"] for g in rec["group_details"])
            self.assertEqual(detail_sum, rec["n_valid_pairs"])

    def test_empty_round_is_noop_and_matches_variant_without_it(self):
        full = self.tmp / "full"
        train(self.data, full, 1)
        recs = RunStore(full).read_records()
        empty = recs[1]
        self.assertEqual(empty["status"], "empty")
        self.assertIsNone(empty["loss"])
        self.assertEqual(empty["update_norm"], 0.0)
        self.assertEqual(empty["params_before_sha256"], empty["params_after_sha256"])

        no_empty = self.tmp / "noempty"
        shutil.copytree(self.data, no_empty)
        (no_empty / "rounds" / "01_r1_empty.jsonl").unlink()
        ne_run = self.tmp / "ne"
        train(no_empty, ne_run, 1)
        ne_by_id = {r["round_id"]: r for r in RunStore(ne_run).read_records()}
        for rec in recs:
            if rec["status"] == "empty":
                continue
            other = ne_by_id[rec["round_id"]]
            self.assertEqual(rec["params_after_sha256"], other["params_after_sha256"])
            self.assertAlmostEqual(rec["loss"], other["loss"], places=12)

    def test_extreme_group_length_imbalance(self):
        """一组 2000 对、另一组 1 对；w=1 与 w=4 更新必须对齐。"""
        rng = np.random.default_rng(1)
        d, n = 4, 2100
        X = rng.normal(size=(n, d))
        ids = [f"p{i}" for i in range(n)]
        photos = PhotoTable(ids=ids, X=X, row_of={p: i for i, p in enumerate(ids)})
        pack = PackedRound(
            round_id="imbalance", index=0, group_ids=["long", "short"],
            weights=np.array([1.0, 1.0]), counts=np.array([2000, 1]),
            offsets=np.array([0, 2000, 2001]),
            hi=np.concatenate([np.arange(0, 2000), np.array([2005])]),
            lo=np.concatenate([np.arange(1, 2001), np.array([2006])]),
        )

        m1 = LinearRankModel.seeded(d, seed=SEED)
        out1 = run_round_once(pack, m1, X, 1, None, 0, None, 0.2, 0.0)

        m4 = LinearRankModel.seeded(d, seed=SEED)
        pool = GroupPool(4, X, packs=[pack])
        try:
            out4 = run_round_once(pack, m4, X, 4, pool, 0, None, 0.2, 0.0)
        finally:
            pool.shutdown()

        self.assertLess(abs(out1.loss - out4.loss), TOL)
        self.assertLess(abs(out1.update_norm - out4.update_norm), TOL)
        self.assertLess(float(np.max(np.abs(m1.w - m4.w))), TOL)
        self.assertEqual(m1.params_hash(), m4.params_hash())


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="sev_test_rec_"))
        self.data = self.tmp / "data"
        build_small_dataset(self.data, seed=SEED)
        self.ref = self.tmp / "ref"
        train(self.data, self.ref, 1)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_worker_crash_then_resume_with_other_workers(self):
        rec = self.tmp / "rec_worker"
        with self.assertRaises(WorkerFailed):
            train(self.data, rec, 4, fault_round=3, fault_group="g_long")
        status = json.loads((rec / "run.json").read_text(encoding="utf-8"))
        self.assertEqual(status["state"], "interrupted")
        self.assertEqual(status["committed_rounds"], 3)
        self.assertEqual(len(RunStore(rec).read_records()), 3)

        train(self.data, rec, 2, resume=True)
        recs = RunStore(rec).read_records()
        self.assertEqual(len(recs), 6)
        self.assertEqual([r["round_index"] for r in recs], list(range(6)))
        diffs = max_record_diffs(self.ref, rec)
        self.assertLessEqual(diffs["loss"], TOL, diffs)
        self.assertLessEqual(diffs["score"], TOL, diffs)
        self.assertEqual(diffs["hash_mismatch"], 0, diffs)

        report = reconcile_run(rec, recompute=True)
        self.assertTrue(report["ok"], report)

    def test_coordinator_crash_shuffled_replay_and_idempotent_resume(self):
        shuffled_data = self.tmp / "data_shuf"
        shutil.copytree(self.data, shuffled_data)
        rec = self.tmp / "rec_coord"

        opts = TrainOptions(
            data_dir=str(shuffled_data), run_dir=str(rec), workers=2,
            seed=SEED, lr=0.2, quiet=True, crash_after_committed=2,
        )
        with self.assertRaises(SystemExit) as cm:
            Trainer(opts).run()
        self.assertEqual(cm.exception.code, 137)
        self.assertEqual(len(RunStore(rec).read_records()), 2)

        # 重放前打乱组内 / 组块顺序（规范哈希不变）
        shuffle_round_files(shuffled_data)

        train(shuffled_data, rec, 4, resume=True)
        diffs = max_record_diffs(self.ref, rec)
        self.assertLessEqual(diffs["loss"], TOL, diffs)
        self.assertLessEqual(diffs["update"], TOL, diffs)
        self.assertLessEqual(diffs["score"], TOL, diffs)
        self.assertEqual(diffs["hash_mismatch"], 0, diffs)

        # 再次恢复已完成的运行：不新增记录、不重复更新
        before = len(RunStore(rec).read_records())
        train(shuffled_data, rec, 4, resume=True)
        after = len(RunStore(rec).read_records())
        self.assertEqual(before, after)

        report = reconcile_run(rec, recompute=True)
        self.assertTrue(report["ok"], report)


if __name__ == "__main__":
    unittest.main(verbosity=2)
