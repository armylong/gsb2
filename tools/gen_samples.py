"""Synthetic capture builder and sample generator.

Generates capture files used by the regression samples and the memory
benchmark.  The "misaligned" sample reproduces the historical failure: a
note whose declared payload was cut short by a cable glitch, while the clock
notice that followed landed inside the note's declared span.
"""

from __future__ import annotations

import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from devicepar import format as F  # noqa: E402


BASE_WALL = 1_700_000_000_000  # epoch ms for a plausible day


def sample_interleaved(seed: int = 7, records: int = 400) -> bytes:
    """Interleaved multi-probe stream with notes and mixed sync scopes."""
    rnd = random.Random(seed)
    parts: list[bytes] = []
    devices = [2, 4, 7, 9, 12]
    ticks = 1000
    parts.append(F.time_sync(0, ticks, BASE_WALL, 25))
    for d in devices:
        ticks += 5
        parts.append(F.probe_open(d, ticks, d * 3))
    for i in range(records):
        ticks += rnd.randint(1, 40)
        d = rnd.choice(devices)
        kind = rnd.random()
        if kind < 0.08:
            text = ("note-%05d " % i) + "".join(
                rnd.choice("abcdefghijklmnopqrstuvwxyz 中文")
                for _ in range(rnd.randint(4, 260))
            )
            parts.append(F.note(d, ticks, text))
        elif kind < 0.10:
            parts.append(F.probe_close(d, ticks, d * 3))
        elif kind < 0.12:
            parts.append(F.probe_open(d, ticks, d * 3))
        elif kind < 0.15:
            parts.append(F.time_sync(0, ticks, BASE_WALL + i * 3_600_000, 25))
        elif kind < 0.20:
            parts.append(F.time_sync(d, ticks, BASE_WALL + i * 3_600_000 + 137, 31))
        else:
            parts.append(F.measurement(d, ticks, rnd.randint(-5000, 5000)))
    ticks += 10
    parts.append(F.note(4, ticks, "batch complete"))
    return b"".join(parts)


def sample_misaligned() -> tuple[bytes, dict]:
    """A capture with a glitch that used to splice a sync into a half note.

    Returns the bytes and a manifest describing the intended corruption span
    and which sync/records must survive it.
    """
    parts: list[bytes] = []
    parts.append(F.time_sync(0, 1000, BASE_WALL, 20))
    parts.append(F.probe_open(3, 1010, 11))
    parts.append(F.measurement(3, 1040, 120))
    good_len = sum(len(p) for p in parts)

    # The glitch: a note header claiming a much longer payload than the bytes
    # actually delivered.  Its declared span covers the clock notice below.
    declared = 48
    corrupt = (
        bytes((F.MAGIC0, F.MAGIC1, 3, F.NOTE))
        + declared.to_bytes(2, "big")
        + b"\x00\x00\x04\x10"          # ticks 1040
        + b"half a sentence"
    )
    parts.append(corrupt)
    # The notice that must not be swallowed by the corrupt span.
    parts.append(F.time_sync(3, 1100, BASE_WALL + 60_000, 25))
    parts.append(F.measurement(7, 1110, 55))
    parts.append(F.note(3, 1120, "after the glitch the timeline is aligned again"))
    parts.append(F.measurement(7, 1200, 66))

    sync_off = good_len + len(corrupt)
    manifest = {
        "description": "note truncated by a cable glitch; following sync lies "
                       "inside the truncated note's declared span",
        "corrupt_offset": good_len,
        "corrupt_end": sync_off,
        "surviving_sync_offset": sync_off,
        "expected_records": [
            "time_sync", "probe_open", "measurement",
            "time_sync", "measurement", "note", "measurement",
        ],
    }
    return b"".join(parts), manifest


def stream_bytes(count: int, seed: int = 2024) -> bytes:
    """Generate a large capture for the memory benchmark.

    Produced in bounded slices by ``iter_large``; this helper is for moderate
    sizes only.
    """
    return b"".join(iter_large_bytes(count, seed))


def iter_large_bytes(record_count: int, seed: int = 2024):
    """Yield capture bytes in slices without holding the whole stream."""
    rnd = random.Random(seed)
    devices = [2, 4, 7, 9, 12, 17, 21, 33]
    ticks = 1000
    yield F.time_sync(0, ticks, BASE_WALL, 25)
    yield F.probe_open(devices[0], ticks, 3)
    buf: list[bytes] = []
    for i in range(record_count):
        ticks = (ticks + rnd.randint(1, 60)) & 0xFFFFFFFF
        d = rnd.choice(devices)
        kind = rnd.random()
        if kind < 0.002:
            buf.append(F.time_sync(0, ticks, BASE_WALL + i * 1000, 25))
        elif kind < 0.006:
            buf.append(F.time_sync(d, ticks, BASE_WALL + i * 1000 + 37, 30))
        elif kind < 0.010:
            buf.append(F.note(d, ticks, "checkpoint %d " % i + "n" * rnd.randint(0, 60)))
        elif kind < 0.012:
            buf.append(F.probe_close(d, ticks, d))
        elif kind < 0.014:
            buf.append(F.probe_open(d, ticks, d))
        else:
            buf.append(F.measurement(d, ticks, rnd.randint(-1000, 1000)))
        if len(buf) >= 256:
            yield b"".join(buf)
            buf.clear()
    if buf:
        yield b"".join(buf)
    yield F.note(devices[0], ticks, "end of day")
