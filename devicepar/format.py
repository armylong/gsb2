"""Wire format and encoding helpers for device conversation records.

Frame layout (big endian, every field fixed width)::

    offset  size  field
    0       1     magic byte 0            = 0xA5
    1       1     magic byte 1            = 0x5C
    2       1     device id (0..127)
    3       1     record type (1..5)
    4       2     payload length (0..65535)
    6       L     payload
    6+L     4     crc32 of bytes[2 : 6+L] (device, type, length, payload)

Record types and payloads::

    1 probe_open  ticks u32, channel u16
    2 probe_close ticks u32, channel u16
    3 measurement ticks u32, value i32
    4 time_sync   ticks u32, wall_ms i64, tick_us u32
    5 note        ticks u32, text bytes

``ticks`` is a free running 32 bit counter shared by the rig.  ``tick_us`` is
the nominal length of one tick in microseconds.  A sync maps a tick reading
to wall clock time (epoch milliseconds) for its target device(s); device 0
means every probe.

Why length-prefixed rather than newline-delimited: a capture that is cut in
the middle of a record used to make the next record (very often the clock
sync notice) land inside the truncated record's declared span.  A parser that
trusts the length field blindly then swallows the sync and shifts the whole
timeline.  Keeping the length explicit plus a CRC gives the parser enough
information to notice the bad record, resynchronise on the next plausible
frame, and report the exact byte range of the corruption.
"""

from __future__ import annotations

import struct
import zlib


MAGIC0 = 0xA5
MAGIC1 = 0x5C
MAGIC = bytes((MAGIC0, MAGIC1))

DEVICE_MAX = 127

PROBE_OPEN = 1
PROBE_CLOSE = 2
MEASUREMENT = 3
TIME_SYNC = 4
NOTE = 5

TYPE_NAMES = {
    PROBE_OPEN: "probe_open",
    PROBE_CLOSE: "probe_close",
    MEASUREMENT: "measurement",
    TIME_SYNC: "time_sync",
    NOTE: "note",
}
TYPE_IDS = {name: tid for tid, name in TYPE_NAMES.items()}
RECORD_TYPES = frozenset(TYPE_NAMES)

HEADER_SIZE = 6          # magic + device + type + length
CRC_SIZE = 4
FRAME_OVERHEAD = HEADER_SIZE + CRC_SIZE
MAX_PAYLOAD = 0xFFFF

# exact payload sizes for fixed records, minimum payload for notes
PAYLOAD_MIN = {
    PROBE_OPEN: 6,
    PROBE_CLOSE: 6,
    MEASUREMENT: 8,
    TIME_SYNC: 16,
    NOTE: 4,
}
PAYLOAD_EXACT = {
    PROBE_OPEN: 6,
    PROBE_CLOSE: 6,
    MEASUREMENT: 8,
    TIME_SYNC: 16,
}


def _crc(device: int, rtype: int, length: int, payload: bytes) -> int:
    body = bytes((device, rtype)) + length.to_bytes(2, "big") + payload
    return zlib.crc32(body) & 0xFFFFFFFF


def frame(device: int, rtype: int, payload: bytes) -> bytes:
    """Encode one framed record (including the trailing CRC)."""
    if not 0 <= device <= DEVICE_MAX:
        raise ValueError(f"device id out of range: {device}")
    if rtype not in RECORD_TYPES:
        raise ValueError(f"unknown record type: {rtype}")
    if len(payload) > MAX_PAYLOAD:
        raise ValueError(f"payload too long: {len(payload)}")
    crc = _crc(device, rtype, len(payload), payload)
    return (
        MAGIC
        + bytes((device, rtype))
        + len(payload).to_bytes(2, "big")
        + payload
        + crc.to_bytes(4, "big")
    )


def probe_open(device: int, ticks: int, channel: int) -> bytes:
    return frame(device, PROBE_OPEN, struct.pack(">IH", ticks & 0xFFFFFFFF, channel))


