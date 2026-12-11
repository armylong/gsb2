"""Input schema for the inspection-report review tool.

Two input styles are accepted and share one canonical row form:

* ``record`` rows -- one reading per row;
* ``batch`` rows  -- a summary of many readings (``n``/``count`` plus
  ``mean`` or ``sum``) with optional ``m2``/``variance``/``sd`` and
  optional ``min``/``max``.  A batch that carries no variance
  information is still imported; the review then reports exactly how
  far the verdict can be determined.

A batch row may also hold per-station summaries under
``stations: {name: {...}}``; those are fanned out into one summary per
station so the split/merge properties apply recursively.

Accepted containers: a JSON list, a JSON object with ``records`` /
``batches`` / ``rows`` / ``data``, a ``report`` envelope carrying
``tolerance`` / ``reference`` / ``unit`` metadata, or JSON Lines.

Parsing is strict about *shape* so a malformed import fails loudly, but
tolerant about unknown unit names until a conversion is actually needed.
"""

from __future__ import annotations

import json
import math
from dataclasses import dataclass, field
from typing import Any, Dict, Iterable, Iterator, List, Optional, Tuple

GLOBAL_STATION = "__global__"

RECORD_KINDS = frozenset({"record", "record_row", "reading", "single", "条目", "记录"})
BATCH_KINDS = frozenset({"batch", "batch_row", "summary", "group", "批次", "汇总"})

_STATION_KEYS = ("station", "工位", "site", "channel", "通道")
_UNIT_KEYS = ("unit", "单位", "units")
_VALUE_KEYS = ("value", "reading", "x", "读数", "值")
_COUNT_KEYS = ("n", "count", "samples", "size", "条数", "样本数", "个数")
_MEAN_KEYS = ("mean", "avg", "average", "均值", "平均值")
_SUM_KEYS = ("sum", "total", "合计", "总和")
_M2_KEYS = ("m2", "M2", "sum_sq_dev", "sum_squared_dev", "偏差平方和")
_VAR_KEYS = ("variance", "var", "s2", "方差")
_SD_KEYS = ("sd", "std", "stdev", "stddev", "sigma", "标准差")
_MIN_KEYS = ("min", "minimum", "最小值")
_MAX_KEYS = ("max", "maximum", "最大值")


def _first(obj: Dict[str, Any], keys: Iterable[str]) -> Any:
    for key in keys:
        if key in obj and obj[key] is not None:
            return obj[key]
    return None


def _number(obj: Dict[str, Any], keys: Iterable[str], field_name: str) -> Optional[float]:
    raw = _first(obj, keys)
    if raw is None or (isinstance(raw, str) and not raw.strip()):
        return None
    try:
        value = float(raw)
    except (TypeError, ValueError):
        raise ValueError(f"field {field_name!r} is not numeric: {raw!r}")
    return value


def kind_of(row: Dict[str, Any]) -> str:
    """Classify a row as ``'record'`` or ``'batch'``."""
    marker = row.get("kind", row.get("type", row.get("类型")))
    if marker is not None:
        text = str(marker).strip().lower()
        if text in RECORD_KINDS:
            return "record"
        if text in BATCH_KINDS:
            return "batch"
        raise ValueError(f"unknown row kind {marker!r}")
    if _first(row, _VALUE_KEYS) is not None:
        return "record"
    if _first(row, _COUNT_KEYS) is not None:
        return "batch"
    raise ValueError(
        "cannot classify row: expected a 'value' (record) or a sample count "
        f"(batch); got keys {sorted(row)}"
    )


