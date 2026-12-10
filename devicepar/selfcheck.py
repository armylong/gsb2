"""Self-check helpers: whole-read versus chunked-read equivalence.

``verify_file`` parses a capture twice: once with a single read and once with
a stress chunk plan that includes one-byte and odd-sized chunks around every
record boundary.  It reports whether the two event streams are identical and
summarises the corruption spans found.
"""

from __future__ import annotations

import random

from .stream import StreamParser, parse_bytes


def _read_all(path: str) -> bytes:
    with open(path, "rb") as fh:
        return fh.read()


def _chunk_plan(data: bytes, seed: int = 0) -> list[int]:
    """Deterministic, adversarial chunk sizes that cover odd boundaries."""
    rnd = random.Random(seed)
    sizes: list[int] = []
    # one byte for the first few bytes, then odd sizes, then large
    sizes.extend([1, 1, 1, 2, 3, 5, 7, 11, 13, 17, 31, 63, 1, 2]
                 if len(data) > 20 else [1] * len(data))
    for _ in range(64):
        sizes.append(rnd.choice([1, 2, 3, 7, 16, 61, 255, 1023, 4096]))
    return sizes


def _parse_with_plan(data: bytes, plan: list[int]) -> list[dict]:
    p = StreamParser()
    events: list[dict] = []
    pos = 0
    k = 0
    while pos < len(data):
        size = plan[k % len(plan)]
        k += 1
        events.extend(p.feed(data[pos : pos + size]))
        pos += size
    events.extend(p.finish())
    return events


def event_signature(events: list[dict]) -> list[dict]:
    """Stable comparable form: drop runtime-only keys."""
    return events


def verify_file(path: str, batch: int = 65536) -> dict:
    data = _read_all(path)
    whole = parse_bytes(data)

    # A fixed set of chunk plans; all must match the whole read.
    plans = {
        "single_byte": [1],
        "fixed_batch": [batch],
        "odd": [3, 5, 7, 11],
        "mixed": _chunk_plan(data),
    }
    results = {}
    equivalent = True
    for name, plan in plans.items():
        got = _parse_with_plan(data, plan)
        same = got == whole
        results[name] = same
        equivalent = equivalent and same

    errors = [e for e in whole if e.get("kind") == "error"]
    records = [e for e in whole if e.get("kind") == "record"]
    windows = [e for e in whole if e.get("kind") == "calibration_window"]
    return {
        "file": path,
        "size": len(data),
        "records": len(records),
        "errors": len(errors),
        "windows": len(windows),
        "chunk_plans": results,
        "equivalent": equivalent,
        "error_spans": [
            {"byte_offset": e["byte_offset"], "byte_end": e["byte_end"],
             "reason": e["reason"], "detail": e["detail"]}
            for e in errors
        ],
    }
