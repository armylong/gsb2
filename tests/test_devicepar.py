"""Tests for the streaming device conversation splitter.

Run with ``python -m unittest discover -s tests -v`` from the repo root.
"""

from __future__ import annotations

import os
import random
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from devicepar import format as F  # noqa: E402
from devicepar.stream import StreamParser, parse_bytes, parse_chunked  # noqa: E402


def build_rich_stream(seed: int = 7) -> bytes:
    """Multi-device stream with interleaved probes, syncs and long notes."""
    rnd = random.Random(seed)
    parts: list[bytes] = []
    # start with a global calibration, then a note spanning many records
    parts.append(F.time_sync(0, 5000, 1_700_000_000_000, 25))
    parts.append(F.probe_open(3, 5001, 12))
    parts.append(F.note(3, 5002, "batch start; " + "x" * 200))
    parts.append(F.probe_open(5, 5003, 7))
    for i in range(60):
        d = rnd.choice([3, 5, 8])
        parts.append(F.measurement(d, 5010 + i * 13, rnd.randint(-1000, 1000)))
        if i % 7 == 3:
            parts.append(F.note(d, 6000 + i, "note-%d-中文-%s" % (i, "y" * (i * 3))))
        if i % 11 == 5:
            parts.append(F.probe_close(d, 7000 + i, i))
        if i == 20:
            # per-device sync, with the boundary landing between frames
            parts.append(F.time_sync(5, 8000, 1_700_000_100_000, 30))
        if i == 30:
            # global sync superseding the per-device one
            parts.append(F.time_sync(0, 9000, 1_700_000_200_000, 40))
        if i == 40:
            parts.append(F.probe_open(9, 9100, 3))
            parts.append(F.time_sync(9, 9101, 1_700_000_300_000, 20))
    parts.append(F.note(5, 9500, "tail note"))
    return b"".join(parts)


class ChunkingInvariance(unittest.TestCase):
    def test_whole_matches_every_chunk_plan(self):
        data = build_rich_stream()
        whole = parse_bytes(data)
        plans = [
            [1],
            [2],
            [3, 5, 7, 11, 13],
            [F.FRAME_OVERHEAD - 1],
            [F.FRAME_OVERHEAD],
            [F.FRAME_OVERHEAD + 1],
            [len(data)],
        ]
        for plan in plans:
            got = parse_chunked(data, plan)
            self.assertEqual(got, whole, f"chunk plan {plan} diverged")
            self.assertTrue(whole, "stream should produce records")

    def test_chunked_notes_equal_whole(self):
        data = build_rich_stream(11)
        whole = parse_bytes(data)
        rnd = random.Random(3)
        for _ in range(20):
            plan = [rnd.randint(1, 9) for _ in range(40)]
            self.assertEqual(parse_chunked(data, plan), whole)

    def test_all_events_have_byte_ranges(self):
        for ev in parse_bytes(build_rich_stream()):
            self.assertIn("byte_offset", ev)
            self.assertIn("byte_end", ev)
            self.assertLessEqual(ev["byte_offset"], ev["byte_end"])

    def test_sync_boundary_inside_shared_frame(self):
        # A long note immediately followed by a sync, so the sync starts in
        # the same chunk as the note's tail at many split points.
        data = (
            F.time_sync(0, 100, 1_000_000, 10)
            + F.note(1, 101, "z" * 300)
            + F.time_sync(1, 500, 2_000_000, 10)
            + F.measurement(1, 510, 7)
        )
        whole = parse_bytes(data)
        for cut in range(1, len(data) + 1):
            got = parse_chunked(data, [cut])
            self.assertEqual(got, whole, f"cut at {cut}")