def canonical_row(row: Dict[str, Any], default_unit: Optional[str],
                  default_station: Optional[str]) -> Tuple[str, Dict[str, Any]]:
    """Normalise a raw row to canonical keys, preserving unknown variance."""
    if not isinstance(row, dict):
        raise ValueError(f"each row must be an object, got {type(row).__name__}")
    kind = kind_of(row)
    station = _first(row, _STATION_KEYS)
    if station is None or str(station).strip() == "":
        station = default_station or GLOBAL_STATION
    unit = _first(row, _UNIT_KEYS) or default_unit

    if kind == "record":
        value = _number(row, _VALUE_KEYS, "value")
        if value is None:
            raise ValueError("record row has a non-numeric or missing value")
        if not math.isfinite(value):
            raise ValueError(f"non-finite reading at station {station!r}")
        return kind, {"value": value, "station": str(station), "unit": unit}

    # batch
    n_raw = _number(row, _COUNT_KEYS, "n")
    if n_raw is None:
        raise ValueError("batch row is missing a sample count (n)")
    n = int(round(n_raw))
    if n <= 0:
        raise ValueError(f"batch sample count must be positive, got {n_raw!r}")
    if n == 1:
        # a one-sample "batch" carries an exact value and, unlike n >= 2,
        # no variability: treat it as a reading so the same input gives
        # the same answer whether it arrives singly or summarised.
        value = _number(row, _MEAN_KEYS + _SUM_KEYS, "mean")
        if value is None:
            raise ValueError("a one-sample batch needs 'mean' (or 'sum')")
        if not math.isfinite(value):
            raise ValueError(f"non-finite reading at station {station!r}")
        return "record", {"value": value, "station": str(station), "unit": unit}

    mean = _number(row, _MEAN_KEYS, "mean")
    if mean is None:
        total = _number(row, _SUM_KEYS, "sum")
        if total is None:
            raise ValueError("batch row is missing 'mean' (or 'sum')")
        mean = total / n
    if not math.isfinite(mean):
        raise ValueError(f"non-finite batch mean at station {station!r}")

    m2 = _number(row, _M2_KEYS, "m2")
    variance = _number(row, _VAR_KEYS, "variance")
    sd = _number(row, _SD_KEYS, "sd")
    if m2 is None and variance is None and sd is None:
        m2_out: Optional[float] = None  # variance information lost
    else:
        if m2 is None:
            if variance is not None:
                m2 = variance * (n - 1)
            else:
                m2 = (sd ** 2) * (n - 1)
        if m2 < 0:
            if m2 > -1e-9:
                m2 = 0.0
            else:
                raise ValueError(f"negative sum of squared deviations: {m2!r}")
        m2_out = m2

    minimum = _number(row, _MIN_KEYS, "min")
    maximum = _number(row, _MAX_KEYS, "max")
    return kind, {
        "n": n,
        "mean": mean,
        "m2": m2_out,
        "station": str(station),
        "unit": unit,
        "minimum": minimum,
        "maximum": maximum,
    }


def iter_rows(
    rows: Iterable[Dict[str, Any]],
    default_unit: Optional[str] = None,
    default_station: Optional[str] = None,
) -> Iterator[Tuple[str, Dict[str, Any]]]:
    """Yield ``(kind, canonical_payload)`` for every input row.

    ``stations: {...}`` sub-objects on a batch row are fanned out so
    each station gets its own summary.
    """
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError(f"each row must be an object, got {type(row).__name__}")
        marker = row.get("kind", row.get("type", row.get("类型")))
        per_station = row.get("stations", row.get("station_summaries"))
        if isinstance(per_station, dict):
            if marker is not None and str(marker).strip().lower() in RECORD_KINDS:
                raise ValueError(
                    "a record row cannot carry per-station batch summaries"
                )
            for name, payload in per_station.items():
                if not isinstance(payload, dict):
                    raise ValueError(f"station {name!r} payload must be an object")
                merged = dict(payload)
                merged.setdefault("station", name)
                merged.setdefault("kind", "batch")
                if default_unit and not _first(merged, _UNIT_KEYS):
                    merged["unit"] = default_unit
                kind, canon = canonical_row(merged, default_unit, default_station)
                yield kind, canon
            continue
        kind, canon = canonical_row(row, default_unit, default_station)
        yield kind, canon

# ---------------------------------------------------------------------
# materialised dataset (convenience for small/medium inputs)
# ---------------------------------------------------------------------
@dataclass
class Reading:
    value: float
    station: str
    unit: Optional[str]


@dataclass
class BatchSummary:
    n: int
    mean: float
    station: str
    m2: Optional[float]
    minimum: Optional[float] = None
    maximum: Optional[float] = None
    unit: Optional[str] = None


@dataclass
class Dataset:
    readings: List[Reading] = field(default_factory=list)
    batches: List[BatchSummary] = field(default_factory=list)
    default_unit: Optional[str] = None
    tolerance: Optional[float] = None
    tolerance_unit: Optional[str] = None
    reference: Optional[float] = None
    reference_unit: Optional[str] = None
    title: str = ""

    @property
    def units(self) -> List[str]:
        seen = set()
        for r in self.readings:
            if r.unit:
                seen.add(r.unit)
        for b in self.batches:
            if b.unit:
                seen.add(b.unit)
        return sorted(seen)

    @property
    def unit(self) -> Optional[str]:
        if self.default_unit:
            units = set(self.units)
            units.discard(self.default_unit)
            if not units:
                return self.default_unit
        units = self.units
        return units[0] if len(units) == 1 else None

    def station_names(self) -> List[str]:
        names = {r.station for r in self.readings} | {b.station for b in self.batches}
        return sorted(names)

    def total_n(self) -> int:
        return len(self.readings) + sum(b.n for b in self.batches)


