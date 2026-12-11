"""需求1：任意分块 + 确认后确定归属；重复工单只消费一次。"""

import sys
from pathlib import Path as _P
sys.path.insert(0, str(_P(__file__).resolve().parents[1]))

import unittest

from retest_flow.schema import JsonlChunkReader, BinaryChunkReader
from tests.support import (RunDir, full_pipeline, make_policy, read_jsonl,
                           split_tickets, synth_tickets, write_chunk)


class TestChunkingAndAttribution(unittest.TestCase):
    def test_attribution_independent_of_chunking(self):
        tickets = synth_tickets(60)
        plans = [
            [60],
            [20, 20, 20],
            [7, 13, 9, 31],
            [1, 1, 1],
        ]
        results = []
        for plan in plans:
            rd = RunDir()
            chunks = []
            for i, group in enumerate(split_tickets(tickets, plan)):
                p = f"{rd.tmp}/c{i}.rtfl"
                write_chunk(p, group)
                chunks.append(p)
            res = full_pipeline(rd, chunks, make_policy(batch_size=16))
            results.append((rd, res))
        base_rd, base_res = results[0]
        base_params = base_rd.load_params()
        for rd, res in results[1:]:
            self.assertEqual(res.n_steps, base_res.n_steps)
            self.assertEqual(res.losses, base_res.losses)  # 同构路径下损失应严格相等
            for k in base_params:
                self.assertTrue((base_params[k] == rd.load_params()[k]).all())
            # 归属序号必须一致：按工单 ID 字节序
            with rd.new_journal() as db:
                seqs = db.db.execute(
                    "SELECT ticket_id, confirmed_seq FROM tickets "
                    "WHERE confirmed_seq IS NOT NULL ORDER BY confirmed_seq"
                ).fetchall()
            with base_rd.new_journal() as dbb:
                base_seqs = dbb.db.execute(
                    "SELECT ticket_id, confirmed_seq FROM tickets "
                    "WHERE confirmed_seq IS NOT NULL ORDER BY confirmed_seq"
                ).fetchall()
            self.assertEqual(seqs, base_seqs)

    def test_ticket_reingest_resets_confirmation(self):
        rd = RunDir()
        tickets = synth_tickets(20)
        p1 = f"{rd.tmp}/a.rtfl"
        write_chunk(p1, tickets[:10])
        with rd.new_journal() as db:
            sid, _ = db.begin_stage(make_policy())
            db.ingest_chunk(p1, sid)
            self.assertEqual(db.confirm(sid), 10)
        # 同工单再次导入（换了特征）：确认状态重置，不会保留旧归属
        p2 = f"{rd.tmp}/b.rtfl"
        moved = [(tid, x * 2.0, lab) for tid, x, lab in tickets[:10]]
        write_chunk(p2, moved)
        with rd.new_journal() as db:
            sid = db.current_stage_id()
            db.ingest_chunk(p2, sid)
            self.assertEqual(db.counts()["confirmed"], 0)
            self.assertEqual(db.confirm(sid), 10)

    def test_unlabeled_tickets_cannot_confirm(self):
        rd = RunDir()
        tickets = synth_tickets(12, unlabeled_idx=(2, 5, 9))
        p = f"{rd.tmp}/a.rtfl"
        write_chunk(p, tickets)
        with rd.new_journal() as db:
            sid, _ = db.begin_stage(make_policy())
            db.ingest_chunk(p, sid)
            self.assertEqual(db.confirm(sid), 9)
            # 迟到标签补录后可确认
            db.attach_labels({tickets[2][0]: 1, tickets[5][0]: 2,
                              tickets[9][0]: 3}, sid)
            self.assertEqual(db.confirm(sid), 3)

    def test_binary_and_jsonl_chunks_equivalent(self):
        import json
        tickets = synth_tickets(10)
        rd1, rd2 = RunDir(), RunDir()
        bp = f"{rd1.tmp}/a.rtfl"
        write_chunk(bp, tickets)
        jp = f"{rd2.tmp}/a.jsonl"
        with open(jp, "w", encoding="utf-8") as fh:
            for tid, x, lab in tickets:
                fh.write(json.dumps({
                    "ticket_id": tid, "n_classes": 4,
                    "features": x.astype(float).tolist(),
                    **({"label": lab} if lab is not None else {}),
                }) + "\n")
        r1 = full_pipeline(rd1, [bp])
        r2 = full_pipeline(rd2, [jp])
        self.assertEqual(r1.losses, r2.losses)
        with BinaryChunkReader(bp) as r:
            bin_recs = list(r)
        with JsonlChunkReader(jp) as r:
            json_recs = list(r)
        self.assertEqual([x.ticket_id for x in bin_recs],
                         [x.ticket_id for x in json_recs])

    def test_chunk_schema_mismatch_rejected(self):
        from retest_flow.schema import ChunkError
        rd = RunDir()
        bad = f"{rd.tmp}/bad.rtfl"
        write_chunk(bad, synth_tickets(4, k=5), k=5)
        with rd.new_journal() as db:
            sid, _ = db.begin_stage(make_policy())
            with self.assertRaises(ChunkError):
                db.ingest_chunk(bad, sid)


if __name__ == "__main__":
    unittest.main()
