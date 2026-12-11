"""需求3：同一检查点接续，进程数/分段方式变化时与单进程参照相差 <=1e-7。

注意：batch size 决定小批边界，属于训练调度的一部分。需求3的可比性是
「同一调度（同 batch size、同样本顺序）下，只变进程数/分块方式」；
换 batch size 是另一条合法调度，测试中为其单独建立单进程参照。
"""

import sys
from pathlib import Path as _P
sys.path.insert(0, str(_P(__file__).resolve().parents[1]))

import json
import unittest

import numpy as np

from retest_flow.model import predict
from retest_flow.trainer import predict_stream
from tests.support import (RunDir, full_pipeline, make_policy, max_abs_param_diff,
                           split_tickets, synth_tickets, write_chunk)

TOL = 1e-7


def build_chunks(rd, tickets, plan):
    chunks = []
    for i, group in enumerate(split_tickets(tickets, plan)):
        p = f"{rd.tmp}/c{i}.rtfl"
        write_chunk(p, group)
        chunks.append(p)
    return chunks


class TestDeterminism(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tickets = synth_tickets(96)

    def _reference(self, batch_size):
        """单进程参照：整文件一个分块。"""
        rd = RunDir()
        chunks = build_chunks(rd, self.tickets, [len(self.tickets)])
        res = full_pipeline(rd, chunks, make_policy(batch_size=batch_size),
                            n_workers=1)
        return rd, res

    def test_worker_and_partition_swap_matches_reference(self):
        ref_rd, ref_res = self._reference(batch_size=16)
        ref_params = ref_rd.load_params()
        configs = [
            ([32, 32, 32], 1),
            ([17, 33, 46], 2),
            ([10] * 9 + [6], 3),
            ([48, 48], 4),
            ([5, 5, 5, 81], 8),
            ([1] * 96, 4),
        ]
        for plan, workers in configs:
            with self.subTest(plan=plan, workers=workers):
                rd = RunDir()
                chunks = build_chunks(rd, self.tickets, plan)
                res = full_pipeline(rd, chunks, make_policy(batch_size=16),
                                    n_workers=workers)
                # 同调度：步数相同，逐次损失与参数都应在容差内
                self.assertEqual(len(res.losses), len(ref_res.losses))
                for a, b in zip(res.losses, ref_res.losses):
                    self.assertLess(abs(a - b), TOL)
                self.assertLess(max_abs_param_diff(rd.load_params(),
                                                   ref_params), TOL)

    def test_single_process_paths_bit_identical(self):
        # 同进程快路径下，分块方式不同也必须逐字节一致（无结合律差异）
        ref_rd, ref_res = self._reference(batch_size=16)
        rd = RunDir()
        chunks = build_chunks(rd, self.tickets, [7, 13, 9, 31, 36])
        res = full_pipeline(rd, chunks, make_policy(batch_size=16), n_workers=1)
        self.assertEqual(res.losses, ref_res.losses)
        for k in ref_rd.load_params():
            self.assertTrue(np.array_equal(ref_rd.load_params()[k],
                                           rd.load_params()[k]))

    def test_different_batch_size_is_separate_schedule(self):
        # batch size=7 与 16 是不同调度：各自单/多进程内部仍须一致
        for bs in (7, 32):
            ref_rd, ref_res = self._reference(batch_size=bs)
            rd = RunDir()
            chunks = build_chunks(rd, self.tickets, [23, 29, 44])
            res = full_pipeline(rd, chunks, make_policy(batch_size=bs),
                                n_workers=3)
            self.assertEqual(len(res.losses), len(ref_res.losses))
            for a, b in zip(res.losses, ref_res.losses):
                self.assertLess(abs(a - b), TOL)
            self.assertLess(max_abs_param_diff(rd.load_params(),
                                               ref_rd.load_params()), TOL)

    def test_next_round_predictions_identical(self):
        ref_rd, _ = self._reference(batch_size=16)
        new_tickets = synth_tickets(50, seed=99)
        pred_arrays = []
        for pb in (8, 17, 64):
            rd = RunDir()
            chunk = f"{rd.tmp}/new.rtfl"
            write_chunk(chunk, new_tickets)
            out = f"{rd.tmp}/pred.jsonl"
            predict_stream(ref_rd.ckpt, [chunk], out, predict_batch=pb)
            rows = [json.loads(l) for l in open(out, encoding="utf-8")]
            pred_arrays.append(np.array([r["pred_step"] for r in rows]))
        for arr in pred_arrays[1:]:
            self.assertTrue(np.array_equal(arr, pred_arrays[0]))
        X = np.stack([t[1] for t in new_tickets])
        self.assertTrue(np.array_equal(predict(ref_rd.load_params(), X),
                                       pred_arrays[0]))

    def test_multistage_worker_swap_matches_reference(self):
        from retest_flow.checkpoint import load_checkpoint
        from retest_flow.trainer import Trainer

        def two_stage(workers2):
            rd = RunDir()
            s1 = synth_tickets(40, seed=11)
            s2 = synth_tickets(40, seed=22)
            p1 = f"{rd.tmp}/s1.rtfl"
            p2 = f"{rd.tmp}/s2.rtfl"
            write_chunk(p1, s1)
            write_chunk(p2, s2)
            with rd.new_journal() as db, rd.open_events() as ev:
                sid1, _ = db.begin_stage(make_policy(name="a", batch_size=16))
                db.ingest_chunk(p1, sid1)
                db.confirm(sid1)
                db.seal_stage(sid1, rd.initial_params())
                Trainer(db, rd.ckpt, ev, n_workers=1).train_stage(sid1)
                db.close_stage(sid1)
                sid2, _ = db.begin_stage(make_policy(name="b", batch_size=12))
                db.ingest_chunk(p2, sid2)
                db.confirm(sid2)
                db.seal_stage(sid2, load_checkpoint(rd.ckpt)["params"])
                r2 = Trainer(db, rd.ckpt, ev,
                             n_workers=workers2).train_stage(sid2)
                db.close_stage(sid2)
            return rd, r2

        rd_a, r2a = two_stage(1)
        rd_b, r2b = two_stage(4)
        # 多进程分片求和与单进程只差浮点结合律（~1e-16），容差 1e-7
        self.assertEqual(len(r2a.losses), len(r2b.losses))
        for a, b in zip(r2a.losses, r2b.losses):
            self.assertLess(abs(a - b), TOL)
        self.assertLess(max_abs_param_diff(rd_a.load_params(),
                                           rd_b.load_params()), TOL)


if __name__ == "__main__":
    unittest.main()