def _meta(payload: Dict[str, Any]) -> Dict[str, Any]:
    for key in ("report", "meta", "metadata", "报告"):
        inner = payload.get(key)
        if isinstance(inner, dict):
            surface = {
                k: v
                for k, v in payload.items()
                if k not in ("report", "meta", "metadata", "报告", "records",
                             "batches", "rows", "data")
            }
            merged = dict(inner)
            # Top-level metadata only fills gaps the envelope left; the
            # envelope wins so a conversion applied to it is honoured.
            for k, v in surface.items():
                merged.setdefault(k, v)
            return merged
    return payload


def parse_dataset(payload: Any) -> Dataset:
    """Turn an already-decoded JSON payload into a :class:`Dataset`."""
    if isinstance(payload, list):
        rows = payload
        meta: Dict[str, Any] = {}
    elif isinstance(payload, dict):
        meta = _meta(payload)
        # Prefer an explicit single list; when both styles are present,
        # concatenate them (a mixed import is valid and must be reviewed
        # as one input).
        parts = [
            payload.get(key)
            for key in ("records", "batches", "rows", "data")
            if payload.get(key) is not None
        ]
        if len(parts) > 1:
            parts = [p if isinstance(p, list) else [p] for p in parts]
            for part in parts:
                if not isinstance(part, list):
                    raise ValueError("each row list must be a list")
            rows = [row for part in parts for row in part]
        elif parts:
            rows = parts[0]
            if not isinstance(rows, list):
                raise ValueError("'records' must be a list")
        else:
            rows = []
    else:
        raise ValueError("top-level JSON must be an object or a list")

    default_unit = meta.get("unit") or meta.get("default_unit") or meta.get("单位")
    dataset = Dataset(
        default_unit=default_unit,
        title=str(meta.get("title") or meta.get("name") or meta.get("标题") or ""),
        tolerance=_number(meta, ("tolerance", "tol", "limit", "允许偏差"), "tolerance"),
        tolerance_unit=meta.get("tolerance_unit") or meta.get("tol_unit"),
        reference=_number(meta, ("reference", "ref", "target", "nominal", "标称值"),
                          "reference"),
        reference_unit=meta.get("reference_unit") or meta.get("ref_unit"),
    )

    for kind, row in iter_rows(rows, default_unit):
        if kind == "record":
            dataset.readings.append(
                Reading(value=row["value"], station=row["station"], unit=row["unit"])
            )
        else:
            dataset.batches.append(
                BatchSummary(
                    n=row["n"],
                    mean=row["mean"],
                    station=row["station"],
                    m2=row["m2"],
                    minimum=row["minimum"],
                    maximum=row["maximum"],
                    unit=row["unit"],
                )
            )
    if not dataset.readings and not dataset.batches:
        raise ValueError("no readings or batches found in input")
    return dataset


def decode_json_text(text: str) -> Any:
    """Decode a JSON document or, failing that, JSON Lines."""
    text = text.lstrip("﻿")
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass
    rows = []
    for line_no, line in enumerate(text.splitlines(), 1):
        line = line.strip()
        if not line:
            continue
        try:
            rows.append(json.loads(line))
        except json.JSONDecodeError as exc:
            raise ValueError(f"line {line_no}: invalid JSON: {exc}") from exc
    if not rows:
        raise ValueError("input is empty")
    return rows


def load_json_text(text: str) -> Dataset:
    return parse_dataset(decode_json_text(text))


def iter_json_lines(stream: Iterable[str]) -> Iterator[Dict[str, Any]]:
    """Stream decoded row objects from an iterable of JSON lines."""
    for line_no, line in enumerate(stream, 1):
        line = line.strip()
        if not line:
            continue
        try:
            yield json.loads(line)
        except json.JSONDecodeError as exc:
            raise ValueError(f"line {line_no}: invalid JSON: {exc}") from exc


__all__ = [
    "GLOBAL_STATION", "Reading", "BatchSummary", "Dataset", "canonical_row",
    "decode_json_text", "iter_json_lines", "iter_rows", "kind_of",
    "load_json_text", "parse_dataset",
]