def probe_close(device: int, ticks: int, channel: int) -> bytes:
    return frame(device, PROBE_CLOSE, struct.pack(">IH", ticks & 0xFFFFFFFF, channel))


def measurement(device: int, ticks: int, value: int) -> bytes:
    return frame(device, MEASUREMENT, struct.pack(">Ii", ticks & 0xFFFFFFFF, value))


def time_sync(device: int, ticks: int, wall_ms: int, tick_us: int) -> bytes:
    return frame(
        device,
        TIME_SYNC,
        struct.pack(">IqI", ticks & 0xFFFFFFFF, wall_ms, tick_us),
    )


def note(device: int, ticks: int, text: str | bytes) -> bytes:
    if isinstance(text, str):
        text = text.encode("utf-8")
    return frame(device, NOTE, struct.pack(">I", ticks & 0xFFFFFFFF) + text)


def check_header(device: int, rtype: int, length: int) -> None:
    """Validate fields that are knowable before the whole frame arrives."""
    if device > DEVICE_MAX:
        raise ValueError(f"device id out of range: {device}")
    if rtype not in RECORD_TYPES:
        raise ValueError(f"unknown record type 0x{rtype:02x}")
    exact = PAYLOAD_EXACT.get(rtype)
    if exact is not None and length != exact:
        raise ValueError(
            f"{TYPE_NAMES[rtype]} payload is {length} bytes, expected {exact}"
        )
    if length < PAYLOAD_MIN[rtype]:
        raise ValueError(
            f"{TYPE_NAMES[rtype]} payload is {length} bytes, "
            f"minimum {PAYLOAD_MIN[rtype]}"
        )


def decode_payload(rtype: int, payload: bytes) -> dict:
    """Decode an already validated payload into a field dictionary."""
    if rtype in (PROBE_OPEN, PROBE_CLOSE):
        ticks, channel = struct.unpack(">IH", payload)
        return {"ticks": ticks, "channel": channel}
    if rtype == MEASUREMENT:
        ticks, value = struct.unpack(">Ii", payload)
        return {"ticks": ticks, "value": value}
    if rtype == TIME_SYNC:
        ticks, wall_ms, tick_us = struct.unpack(">IqI", payload)
        return {"ticks": ticks, "wall_ms": wall_ms, "tick_us": tick_us}
    ticks = struct.unpack(">I", payload[:4])[0]
    return {"ticks": ticks, "text_bytes": payload[4:]}


def decode_frame(buf: bytes, offset: int = 0) -> tuple[dict, int]:
    """Decode one complete, CRC-valid frame starting at ``offset``.

    Returns ``(record_fields, frame_length)``.  Raises ``ValueError`` for any
    malformed frame; the streaming parser uses lower level checks so it can
    report byte ranges instead of exceptions.
    """
    if len(buf) - offset < HEADER_SIZE:
        raise ValueError("short header")
    if buf[offset : offset + 2] != MAGIC:
        raise ValueError("bad magic")
    device = buf[offset + 2]
    rtype = buf[offset + 3]
    length = int.from_bytes(buf[offset + 4 : offset + 6], "big")
    check_header(device, rtype, length)
    end = offset + FRAME_OVERHEAD + length
    if len(buf) < end:
        raise ValueError("short frame")
    payload = buf[offset + HEADER_SIZE : offset + HEADER_SIZE + length]
    want = _crc(device, rtype, length, payload)
    got = int.from_bytes(buf[end - CRC_SIZE : end], "big")
    if got != want:
        raise ValueError("crc mismatch")
    fields = decode_payload(rtype, payload)
    fields["device"] = device
    fields["type"] = TYPE_NAMES[rtype]
    fields["type_id"] = rtype
    fields["length"] = length
    fields["crc32"] = got
    return fields, end - offset


def frame_crc(device: int, rtype: int, payload: bytes) -> int:
    return _crc(device, rtype, len(payload), payload)
