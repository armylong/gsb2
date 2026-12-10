"""Timeline alignment helpers.

These utilities turn tick readings into wall clock times using a calibration
(the most recent ``time_sync`` that applies to a device) and answer the
questions the interactive inspector needs: which time window a calibration
affects, and where a tick reading falls relative to that window.
"""

from __future__ import annotations

from .format import TIME_SYNC, TYPE_NAMES


TICK_MOD = 1 << 32
TICK_HALF = 1 << 31


def tick_delta(ticks: int, ref: int) -> int:
    """Shortest signed offset of ``ticks`` from ``ref`` on the 32 bit ring."""
    d = (ticks - ref) & 0xFFFFFFFF
    return d - TICK_MOD if d >= TICK_HALF else d


def align_record(ticks: int, sync: dict) -> dict:
    """Return aligned time for a tick reading under one calibration."""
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


def window_for(sync: dict, next_sync: dict | None, stream_end: int) -> dict:
    """Byte/time window during which a calibration governs records."""
    return {
        "scope": sync["scope"],
        "device": sync["device"],
        "byte_offset": sync["offset"],
        "byte_end": next_sync["offset"] if next_sync else stream_end,
        "ticks": sync["ticks"],
        "wall_ms": sync["wall_ms"],
        "tick_us": sync["tick_us"],
        "superseded_by": next_sync["offset"] if next_sync else None,
    }


def syncs_affecting(events: list[dict], stream_end: int,
                    device: int | None = None, rtype: str | None = None) -> list[dict]:
    """Collect syncs and their effective windows, optionally filtered.

    ``device`` limits per-device syncs to that probe (global syncs always
    apply); ``rtype`` selects the record type whose alignment is asked about
    so probe open/close (none) can be excluded.
    """
    syncs = [e for e in events if e.get("kind") == "record" and e.get("type") == "time_sync"]
    out = []
    for i, s in enumerate(syncs):
        nxt = syncs[i + 1] if i + 1 < len(syncs) else None
        w = window_for(s, nxt, stream_end)
        if device is not None and s["device"] not in (0, device):
            continue
        out.append(w)
    return out
