"""需求2：参数组冻结/训练约定；无有效标签不得制造新增更新。"""

import sys
from pathlib import Path as _P
sys.path.insert(0, str(_P(__file__).resolve().parents[1]))

import unittest

import numpy as np

from retest_flow.checkpoint import load_checkpoint
from retest_flow.model import group_checksum
from retest_flow.stages import StagePhase
from tests.support import (RunDir, full_pipeline, make_policy, make_spec,
                           synth_tickets, write_chunk)


class TestFreezeAndNoUpdate(unittest.TestCase):
    def test_frozen_group_bit_identical_throughout(self):
        tickets = synth_tickets(48)
        rd = RunDir()
        chunks = []
        for i, group in enumerate([tickets[:24], tickets[24:]]):
            p = f"{rd.tmp}/c{i}.rtfl"
            write_chunk(p, group)
            chunks.append(p)
        # 只训练 hidden 组，input 组全程冻结
        policy = make_policy(trainable=("hidden",), batch_size=16)
        full_pipeline(rd, chunks, policy)
        with rd.new_journal() as db:
            stage = db.get_stage(1)
            self.assertEqual(stage["phase"], StagePhase.SEALED)
            frozen_digest = stage["frozen_checksums"]["input"]
        params = rd.load_params()
        self.assertEqual(group_checksum(params, "input"), frozen_digest)
        init = rd.initial_params()
        # 冻结参数与初始化逐字节相同；训练组发生了变化
        self.assertTrue(np.array_equal(params["W1"], init["W1"]))
        self.assertTrue(np.array_equal(params["b1"], init["b1"]))
        self.assertFalse(np.array_equal(params["W2"], init["W2"]))

    def test_no_label_batch_produces_no_update(self):
        # 全部缺标签：封存 0 条，训练必须零更新，检查点仍可用
        tickets = synth_tickets(16, unlabeled_idx=tuple(range(16)))
        rd = RunDir()
        p = f"{rd.tmp}/a.rtfl"
        write_chunk(p, tickets)
        result = full_pipeline(rd, [p], make_policy())
        self.assertTrue(result.no_update)
        self.assertEqual(result.n_steps, 0)
        with rd.new_journal() as db:
            self.assertEqual(db.list_updates(), [])
            self.assertEqual(db.last_consumed_seq(1), 0)
            self.assertEqual(db.counts()["consumed"], 0)
        # 参数与初始化完全一致（没有任何一步 SGD）
        params = rd.load_params()
        init = rd.initial_params()
        for k in params:
            self.assertTrue(np.array_equal(params[k], init[k]))

    def test_partial_labels_only_labeled_consumed(self):
        tickets = synth_tickets(20, unlabeled_idx=(0, 1, 2))
        rd = RunDir()
        p = f"{rd.tmp}/a.rtfl"
        write_chunk(p, tickets)
        result = full_pipeline(rd, [p], make_policy(batch_size=8))
        self.assertEqual(result.n_tickets, 17)
        with rd.new_journal() as db:
            self.assertEqual(db.stage_size(1), 17)
            self.assertEqual(db.counts()["unlabeled"], 3)

    def test_freeze_violation_detected_on_resume(self):
        # 人为篡改检查点中的冻结参数：接续时必须被封存快照拦下
        tickets = synth_tickets(32)
        rd = RunDir()
        p = f"{rd.tmp}/a.rtfl"
        write_chunk(p, tickets)
        policy = make_policy(trainable=("hidden",), batch_size=16)
        full_pipeline(rd, [p], policy)
        data = np.load(rd.ckpt)
        tampered = dict(data)
        tampered["W1"] = data["W1"] + 1.0
        np.savez(rd.ckpt, **tampered)
        # 删掉内容校验 sidecar，确保走到冻结组快照比对而不是文件校验
        sidecar = rd.ckpt + ".sha256"
        import os
        if os.path.exists(sidecar):
            os.remove(sidecar)
        with rd.new_journal() as db, rd.open_events() as ev:
            from retest_flow.trainer import Trainer
            with self.assertRaises(RuntimeError):
                Trainer(db, rd.ckpt, ev)._load_or_init(1)


if __name__ == "__main__":
    unittest.main()
