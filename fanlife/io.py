"""Streaming readers for CSV, JSONL and JSON inputs."""

from __future__ import annotations

import csv
import json
from typing import Any, Iterator

from .core import Record


def iter_records(path: Any) -> Iterator[Record]:
    """Yield :class:`Record` objects from a file without loading it whole."""
    name = str(path).lower()
    if name.endswith(".jsonl") or name.endswith(".ndjson"):
        yield from _iter_jsonl(path)
    elif name.endswith(".json"):
        yield from _iter_json(path)
    else:
        yield from _iter_csv(path)


def _iter_csv(path: Any) -> Iterator[Record]:
    with open(path, "r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        if reader.fieldnames is None:
            return
        for row in reader:
            yield Record.from_mapping(_strip_keys(row))


def _iter_jsonl(path: Any) -> Iterator[Record]:
    with open(path, "r", encoding="utf-8") as handle:
        for line_no, line in enumerate(handle, 1):
            text = line.strip()
            if not text:
                continue
            try:
                payload = json.loads(text)
            except json.JSONDecodeError as exc:
                raise ValueError(f"{path}:{line_no}: invalid JSON: {exc}") from exc
            yield Record.from_mapping(_strip_keys(payload))


def _iter_json(path: Any) -> Iterator[Record]:
    with open(path, "r", encoding="utf-8") as handle:
        payload = json.load(handle)
    if isinstance(payload, dict):
        for key in ("records", "rows", "data", "items"):
            if key in payload:
                payload = payload[key]
                break
        else:
            raise ValueError(
                f"{path}: JSON object must contain one of records/rows/data/items"
            )
    if not isinstance(payload, list):
        raise ValueError(f"{path}: expected a JSON array of records")
    for row in payload:
        yield Record.from_mapping(_strip_keys(row))


def _strip_keys(row: dict[str, Any]) -> dict[str, Any]:
    return {str(key).strip(): value for key, value in row.items() if key is not None}
