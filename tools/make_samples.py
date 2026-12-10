"""Write the committed sample captures plus their manifests.

Re-run this only when the format or generator changes; the captures are
committed so the regression runner can be executed without regenerating.
"""

from __future__ import annotations

import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, REPO)
sys.path.insert(0, HERE)

import gen_samples as G  # noqa: E402
from devicepar.stream import parse_bytes  # noqa: E402


def _manifest_from_events(data: bytes, extra: dict | None = None) -> dict:
    events = parse_bytes(data)
    types = [e["type"] for e in events if e.get("kind") == "record"]
    errors = [
        {"byte_offset": e["byte_offset"], "byte_end": e["byte_end"], "reason": e["reason"]}
        for e in events
        if e.get("kind") == "error"
    ]
    manifest = {"expected_records": types, "expected_errors": errors}
    if extra:
        manifest.update(extra)
    return manifest


def _write_expected(out_dir: str, name: str, data: bytes) -> None:
    path = os.path.join(out_dir, name + ".expected.jsonl")
    with open(path, "w", encoding="utf-8") as fh:
        for ev in parse_bytes(data):
            fh.write(json.dumps(ev, ensure_ascii=False, sort_keys=True))
            fh.write("\n")


def main() -> int:
    out = os.path.join(REPO, "samples")
    os.makedirs(out, exist_ok=True)

    interleaved = G.sample_interleaved(seed=7, records=400)
    path = os.path.join(out, "interleaved.cap")
    with open(path, "wb") as fh:
        fh.write(interleaved)
    _write_expected(out, "interleaved", interleaved)
    with open(os.path.join(out, "interleaved.manifest.json"), "w", encoding="utf-8") as fh:
        json.dump(
            _manifest_from_events(
                interleaved,
                {
                    "description": "multi-probe interleave, notes of mixed length, "
                                   "global and per-device time syncs",
                    "expected_output": "interleaved.expected.jsonl",
                },
            ),
            fh, ensure_ascii=False, indent=2,
        )
        fh.write("\n")

    misaligned, extra = G.sample_misaligned()
    path = os.path.join(out, "misaligned.cap")
    with open(path, "wb") as fh:
        fh.write(misaligned)
    _write_expected(out, "misaligned", misaligned)
    with open(os.path.join(out, "misaligned.manifest.json"), "w", encoding="utf-8") as fh:
        manifest = _manifest_from_events(misaligned, extra)
        manifest["expected_output"] = "misaligned.expected.jsonl"
        json.dump(manifest, fh, ensure_ascii=False, indent=2)
        fh.write("\n")

    print("wrote samples")
    return 0


if __name__ == "__main__":
    sys.exit(main())
