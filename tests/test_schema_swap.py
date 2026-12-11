"""换特征列：阶段内拒绝换列；跨阶段按投影接续，冻结组仍逐字节不变。"""

import sys
from pathlib import Path as _P
sys.path.insert(0, str(_P(__file__).resolve().parents[1]))

import unittest

import numpy as np

from retest_flow.journal import JournalError
from retest_flow.model import group_checksum
from retest_flow.stages import project_features
from retest_flow.trainer import Trainer
from tests.support import (RunDir, make_policy, make_spec, synth_tickets,
                           write_chunk)


class TestSchemaSwap(unittest.TestCase):
    def test_in_stage_schema_change_rejected(self):
        rd = RunDir()
        old = synth_tickets(8, k=8)
        new = synth_tickets(8, k=9)
        p_old = f"{rd.tmp}/old.rtfl"
        p_new = f"{rd.tmp}/new.rtfl"
        write_chunk(p_old, old, k=8)
        write_chunk(p_new, new, k=9)
        with rd.new_journal() as db, rd.open_events() as ev:
            sid, _ = db.begin_stage(make_policy(sv=1))
            db.ingest_chunk(p_old, sid)
            # 维度不一致直接被契约拦下
            from retest_flow.schema import ChunkError
            with self.assertRaises(ChunkError):
                db.ingest_chunk(p_new, sid)

    def test_cross_stage_projection_preserves_frozen_group(self):
        # sv1: 8 列；sv2: 9 列（旧列 0..7 映射到新列 1..8，新列 0 补零）
        rd = RunDir()
        t1 = synth_tickets(32, k=8, seed=101)
        p1 = f"{rd.tmp}/s1.rtfl"
        write_chunk(p1, t1, k=8)
        t2 = synth_tickets(32, k=9, seed=102)
        p2 = f"{rd.tmp}/s2.rtfl"
        write_chunk(p2, t2, k=9, sv=2)

        with rd.new_journal() as db, rd.open_events() as ev:
            pol1 = make_policy(name="s1", sv=1, trainable=("input", "hidden"),
                               batch_size=16)
            sid1, _ = db.begin_stage(pol1)
            db.ingest_chunk(p1, sid1)
            db.confirm(sid1)
            db.seal_stage(sid1, rd.initial_params())
            Trainer(db, rd.ckpt, ev).train_stage(sid1)
            db.close_stage(sid1)
            mid = {k: v.copy() for k, v in rd.load_params().items()}

            # 无投影直接开 sv2 阶段必须报错
            bad = make_policy(name="s2-bad", sv=2)
            with self.assertRaises(JournalError):
                db.begin_stage(bad)

            projection = (-1, 0, 1, 2, 3, 4, 5, 6, 7)
            pol2 = make_policy(name="s2", sv=2, trainable=("hidden",),
                               batch_size=8, projection=projection,
                               n_features=9)
            sid2, _ = db.begin_stage(pol2)
            db.ingest_chunk(p2, sid2)
            db.confirm(sid2)
            db.seal_stage(sid2, mid)
            Trainer(db, rd.ckpt, ev).train_stage(sid2)
            db.close_stage(sid2)
            final = rd.load_params()

        # 投影语义检查
        X = np.arange(16, dtype=np.float64).reshape(2, 8)
        Xp = project_features(X, projection)
        self.assertEqual(Xp.shape, (2, 9))
        self.assertTrue(np.all(Xp[:, 0] == 0.0))
        self.assertTrue(np.array_equal(Xp[:, 1:], X))
        # 阶段2 冻结 input 组：旧 8 行逐字节保留，新增行保持零
        self.assertEqual(final["W1"].shape, (9, mid["W1"].shape[1]))
        self.assertTrue(np.array_equal(final["W1"][:8], mid["W1"]))
        self.assertTrue(np.all(final["W1"][8] == 0.0))
        self.assertTrue(np.array_equal(final["b1"], mid["b1"]))
        self.assertFalse(np.array_equal(final["W2"], mid["W2"]))


if __name__ == "__main__":
    unittest.main()
