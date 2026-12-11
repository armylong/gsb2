"""Report writers: JSON summary and a streaming CSV series table."""

from __future__ import annotations

import csv
import json
import math
from typing import Any, Iterable

import numpy as np

from .core import Analysis, BatchResult, CONVENTIONS


def _json_default(value: Any) -> Any:
    if isinstance(value, np.integer):
        return int(value)
    if isinstance(value, np.floating):
        return None if not math.isfinite(float(value)) else float(value)
    if isinstance(value, np.ndarray):
        return value.tolist()
    raise TypeError(f"not JSON serialisable: {type(value).__name__}")


def batch_summary(batch: BatchResult, at: Iterable[float] = ()) -> dict[str, Any]:
    return {
        "name": batch.name,
        "n_units": batch.n_units,
        "failures": batch.failures_by_cause,
        "censored": batch.n_censored,
        "transferred": batch.n_transferred,
        "follow_up": {
            "entry": [batch.entry_min, batch.entry_max],
            "exit": [batch.exit_min, batch.exit_max],
        },
        "support": batch.support,
        "at_times": [batch.horizon(float(t)) for t in at],
    }


def to_dict(analysis: Analysis, at: Iterable[float] = ()) -> dict[str, Any]:
    return {
        "conventions": CONVENTIONS,
        "time_unit": analysis.time_unit,
        "n_units": analysis.n_units,
        "causes": list(analysis.causes),
        "transfer_as_event": analysis.transfer_as_event,
        "common_support": analysis.common_support,
        "batches": [batch_summary(b, at) for b in analysis.batches.values()],
    }


def write_json(analysis: Analysis, path: str, at: Iterable[float] = ()) -> None:
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(to_dict(analysis, at), handle, ensure_ascii=False, indent=2,
                  default=_json_default)
        handle.write("\n")


def write_series_csv(analysis: Analysis, path: str, ticks: str = "events") -> None:
    """Write every tick of every batch, streaming so the table can be large."""
    causes = list(analysis.causes)
    fields = ["batch", "time", "status", "at_risk", "survival",
              "probability_total"] + [f"cif_{c}" for c in causes] + [
        "d_total", "censored", "transferred"]
    with open(path, "w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields)
        writer.writeheader()
        for batch in analysis.batches.values():
            for row in batch.series(ticks):
                failures = row["failures"]
                writer.writerow({
                    "batch": batch.name,
                    "time": row["time"],
                    "status": row["status"],
                    "at_risk": row["at_risk"],
                    "survival": row["survival"],
                    "probability_total": row["probability_total"],
                    **{f"cif_{c}": row["cif"][c] for c in causes},
                    "d_total": sum(failures.values()),
                    "censored": row["censored"],
                    "transferred": row["transferred"],
                })
