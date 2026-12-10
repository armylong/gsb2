"""Streaming, resynchronising decoder for device conversation records.

The decoder is a byte-exact incremental state machine.  Every decision is
based only on bytes already received, and a record is emitted only once its
complete frame including CRC is present.

Output equivalence
------------------
The event stream is a pure function of the byte stream and the final
``finish()`` call, never of how the stream is chunked.  Two rules guarantee
that:

* An incomplete frame is never guessed at or partially emitted; the parser
  waits for the length it declared.
* A CRC failure is resolved only after the entire *declared* span of that
  frame is buffered.  The resynchronisation scan is confined to that span,
  so the decision does not depend on how many bytes arrived at once.

Confinement matters: the historical failure this tool exists to prevent is a
truncated record whose declared length accidentally covered the clock notice
that followed it.  In that case the real notice starts *inside* the corrupt
frame's declared span, so scanning the span finds it.  If no valid frame
starts there, the corrupt span is dropped whole and parsing resumes at its
declared end.

Time alignment
--------------
``ticks`` is a free running 32 bit counter.  A ``time_sync`` maps a tick
reading to wall clock milliseconds for a scope: device 0 means the whole
rig, a specific device means that probe only.  For a non-sync record the
active calibration is the newest sync *in stream order* that applies to its
device (a per-device sync wins only if newer than the latest global sync).
Alignment is computed when the record is emitted, so a later sync never
rewrites an already published record.

A sync governs a half open byte range ``[byte_offset, byte_end)``: from its
own frame start until the next sync that supersedes it.  A global sync
supersedes the global window and every older per-device window; a per-device
sync supersedes only that device's window.  Each window is reported as a
``calibration_window`` event, closed when the superseding sync is read or at
end of stream.
"""

from __future__ import annotations

from typing import Iterable

from .format import (
    DEVICE_MAX,
    FRAME_OVERHEAD,
    HEADER_SIZE,
    MAGIC,
    MEASUREMENT,
    NOTE,
    PROBE_CLOSE,
    PROBE_OPEN,
    TIME_SYNC,
    TYPE_NAMES,
    check_header,
    decode_payload,
    frame_crc,
)


_TICKS_MOD = 1 << 32
_TICKS_HALF = 1 << 31


def signed_tick_delta(a: int, b: int) -> int:
    """Shortest signed distance from ``b`` to ``a`` on the 32 bit tick ring."""
    d = (a - b) & 0xFFFFFFFF
    if d >= _TICKS_HALF:
        d -= _TICKS_MOD
    return d


