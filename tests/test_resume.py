"""需求4：阶段交接/部分收集中止后接续；已确认工单只参加一次；冻结历史同阶段解释。"""

import json
import os
import sys
from pathlib import Path as _P
sys.path.insert(0, str(_P(__file__).resolve().parents[1]))

import unittest

import numpy as np

from retest_flow.checkpoint import load_checkpoint
from retest_flow.diagnostics import EventLog, reconcile
from retest_flow.model import group_checksum
from retest_flow.stages import StagePhase, StagePolicy
from retest_flow.trainer import Trainer
from tests.support import (RunDir, make_policy, make_spec, synth_tickets,
                           write_chunk)


class Crash(Exception):
    """模拟进程被杀。"""


def _ingest_seal(rd: RunDir, tickets, policy, path):
    with rd.new_journal() as db:
        sid, _ = db.begin_stage(policy)
        db.ingest_chunk(path, sid)
        db.confirm(sid)
        params0 = rd.initial_params()
        db.seal_stage(sid, params0)
    return sid


class TestResumeExactlyOnce(unittest.TestCase):
    def _fresh(self, n=64, batch_size=16):
        rd = RunDir()
        tickets = synth_tickets(n)
        path = f"{rd.tmp}/a.rtfl"
        write_chunk(path, tickets)
        policy = make_policy(batch_size=batch_size)
        sid = _ingest_seal(rd, tickets, policy, path)
        return rd, sid, n // batch_size

    def test_crash_after_checkpoint_resume_is_identical(self):
        # 崩在「检查点已写、台账未提交」：接续靠 pending_updates 补登
        rd, sid, n_steps = self._fresh()

        def hook(when, idx):
            if when == "after_checkpoint" and idx == 2:
                raise Crash()

        with rd.new_journal() as db, rd.open_events() as ev:
            with self.assertRaises(Crash):
                Trainer(db, rd.ckpt, ev, fault_hook=hook).train_stage(sid)
            # 崩溃现场：台账只提交了 1 步，检查点领先到第 2 步
            self.assertEqual(db.last_consumed_seq(sid), 16)
            self.assertEqual(len(db.list_updates()), 1)
        ck = load_checkpoint(rd.ckpt)
        self.assertEqual(ck["meta"]["last_consumed_seq"], 32)
        self.assertEqual(len(ck["meta"]["pending_updates"]), 1)

        # 接续：补登 1 条悬置更新，继续跑完，总步数与无故障一致
        with rd.new_journal() as db, rd.open_events() as ev:
            result = Trainer(db, rd.ckpt, ev).train_stage(sid)
            self.assertTrue(result.resumed)
            self.assertEqual(db.last_consumed_seq(sid), 64)
            seqs = [u["update_seq"] for u in db.list_updates()]
            self.assertEqual(seqs, list(range(1, n_steps + 1)))
            # exactly-once：每个 (阶段, confirmed_seq) 只被消费一次
            dup = db.db.execute(
                "SELECT COUNT(*) FROM (SELECT stage_id, confirmed_seq FROM tickets "
                "WHERE consumed_seq IS NOT NULL "
                "GROUP BY stage_id, confirmed_seq HAVING COUNT(*)>1)"
            ).fetchone()[0]
            self.assertEqual(dup, 0)

        # 与一次跑通的参照逐参数对齐；接续返回的损失是新跑的尾段，
        # 全量损失以台账 update_log 为准
        ref = RunDir()
        ref_path = f"{ref.tmp}/a.rtfl"
        write_chunk(ref_path, synth_tickets(64))
        ref_sid = _ingest_seal(ref, synth_tickets(64), make_policy(batch_size=16),
                               ref_path)
        with ref.new_journal() as db, ref.open_events() as ev:
            ref_result = Trainer(db, ref.ckpt, ev).train_stage(ref_sid)
        with rd.new_journal() as db:
            full_losses = [u["mean_loss"] for u in db.list_updates()]
        self.assertEqual(full_losses, ref_result.losses)
        self.assertEqual(result.losses,
                         ref_result.losses[len(ref_result.losses) - len(result.losses):])
        for k in ref.load_params():
            self.assertTrue(np.array_equal(ref.load_params()[k],
                                           rd.load_params()[k]))

    def test_repeated_interruptions_never_replays(self):
        rd, sid, n_steps = self._fresh()
    def test_repeated_interruptions_never_replays(self):
        rd, sid, n_steps = self._fresh()
        # 每次接续后，用「已完成批数」作为 hook 的偏移；hook 在全局第 1/2/3 批后崩。
        # 注意闭包变量必须用默认参数立即绑定，否则循环结束后全部指向最后一次的值。
        for crash_at in (1, 2, 3):
            with rd.new_journal() as db:
                done_batches = db.last_consumed_seq(sid) // 16

            def make_hook(target=crash_at, offset=done_batches):
                def hook(when, idx):
                    if when == "after_commit" and offset + idx == target:
                        raise Crash()
                return hook

            with rd.new_journal() as db, rd.open_events() as ev:
                with self.assertRaises(Crash):
                    Trainer(db, rd.ckpt, ev,
                            fault_hook=make_hook()).train_stage(sid)
        with rd.new_journal() as db, rd.open_events() as ev:
            result = Trainer(db, rd.ckpt, ev).train_stage(sid)
            # 接续返回的 n_steps 只是本进程新跑的步数；全局步数看 update_log
            self.assertEqual(len(db.list_updates()), n_steps)
            self.assertEqual(db.counts()["consumed"], 64)
            report = reconcile(db, rd.events, rd.load_params())
        self.assertTrue(report.ok, report.problems)

    def test_abort_between_stages_keeps_frozen_history(self):
        # 阶段1 冻结 hidden、训练 input；交接后阶段2 反过来。
        # 中途中止，接续后两阶段冻结校验和都必须可解释、可复核。
        rd = RunDir()
        t1 = synth_tickets(32, seed=31)
        t2 = synth_tickets(32, seed=32)
        p1, p2 = f"{rd.tmp}/s1.rtfl", f"{rd.tmp}/s2.rtfl"
        write_chunk(p1, t1)
        write_chunk(p2, t2)
        with rd.new_journal() as db, rd.open_events() as ev:
            pol1 = make_policy(name="s1", trainable=("input",), batch_size=16)
            sid1, _ = db.begin_stage(pol1)
            db.ingest_chunk(p1, sid1)
            db.confirm(sid1)
            db.seal_stage(sid1, rd.initial_params())
            r1 = Trainer(db, rd.ckpt, ev).train_stage(sid1)
            db.close_stage(sid1)
            params_after_s1 = {k: v.copy() for k, v in rd.load_params().items()}

        # 模拟进程退出后重新接续：开新阶段并中止在封存之后、训练之前
        with rd.new_journal() as db, rd.open_events() as ev:
            pol2 = make_policy(name="s2", trainable=("hidden",), batch_size=8)
            sid2, carried = db.begin_stage(pol2)
            self.assertEqual(carried, 0)
            db.ingest_chunk(p2, sid2)
            db.confirm(sid2)
            db.seal_stage(sid2, params_after_s1)
            stage2 = db.get_stage(sid2)
            # 阶段2 冻结的是 input 组，快照等于阶段1 结束时的 input 参数
            self.assertEqual(stage2["frozen_checksums"]["input"],
                             group_checksum(params_after_s1, "input"))

        with rd.new_journal() as db, rd.open_events() as ev:
            r2 = Trainer(db, rd.ckpt, ev).train_stage(sid2)
            db.close_stage(sid2)
            final = rd.load_params()
            # 阶段2 中 input 组严格不变，hidden 组发生更新
            self.assertTrue(np.array_equal(final["W1"], params_after_s1["W1"]))
            self.assertTrue(np.array_equal(final["b1"], params_after_s1["b1"]))
            self.assertFalse(np.array_equal(final["W2"], params_after_s1["W2"]))
            report = reconcile(db, rd.events, final)
        self.assertTrue(report.ok, report.problems)

    def test_partial_collection_carries_unconfirmed(self):
        # 只收齐部分样本就封存交接：未确认工单结转到下一阶段，且不会被训练
        rd = RunDir()
        t = synth_tickets(20, unlabeled_idx=(4, 5))
        p = f"{rd.tmp}/a.rtfl"
        write_chunk(p, t)
        with rd.new_journal() as db, rd.open_events() as ev:
            sid1, _ = db.begin_stage(make_policy(batch_size=16))
            db.ingest_chunk(p, sid1)
            db.confirm(sid1)  # 只确认 17 条
            db.seal_stage(sid1, rd.initial_params())
            Trainer(db, rd.ckpt, ev).train_stage(sid1)
            db.close_stage(sid1)
            sid2, carried = db.begin_stage(make_policy(name="s2", batch_size=16))
            self.assertEqual(carried, 2)
            row = db.db.execute(
                "SELECT stage_id, confirmed FROM tickets WHERE ticket_id=?",
                (t[4][0],),
            ).fetchone()
            self.assertEqual(row, (sid2, 0))


if __name__ == "__main__":
    unittest.main()