class CalibrationSemantics(unittest.TestCase):
    def test_per_device_sync_only_moves_that_device(self):
        data = (
            F.time_sync(0, 1000, 1_700_000_000_000, 10)
            + F.measurement(1, 1050, 1)
            + F.time_sync(2, 1000, 1_700_000_050_000, 10)
            + F.measurement(2, 1000, 2)
            + F.measurement(1, 1100, 3)
        )
        ev = [e for e in parse_bytes(data) if e["kind"] == "record"]
        m1a, m2, m1b = ev[1], ev[3], ev[4]
        self.assertEqual(m1a["aligned_us"], 1_700_000_000_000_000 + 50 * 10)
        self.assertEqual(m2["aligned_us"], 1_700_000_050_000_000)
        self.assertEqual(m1b["aligned_us"], 1_700_000_000_000_000 + 100 * 10)
        self.assertNotEqual(m2["sync_offset"], m1a["sync_offset"])

    def test_global_sync_supersedes_per_device_sync(self):
        data = (
            F.time_sync(0, 100, 1_000_000, 10)
            + F.time_sync(4, 100, 5_000_000, 10)
            + F.measurement(4, 200, 1)   # per-device sync still active
            + F.time_sync(0, 300, 2_000_000, 10)
            + F.measurement(4, 400, 1)   # now global sync is newer
        )
        ev = [e for e in parse_bytes(data)]
        rec = [e for e in ev if e["kind"] == "record"]
        m_before, m_after = rec[2], rec[4]
        self.assertEqual(m_before["aligned_us"], 5_000_000_000 + 100 * 10)
        self.assertEqual(m_after["aligned_us"], 2_000_000_000 + 100 * 10)
        self.assertEqual(m_after["sync_offset"], rec[3]["byte_offset"])

    def test_record_before_any_sync_is_explicitly_unaligned(self):
        data = F.measurement(1, 100, 5) + F.time_sync(0, 100, 1_700_000_000_000, 10)
        ev = parse_bytes(data)
        first = ev[0]
        self.assertIsNone(first["aligned_ms"])
        self.assertIsNone(first["sync_offset"])
        self.assertEqual(ev[1]["aligned_us"], 1_700_000_000_000_000)

    def test_windows_defined_in_byte_range(self):
        data = (
            F.time_sync(0, 100, 1_000_000, 10)
            + F.measurement(1, 120, 1)
            + F.time_sync(0, 300, 3_000_000, 10)
            + F.measurement(2, 320, 1)
        )
        ev = parse_bytes(data)
        windows = [e for e in ev if e["kind"] == "calibration_window"]
        self.assertEqual(len(windows), 2)
        first, second = windows
        self.assertEqual(first["byte_offset"], 0)
        self.assertEqual(second["byte_offset"], ev[2]["byte_offset"])
        self.assertEqual(first["byte_end"], ev[2]["byte_offset"])
        self.assertEqual(second["byte_end"], len(data))
        self.assertEqual(first["scope"], "global")
        # every record with ticks in [first.start, first.end) uses first sync
        for r in ev:
            if r["kind"] != "record":
                continue
            if r["aligned_us"] is None:
                continue
            self.assertIn(r["sync_offset"], (first["byte_offset"], second["byte_offset"]))
            if r["sync_offset"] == first["byte_offset"]:
                self.assertGreaterEqual(r["byte_offset"], first["byte_offset"])
                self.assertLess(r["byte_offset"], first["byte_end"])

    def test_tick_wrap_is_signed(self):
        data = (
            F.time_sync(0, 0xFFFFFF00, 1_000_000, 10)
            + F.measurement(1, 0x00000080, 1)
        )
        rec = [e for e in parse_bytes(data) if e["kind"] == "record"][1]
        self.assertEqual(rec["tick_delta"], 0x180)
        self.assertEqual(rec["aligned_us"], 1_000_000_000 + 0x180 * 10)


class CorruptionHandling(unittest.TestCase):
    def test_truncated_tail_reports_usable_records_and_error(self):
        good = F.time_sync(0, 100, 1_000_000, 10) + F.measurement(1, 150, 3)
        # truncated: header plus a partial payload, no complete tail
        tail = F.measurement(2, 200, 9)[:7]
        data = good + tail
        ev = parse_bytes(data)
        recs = [e for e in ev if e["kind"] == "record"]
        errs = [e for e in ev if e["kind"] == "error"]
        self.assertEqual(len(recs), 2)
        self.assertEqual(len(errs), 1)
        self.assertEqual(errs[0]["byte_offset"], len(good))
        self.assertEqual(errs[0]["byte_end"], len(data))
        self.assertEqual(errs[0]["reason"], "truncated frame")

    def test_partial_then_rest_does_not_duplicate(self):
        data = (
            F.time_sync(0, 100, 1_000_000, 10)
            + F.note(1, 150, "split-me-" + "q" * 100)
            + F.measurement(2, 160, 5)
        )
        cut = len(data) // 2
        p = StreamParser()
        first = p.feed(data[:cut])
        # every event already published must be a complete record, and none
        # of them may be re-published when the rest of the stream arrives.
        self.assertEqual(len([e for e in first if e["kind"] == "error"]), 0)
        rest = p.feed(data[cut:])
        rest += p.finish()
        whole = parse_bytes(data)
        self.assertEqual(first + rest, whole)
        self.assertEqual(len([e for e in first + rest if e["kind"] == "error"]), 0)
        # no byte range appears twice across the two feeds
        offsets = [e["byte_offset"] for e in first + rest if e["kind"] == "record"]
        self.assertEqual(len(offsets), len(set(offsets)))

    def test_sync_survives_inside_corrupt_declared_span(self):
        # A corrupt/truncated record claims a long payload that covers a real
        # clock notice; the notice must be recovered rather than swallowed.
        good_prefix = F.measurement(1, 100, 1)
        corrupt = bytes((F.MAGIC0, F.MAGIC1, 1, F.NOTE)) + (40).to_bytes(2, "big")
        corrupt += b"\x00\x00\x03\xe8" + b"junk"
        sync = F.time_sync(0, 200, 1_700_000_000_000, 10)
        after = F.measurement(2, 205, 8)
        data = good_prefix + corrupt + sync + after
        ev = parse_bytes(data)
        recs = [e for e in ev if e["kind"] == "record"]
        errs = [e for e in ev if e["kind"] == "error"]
        self.assertEqual([r["type"] for r in recs],
                         ["measurement", "time_sync", "measurement"])
        self.assertEqual(recs[1]["byte_offset"], len(good_prefix) + len(corrupt))
        self.assertEqual(recs[2]["aligned_us"], 1_700_000_000_000_000 + 5 * 10)
        self.assertEqual(errs[0]["byte_offset"], len(good_prefix))
        self.assertEqual(errs[0]["byte_end"], len(good_prefix) + len(corrupt))

    def test_garbage_between_records_is_reported_once(self):
        data = (
            F.time_sync(0, 100, 1_000_000, 10)
            + b"garbage bytes without magic"
            + F.measurement(1, 110, 2)
        )
        ev = parse_bytes(data)
        errs = [e for e in ev if e["kind"] == "error"]
        recs = [e for e in ev if e["kind"] == "record"]
        self.assertEqual(len(errs), 1)
        self.assertEqual(errs[0]["byte_offset"], len(F.time_sync(0, 100, 1_000_000, 10)))
        self.assertEqual(len(recs), 2)

    def test_corrupt_frame_skipped_without_duplicates(self):
        sync = F.time_sync(0, 100, 1_000_000, 10)
        bad = bytearray(F.measurement(1, 150, 3))
        bad[-1] ^= 0xFF
        after = F.note(2, 160, "after")
        data = sync + bytes(bad) + after
        ev = parse_bytes(data)
        self.assertEqual([r["type"] for r in ev if r["kind"] == "record"],
                         ["time_sync", "note"])
        self.assertEqual(len([e for e in ev if e["kind"] == "error"]), 1)