class StreamParser:
    """Incremental parser.  Feed bytes, collect events, call ``finish``.

    Buffer use is bounded by the largest frame (a 16 bit length field caps it
    just above 64 KiB), independent of stream length.
    """

    MAX_FRAME = HEADER_SIZE + 0xFFFF + 4

    def __init__(self) -> None:
        self._buf = bytearray()
        self._buf_start = 0          # absolute stream offset of _buf[0]
        # coalesced run of bytes that could not be decoded
        self._err_start: int | None = None
        self._err_reason = ""
        self._err_detail = ""
        # calibration state
        self._global_sync: dict | None = None
        self._device_sync: list[dict | None] = [None] * (DEVICE_MAX + 1)
        self._open_global: dict | None = None
        self._open_device: list[dict | None] = [None] * (DEVICE_MAX + 1)
        self.max_buffered = 0

    # -- public API -----------------------------------------------------
    def feed(self, data: bytes | bytearray) -> list[dict]:
        if data:
            self._buf.extend(data)
            n = len(self._buf)
            if n > self.max_buffered:
                self.max_buffered = n
        events: list[dict] = []
        self._process(events, final=False)
        return events

    def finish(self) -> list[dict]:
        events: list[dict] = []
        self._process(events, final=True)
        if self._err_start is not None:
            self._close_error(events, self._buf_start + len(self._buf))
        for ev in self._close_all_windows(self._buf_start + len(self._buf)):
            events.append(ev)
        return events

    def pending_bytes(self) -> int:
        return len(self._buf)

    # -- internals -----------------------------------------------------
    def _mark_error(self, offset: int, reason: str = "unparseable bytes",
                    detail: str = "") -> None:
        if self._err_start is None:
            self._err_start = offset
            self._err_reason = reason
            self._err_detail = detail

    def _close_error(self, events: list[dict], end: int) -> None:
        if self._err_start is None:
            return
        events.append(
            {
                "kind": "error",
                "byte_offset": self._err_start,
                "byte_end": end,
                "reason": self._err_reason,
                "detail": self._err_detail,
            }
        )
        self._err_start = None
        self._err_reason = ""
        self._err_detail = ""

    def _advance(self, n: int) -> None:
        del self._buf[:n]
        self._buf_start += n

    @staticmethod
    def _header_problem(device: int, rtype: int, length: int) -> str | None:
        if device > DEVICE_MAX:
            return f"device id out of range: {device}"
        if device == 0 and rtype in (PROBE_OPEN, PROBE_CLOSE, MEASUREMENT):
            return f"{TYPE_NAMES[rtype]} requires a probe device"
        try:
            check_header(device, rtype, length)
        except ValueError as exc:
            return str(exc)
        return None

    def _frame_at(self, index: int) -> tuple[bool, str | None]:
        """Classify the candidate frame at buffer ``index``.

        Returns ``(valid, problem)``: ``valid`` is true only for a complete
        CRC-matching frame; ``problem`` is a header error if the header itself
        is impossible.
        """
        buf = self._buf
        available = len(buf) - index
        if available < HEADER_SIZE:
            return False, None
        device = buf[index + 2]
        rtype = buf[index + 3]
        length = int.from_bytes(buf[index + 4 : index + 6], "big")
        problem = self._header_problem(device, rtype, length)
        if problem is not None:
            return False, problem
        end = index + FRAME_OVERHEAD + length
        if len(buf) < end:
            return False, None
        payload = bytes(buf[index + HEADER_SIZE : index + HEADER_SIZE + length])
        got = int.from_bytes(buf[end - 4 : end], "big")
        if got != frame_crc(device, rtype, payload):
            return False, "crc mismatch"
        return True, None

    def _scan_valid(self, stop: int) -> int | None:
        """First buffer index in ``[0, stop)`` holding a complete valid frame."""
        i = self._buf.find(MAGIC, 1, stop)
        while i != -1:
            ok, _ = self._frame_at(i)
            if ok:
                return i
            i = self._buf.find(MAGIC, i + 1, stop)
        return None

    def _process(self, events: list[dict], final: bool) -> None:
        buf = self._buf
        while buf:
            idx = buf.find(MAGIC)
            if idx == -1:
                if final:
                    self._mark_error(self._buf_start)
                    self._advance(len(buf))
                    return
                # keep one byte: it may be the first half of a magic pair
                if len(buf) <= 1:
                    return
                self._mark_error(self._buf_start)
                self._advance(len(buf) - 1)
                return

            if idx > 0:
                self._mark_error(self._buf_start)
                self._advance(idx)
                continue

            if len(buf) < HEADER_SIZE:
                return

            device = buf[2]
            rtype = buf[3]
            length = int.from_bytes(buf[4:6], "big")
            problem = self._header_problem(device, rtype, length)
            if problem is not None:
                self._mark_error(self._buf_start, "bad frame header", problem)
                self._advance(1)
                continue

            end = FRAME_OVERHEAD + length
            if len(buf) < end:
                if not final:
                    return
                # End of stream with an incomplete frame: salvage a valid frame
                # that starts inside the truncated span, otherwise report it.
                j = self._scan_valid(len(buf))
                if j is not None:
                    self._close_error(events, self._buf_start + j)
                    self._advance(j)
                    continue
                self._mark_error(
                    self._buf_start,
                    "truncated frame",
                    f"{TYPE_NAMES.get(rtype, 'unknown')} needs {end} bytes, "
                    f"only {len(buf)} present",
                )
                self._advance(len(buf))
                continue

            payload = bytes(buf[HEADER_SIZE : HEADER_SIZE + length])
            got = int.from_bytes(buf[end - 4 : end], "big")
            if got != frame_crc(device, rtype, payload):
                self._mark_error(
                    self._buf_start,
                    "crc mismatch",
                    f"declared {length} byte {TYPE_NAMES.get(rtype, 'unknown')}",
                )
                # Resynchronise at the next plausible frame start inside the
                # corrupt span.  Scanning for just the magic pair (not for a
                # complete frame) makes the decision rely solely on bytes
                # already inside the declared span, so it cannot vary with the
                # chunking.  A magic inside corrupt payload data is harmless:
                # the candidate still has to pass CRC to be emitted.
                j = buf.find(MAGIC, 1, end)
                if j != -1:
                    self._advance(j)
                else:
                    self._advance(end)
                continue

            fields = decode_payload(rtype, payload)
            fields["device"] = device
            fields["type"] = TYPE_NAMES[rtype]
            fields["type_id"] = rtype
            self._close_error(events, self._buf_start)
            self._emit_record(events, fields, self._buf_start, self._buf_start + end)
            self._advance(end)

    # -- alignment / windows -------------------------------------------
    def _close_window(self, events: list[dict], window: dict, end: int) -> None:
        events.append(
            {
                "kind": "calibration_window",
                "scope": window["scope"],
                "device": window["device"],
                "byte_offset": window["offset"],
                "byte_end": end,
                "ticks": window["ticks"],
                "wall_ms": window["wall_ms"],
                "tick_us": window["tick_us"],
            }
        )

    def _close_all_windows(self, end: int) -> list[dict]:
        events: list[dict] = []
        if self._open_global is not None:
            self._close_window(events, self._open_global, end)
            self._open_global = None
        for d in range(1, DEVICE_MAX + 1):
            w = self._open_device[d]
            if w is not None:
                self._close_window(events, w, end)
                self._open_device[d] = None
        return events

    def _register_sync(self, fields: dict, offset: int) -> list[dict]:
        events: list[dict] = []
        device = fields["device"]
        sync = {
            "offset": offset,
            "device": device,
            "scope": "global" if device == 0 else "device",
            "ticks": fields["ticks"],
            "wall_ms": fields["wall_ms"],
            "tick_us": fields["tick_us"],
        }
        if device == 0:
            if self._open_global is not None:
                self._close_window(events, self._open_global, offset)
            for d in range(1, DEVICE_MAX + 1):
                w = self._open_device[d]
                if w is not None:
                    self._close_window(events, w, offset)
                    self._open_device[d] = None
            self._open_global = sync
            self._global_sync = sync
        else:
            w = self._open_device[device]
            if w is not None:
                self._close_window(events, w, offset)
            self._open_device[device] = sync
            self._device_sync[device] = sync
        return events

    def _active_sync(self, device: int) -> dict | None:
        if device == 0:
            return self._global_sync
        g = self._global_sync
        d = self._device_sync[device]
        if g is None:
            return d
        if d is None:
            return g
        return d if d["offset"] > g["offset"] else g

    def _emit_record(self, events: list[dict], fields: dict, start: int, end: int) -> None:
        rtype = fields["type_id"]
        ev: dict = {
            "kind": "record",
            "byte_offset": start,
            "byte_end": end,
            "device": fields["device"],
            "type": fields["type"],
            "ticks": fields["ticks"],
        }
        if rtype in (PROBE_OPEN, PROBE_CLOSE):
            ev["channel"] = fields["channel"]
        elif rtype == MEASUREMENT:
            ev["value"] = fields["value"]
        elif rtype == NOTE:
            raw = fields["text_bytes"]
            try:
                ev["text"] = raw.decode("utf-8")
            except UnicodeDecodeError:
                ev["text_hex"] = raw.hex()

        if rtype == TIME_SYNC:
            ev["wall_ms"] = fields["wall_ms"]
            ev["tick_us"] = fields["tick_us"]
            ev["scope"] = "global" if fields["device"] == 0 else "device"
            ev["aligned_ms"] = fields["wall_ms"]
            ev["aligned_us"] = fields["wall_ms"] * 1000
            ev["sync_offset"] = start
            ev["tick_delta"] = 0
            events.append(ev)
            for window_ev in self._register_sync(fields, start):
                events.append(window_ev)
            return

        sync = self._active_sync(fields["device"])
        if sync is None:
            ev["aligned_ms"] = None
            ev["aligned_us"] = None
            ev["sync_offset"] = None
            ev["tick_delta"] = None
        else:
            delta = signed_tick_delta(fields["ticks"], sync["ticks"])
            us = sync["wall_ms"] * 1000 + delta * sync["tick_us"]
            ev["aligned_us"] = us
            ev["aligned_ms"] = us // 1000
            ev["sync_offset"] = sync["offset"]
            ev["tick_delta"] = delta
        events.append(ev)


def parse_bytes(data: bytes) -> list[dict]:
    """Parse a complete byte string; convenient for tests and small files."""
    p = StreamParser()
    events = p.feed(data)
    events.extend(p.finish())
    return events


def parse_chunked(data: bytes, chunks: Iterable[int]) -> list[dict]:
    """Parse ``data`` split at the given sizes (cycled if necessary)."""
    p = StreamParser()
    events: list[dict] = []
    sizes = list(chunks)
    if not sizes:
        sizes = [len(data) or 1]
    pos = 0
    k = 0
    while pos < len(data):
        size = sizes[k % len(sizes)]
        k += 1
        events.extend(p.feed(data[pos : pos + size]))
        pos += size
    events.extend(p.finish())
    return events
