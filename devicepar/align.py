"""Timeline alignment helpers.

Turn tick readings into wall clock times using a calibration (the most
recent ``time_sync`` that applies to a device).
"""

from __future__ import annotations


TICK_MOD = 1 << 32
TICK_HALF = 1 << 31


def tick_delta(ticks: int, ref: int) -> int:
    """Shortest signed offset of ``ticks`` from ``ref`` on the 32 bit ring."""
    d = (ticks - ref) & 0xFFFFFFFF
    return d - TICK_MOD if d >= TICK_HALF else d


def align_record(ticks: int, sync: dict) -> dict:
    """Return the aligned time for a tick reading under one calibration."""
    delta = tick_delta(ticks, sync["ticks"])
    us = sync["wall_ms"] * 1000 + delta * sync["tick_us"]
    return {
        "aligned_us": us,
        "aligned_ms": us // 1000,
        "tick_delta": delta,
        "sync_offset": sync["offset"],
        "scope": sync["scope"],
        "device": sync["device"],
    }
