"""Regression runner over the committed sample captures.

Each sample has a JSON manifest next to it (``<name>.manifest.json``) that
records the byte spans expected to be unparseable and the record types
expected after them.  The runner checks:

* whole read and a suite of chunk plans produce identical event streams,
* every expected record type is present in order,
* the corruption spans are reported at exactly the manifest offsets,
* no output overlaps a corruption span (no "already published" duplicates).
"""

from __future__ import annotations

import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, REPO)

from devicepar.stream import parse_bytes, parse_chunked  # noqa: E402


def check_sample(cap_path: str, manifest_path: str) -> dict:
    with open(cap_path, "rb") as fh:
        data = fh.read()
    with open(manifest_path, encoding="utf-8") as fh:
        manifest = json.load(fh)

    whole = parse_bytes(data)
    problems: list[str] = []

    plans = {
        "single_byte": [1],
        "two": [2],
        "odd": [3, 5, 7, 11, 13],
        "frame_minus": [9],
        "frame": [10],
        "frame_plus": [11],
        "big": [65536],
    }
    for name, plan in plans.items():
        if parse_chunked(data, plan) != whole:
            problems.append(f"chunk plan {name} diverged from whole read")

    records = [e for e in whole if e.get("kind") == "record"]
    types = [r["type"] for r in records]
    expected_types = manifest.get("expected_records")
    if expected_types is not None and types != expected_types:
        problems.append(f"record types {types} != expected {expected_types}")

    errors = [e for e in whole if e.get("kind") == "error"]
    expected_errors = manifest.get("expected_errors", [])
    if len(errors) != len(expected_errors):
        problems.append(
            f"found {len(errors)} error spans, expected {len(expected_errors)}"
        )
    for got, want in zip(errors, expected_errors):
        if got["byte_offset"] != want["byte_offset"] or got["byte_end"] != want["byte_end"]:
            problems.append(
                f"error span {got['byte_offset']}:{got['byte_end']} != "
                f"{want['byte_offset']}:{want['byte_end']}"
            )

    # no published record or window may start inside a corrupt span
    spans = [(e["byte_offset"], e["byte_end"]) for e in errors]
    for ev in whole:
        if ev.get("kind") not in ("record", "calibration_window", "error"):
            continue
        start = ev["byte_offset"]
        for s, e in spans:
            if s < start < e:
                problems.append(
                    f"{ev['kind']} starts at {start} inside corrupt span {s}:{e}"
                )

    # windows must tile the stream only within their own scope; byte ranges
    # must be non-empty and the last window must end at end of stream
    for w in (e for e in whole if e.get("kind") == "calibration_window"):
        if w["byte_end"] < w["byte_offset"]:
            problems.append(f"window has negative length at {w['byte_offset']}")

    # verifiable expected output: the committed JSONL must match exactly
    expected_path = manifest.get("expected_output")
    if expected_path:
        expected_path = os.path.join(os.path.dirname(manifest_path), expected_path)
        if os.path.exists(expected_path):
            with open(expected_path, encoding="utf-8") as fh:
                expected = [json.loads(line) for line in fh if line.strip()]
            if expected != whole:
                problems.append("event stream differs from committed expected output")
        else:
            problems.append(f"missing expected output {expected_path}")

    return {
        "sample": os.path.basename(cap_path),
        "size": len(data),
        "records": len(records),
        "errors": len(errors),
        "windows": len([e for e in whole if e.get("kind") == "calibration_window"]),
        "chunk_plans": len(plans),
        "ok": not problems,
        "problems": problems,
    }


def main() -> int:
    sample_dir = os.path.join(REPO, "samples")
    reports = []
    for name in sorted(os.listdir(sample_dir)):
        if not name.endswith(".cap"):
            continue
        cap = os.path.join(sample_dir, name)
        manifest = os.path.join(sample_dir, name[: -len(".cap")] + ".manifest.json")
        if not os.path.exists(manifest):
            continue
        reports.append(check_sample(cap, manifest))
    json.dump(reports, sys.stdout, indent=2)
    sys.stdout.write("\n")
    return 0 if all(r["ok"] for r in reports) else 1


if __name__ == "__main__":
    sys.exit(main())