class FormatValidation(unittest.TestCase):
    def test_note_without_ticks_is_rejected(self):
        bad = F.MAGIC + bytes((1, F.NOTE)) + (2).to_bytes(2, "big") + b"hi"
        bad += F.frame_crc(1, F.NOTE, b"hi").to_bytes(4, "big")
        ev = parse_bytes(bad)
        # message has no ticks prefix so it is a header error, not a record
        self.assertEqual(len([e for e in ev if e["kind"] == "record"]), 0)
        self.assertEqual(len([e for e in ev if e["kind"] == "error"]), 1)

    def test_measurement_without_device_zero_rejected(self):
        bad = F.measurement(0, 10, 1)
        ev = parse_bytes(bad)
        self.assertEqual(len([e for e in ev if e["kind"] == "record"]), 0)
        self.assertTrue([e for e in ev if e["kind"] == "error"])

    def test_note_bytes_may_hold_arbitrary_split_points(self):
        text = bytes(range(256))
        data = F.note(1, 10, text)
        ev = parse_bytes(data)
        rec = [e for e in ev if e["kind"] == "record"][0]
        self.assertEqual(rec["text_hex"], text.hex())


class StreamFileTests(unittest.TestCase):
    """End-to-end: committed samples through the CLI's incremental reader."""

    def test_cli_parse_matches_expected_output(self):
        import json
        import tempfile

        from devicepar.cli import main

        here = os.path.dirname(os.path.abspath(__file__))
        samples = os.path.join(os.path.dirname(here), "samples")
        cap = os.path.join(samples, "misaligned.cap")
        expected_path = os.path.join(samples, "misaligned.expected.jsonl")
        with tempfile.NamedTemporaryFile(suffix=".jsonl", delete=False) as tf:
            out_path = tf.name
        try:
            rc = main(["parse", cap, "-o", out_path, "--allow-errors"])
            self.assertEqual(rc, 0)
            with open(out_path, encoding="utf-8") as fh:
                got = [json.loads(line) for line in fh if line.strip()]
            with open(expected_path, encoding="utf-8") as fh:
                want = [json.loads(line) for line in fh if line.strip()]
            self.assertEqual(got, want)
        finally:
            os.unlink(out_path)

    def test_cli_reports_nonzero_on_corruption_by_default(self):
        from devicepar.cli import main

        here = os.path.dirname(os.path.abspath(__file__))
        cap = os.path.join(os.path.dirname(here), "samples", "misaligned.cap")
        self.assertEqual(main(["parse", cap, "-o", os.devnull]), 2)

    def test_batch_size_does_not_change_output(self):
        import json
        import tempfile

        from devicepar.cli import main

        here = os.path.dirname(os.path.abspath(__file__))
        cap = os.path.join(os.path.dirname(here), "samples", "interleaved.cap")
        outputs = []
        for batch in (1024, 4097, 65536):
            with tempfile.NamedTemporaryFile(suffix=".jsonl", delete=False) as tf:
                out_path = tf.name
            try:
                self.assertEqual(main(["parse", cap, "-o", out_path,
                                       "--batch", str(batch)]), 0)
                with open(out_path, encoding="utf-8") as fh:
                    outputs.append([json.loads(line) for line in fh if line.strip()])
            finally:
                os.unlink(out_path)
        self.assertEqual(outputs[0], outputs[1])
        self.assertEqual(outputs[0], outputs[2])


if __name__ == "__main__":
    unittest.main()
