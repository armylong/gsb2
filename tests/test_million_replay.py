"""需求5：百万条短工单本机回放，父进程 RSS < 220MB，且审计可核对阶段边界。"""

import json
import resource
import sys
from pathlib import Path as _P
sys.path.insert(0, str(_P(__file__).resolve().parents[1]))

import unittest
from pathlib import Path

from retest_flow.checkpoint import load_checkpoint
from retest_flow.diagnostics import EventLog, reconcile, read_events
from retest_flow.journal import Journal
from retest_flow.model import ModelSpec
from retest_flow.schema import BinaryChunkReader, BinaryChunkWriter, ChunkHeader
from retest_flow.stages import StagePolicy
from retest_flow.trainer import Trainer, predict_stream
from tests.support import RunDir

N = 1_000_000
K = 12
C = 6
BATCH = 256
LIMIT_BYTES = 220 * 1024 * 1024


def _rss_mb() -> float:
    # ru_maxrss：macOS/BSD 单位字节，Linux 单位 KB。用平台判定，
    # 不能靠数值大小——百万回放峰值约 1.5 亿字节，低于 10^9 会被误判。
    rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    if sys.platform == "darwin":
        return rss / (1024 * 1024)
    return rss / 1024


class TestMillionReplay(unittest.TestCase):
    def test_streaming_pipeline_under_memory_limit(self):
        rd = RunDir()
        chunk = f"{rd.tmp}/million.rtfl"
        spec = ModelSpec(schema_version=1, n_features=K, n_hidden=24,
                         n_classes=C, init_seed=42)
        hdr = ChunkHeader(schema_version=1, n_features=K, n_classes=C,
                          name="million")
        # 1) 流式造数：写入器不缓存历史
        import numpy as np
        rng = np.random.default_rng(1)
        with BinaryChunkWriter(chunk, hdr) as w:
            left = N
            while left:
                m = min(50_000, left)
                X = rng.normal(size=(m, K)).astype(np.float32)
                y = rng.integers(0, C, size=m)
                for i in range(m):
                    w.write(f"T{w.n_written:09d}", X[i], int(y[i]))
                left -= m
        self.assertEqual(w.n_written, N)
        size_mb = Path(chunk).stat().st_size / (1024 * 1024)

        # 2) 流式 ingest（20k 行/事务）→ 确认 → 封存
        with Journal(rd.db_path, model_spec=spec) as db, EventLog(rd.events) as ev:
            ev.emit("init_run", model_spec=spec.as_dict())
            sid, carried = db.begin_stage(StagePolicy(
                name="million", schema_version=1,
                trainable_groups=("input", "hidden"), lr=0.05, batch_size=BATCH))
            ev.emit("begin_stage", stage_id=sid, carried_unconfirmed=carried)
            stats = db.ingest_chunk(chunk, sid)
            ev.emit("ingest", stage_id=sid, chunk=str(Path(chunk)), **stats)
            self.assertEqual(stats["upserts"], N)
            n_conf = db.confirm(sid)
            ev.emit("confirm", stage_id=sid, newly_confirmed=n_conf)
            self.assertEqual(n_conf, N)
            from retest_flow.model import init_params
            p0 = init_params(K, 24, C, 42)
            seal_info = db.seal_stage(sid, p0)
            ev.emit("seal", **seal_info)
            self.assertEqual(seal_info["n_confirmed"], N)

            # 3) 流式训练：单进程、游标小批量，峰值只与批大小有关
            result = Trainer(db, rd.ckpt, ev, n_workers=1,
                             ckpt_every=256).train_stage(sid)
            self.assertEqual(result.n_tickets, N)
            # 向上取整：整除后的余数构成最后一个尾批
            expected_steps = (N + BATCH - 1) // BATCH
            self.assertEqual(result.n_steps, expected_steps)
            db.close_stage(sid)
            ev.emit("close_stage", stage_id=sid)
            report = reconcile(db, rd.events, load_checkpoint(rd.ckpt)["params"])

        self.assertTrue(report.ok, report.problems)
        peak_mb = _rss_mb()
        self.assertLess(
            peak_mb, 220.0,
            f"峰值 RSS {peak_mb:.1f}MB 超过 220MB（分块 {size_mb:.1f}MB）",
        )

        # 4) 审计：更新日志覆盖全部序号、事件与台账对齐、阶段边界齐全
        with Journal(rd.db_path) as db:
            updates = db.list_updates()
            self.assertEqual(len(updates), (N + BATCH - 1) // BATCH)
            self.assertEqual([u["update_seq"] for u in updates],
                             list(range(1, len(updates) + 1)))
            first, last = updates[0], updates[-1]
            self.assertEqual((first["first_ticket_seq"], last["last_ticket_seq"]),
                             (1, N))
            # 事件里的 update 与 update_log 一一对应
            events = read_events(rd.events)
            kinds = [e["kind"] for e in events]
            for boundary in ("init_run", "begin_stage", "ingest", "confirm",
                             "seal", "train_start", "train_end", "close_stage"):
                self.assertIn(boundary, kinds)
            ev_updates = [e for e in events if e["kind"] == "update"]
            self.assertEqual(len(ev_updates), len(updates))
            self.assertEqual([e["update_seq"] for e in ev_updates],
                             [u["update_seq"] for u in updates])
            # 损失确实在下降（模型学到了东西）
            self.assertLess(last["mean_loss"], first["mean_loss"])

        # 5) 流式预测同样不加载全量
        pred_out = f"{rd.tmp}/pred.jsonl"
        n_pred = predict_stream(rd.ckpt, [chunk], pred_out, predict_batch=8192)
        self.assertEqual(n_pred, N)
        with open(pred_out, encoding="utf-8") as fh:
            head = json.loads(fh.readline())
        self.assertEqual(set(head), {"ticket_id", "pred_step"})
        self.assertLess(_rss_mb(), 220.0)


if __name__ == "__main__":
    unittest.main()
