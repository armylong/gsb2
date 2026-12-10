"""Interactive inspector: read a capture, answer alignment questions.

Kept separate from the batch pipeline because an on-call engineer needs to
jump around in a capture and ask "what did this probe read at this wall
clock time" without re-running a full export.
"""

from __future__ import annotations

from .align import align_record, tick_delta, window_for
from .format import TYPE_NAMES, TIME_SYNC


class Timeline:
    """Random access over the events of an already parsed capture."""

    def __init__(self, events: list[dict], stream_end: int):
        self.events = events
        self.stream_end = stream_end
        self.records = [e for e in events if e.get("kind") == "record"]
        self.errors = [e for e in events if e.get("kind") == "error"]
        self.windows = [e for e in events if e.get("kind") == "calibration_window"]
        self.syncs = [e for e in self.records if e["type"] == "time_sync"]

    def records_for(self, device: int, rtype: str | None = None) -> list[dict]:
        return [
            r for r in self.records
            if r["device"] == device and (rtype is None or r["type"] == rtype)
        ]

    def windows_for(self, device: int | None = None) -> list[dict]:
        if device is None:
            return list(self.windows)
        return [w for w in self.windows if w["device"] in (0, device)]

    def window_containing(self, byte_offset: int, device: int | None = None) -> dict | None:
        """Most specific calibration window covering ``byte_offset``.

        Windows overlap when a per-device sync supersedes only its own scope:
        the global window keeps running while a device window starts inside
        it.  The rule is therefore "latest start wins", mirroring the parser's
        newest-applicable-sync rule.
        """
        best = None
        for w in self.windows_for(device):
            if w["byte_offset"] <= byte_offset < w["byte_end"]:
                if best is None or w["byte_offset"] > best["byte_offset"]:
                    best = w
        return best

    def align_at_ticks(self, ticks: int, device: int,
                       byte_offset: int | None = None) -> dict | None:
        """Align a raw tick reading using the calibration active at ``byte_offset``."""
        if byte_offset is not None:
            w = self.window_containing(byte_offset, device)
            if w is None:
                return None
            sync = {
                "ticks": w["ticks"],
                "wall_ms": w["wall_ms"],
                "tick_us": w["tick_us"],
                "offset": w["byte_offset"],
                "scope": w["scope"],
                "device": w["device"],
            }
            return align_record(ticks, sync)
        # fall back: use the last sync for the device
        applicable = [s for s in self.syncs if s["device"] in (0, device)]
        if not applicable:
            return None
        return align_record(ticks, applicable[-1])

    def nearest_record(self, device: int, wall_ms: int) -> dict | None:
        """Record of ``device`` whose aligned time is closest to ``wall_ms``."""
        best = None
        best_delta = None
        for r in self.records_for(device):
            if r.get("aligned_us") is None:
                continue
            d = abs(r["aligned_us"] - wall_ms * 1000)
            if best_delta is None or d < best_delta:
                best, best_delta = r, d
        return best

    def first_error(self) -> dict | None:
        return self.errors[0] if self.errors else None

    def usable_before_error(self) -> list[dict]:
        """Records published before the first corruption span."""
        err = self.first_error()
        if err is None:
            return list(self.records)
        return [r for r in self.records if r["byte_end"] <= err["byte_offset"]]

    def to_dict(self) -> dict:
        return {
            "stream_end": self.stream_end,
            "record_count": len(self.records),
            "error_count": len(self.errors),
            "errors": self.errors,
            "windows": self.windows,
        }


def load_timeline(path: str) -> Timeline:
    from .stream import StreamParser

    parser = StreamParser()
    events: list[dict] = []
    with open(path, "rb") as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            events.extend(parser.feed(chunk))
    events.extend(parser.finish())
    return Timeline(events, len_events_end(events))


def len_events_end(events: list[dict]) -> int:
    end = 0
    for ev in events:
        if "byte_end" in ev:
            end = max(end, ev["byte_end"])
    return end
