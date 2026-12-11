"""Cross-check against a dense-grid count and check input handling."""

from __future__ import annotations

import csv
import json
import random

import numpy as np
import pytest

from fanlife import Record, analyze, canonical_outcome, to_ticks
from fanlife.grid import count_grid, estimate_grid


def _random_records(seed=3, n=120, batches=("a", "b")):
    rng = random.Random(seed)
    causes = ["bearing", "motor", "electrical"]
    rows = []
    for i in range(n):
        entry = rng.randrange(0, 25)
        exit_ = entry + rng.randrange(0, 30)
        outcome = rng.choice(["failure", "failure", "censored", "transfer"])
        cause = rng.choice(causes) if outcome == "failure" else None
        rows.append(Record(str(i), rng.choice(batches), entry, exit_, outcome, cause))
    return rows


def test_event_time_and_grid_counters_agree():
    rows = _random_records()
    for transfer_as_event in (False, True):
        result = analyze(rows, transfer_as_event=transfer_as_event)
        for name, batch in result.batches.items():
            member = [r for r in rows if r.batch == name]
            times, entry, exit_, kind, cause = _grid_arrays(member, result.causes, transfer_as_event)
            counts = count_grid(times, entry, exit_, kind, cause)
            survival, cif = estimate_grid(counts)

            # per-tick risk set and counts
            for row in batch.series("all"):
                t = row["time"]
                idx = int(np.searchsorted(times, t))
                assert row["at_risk"] == counts.at_risk[idx]
                assert row["censored"] == counts.censored[idx]
                assert row["transferred"] == counts.transferred[idx]
                want = {
                    c: int(counts.failures[int(result.causes.index(c))][idx])
                    if int(result.causes.index(c)) in counts.failures else 0
                    for c in result.causes
                }
                assert row["failures"] == want

            # cumulative values at the last tick
            last = int(times.size - 1)
            assert batch.survival_at(times[last]) == pytest.approx(survival[last], abs=1e-12)
            got = batch.cif_at(times[last])
            for k, values in cif.items():
                cause = result.causes[int(k)]
                assert got[cause] == pytest.approx(values[last], abs=1e-12)


def _grid_arrays(member, causes, transfer_as_event):
    # Global tick grid: every integer from the smallest entry to the largest exit.
    entry = np.array([int(r.entry) for r in member])
    exit_ = np.array([int(r.exit) for r in member])
    times = np.arange(0, int(max(exit_.max(), entry.max())) + 1)
    kind = np.array([
        2 if canonical_outcome(r.outcome) == "failure"
        else (2 if transfer_as_event and canonical_outcome(r.outcome) == "transfer"
              else (0 if canonical_outcome(r.outcome) == "censored" else 1))
        for r in member
    ])
    code = np.array([
        causes.index("transfer") if transfer_as_event and canonical_outcome(r.outcome) == "transfer"
        else (causes.index(r.cause) if canonical_outcome(r.outcome) == "failure" else -1)
        for r in member
    ])
    return times, entry, exit_, kind, code


def test_csv_jsonl_and_json_inputs_agree(tmp_path):
    rows = _random_records(n=40)
    reference = analyze(rows)

    csv_path = tmp_path / "records.csv"
    with open(csv_path, "w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(["unit_id", "batch", "entry", "exit", "outcome", "cause"])
        for r in rows:
            writer.writerow([r.unit_id, r.batch, r.entry, r.exit, r.outcome, r.cause or ""])

    jsonl_path = tmp_path / "records.jsonl"
    with open(jsonl_path, "w", encoding="utf-8") as handle:
        for r in rows:
            handle.write(json.dumps({
                "unit_id": r.unit_id, "batch": r.batch, "entry": r.entry,
                "exit": r.exit, "outcome": r.outcome, "cause": r.cause,
            }) + "\n")

    json_path = tmp_path / "records.json"
    json_path.write_text(json.dumps({"records": [
        {"设备": r.unit_id, "批次": r.batch, "纳入": r.entry, "最后确认": r.exit,
         "是否故障": r.outcome, "故障类别": r.cause}
        for r in rows
    ]}, ensure_ascii=False), encoding="utf-8")

    for path in (csv_path, jsonl_path, json_path):
        loaded = analyze(str(path))
        assert loaded.n_units == reference.n_units
        for name in reference.batches:
            a, b = reference.batch(name), loaded.batch(name)
            assert np.array_equal(a.event_times, b.event_times)
            assert np.allclose(a.survival, b.survival)
            for cause in reference.causes:
                assert np.allclose(a.cif[cause], b.cif[cause])


def test_outcome_aliases():
    assert canonical_outcome(True) == "failure"
    assert canonical_outcome(False) == "censored"
    assert canonical_outcome(1) == "failure"
    assert canonical_outcome(0) == "censored"
    assert canonical_outcome("故障") == "failure"
    assert canonical_outcome("在役") == "censored"
    assert canonical_outcome("转出") == "transfer"
    with pytest.raises(ValueError):
        canonical_outcome("maybe")


def test_to_ticks_units_and_dates():
    import datetime as dt
    assert to_ticks(48, "hours") == 48
    assert to_ticks(dt.datetime(1970, 1, 2), "hours") == 24
    assert to_ticks(dt.date(1970, 1, 8), "weeks") == 1
    assert to_ticks("2020-01-02", "days") == (dt.date(2020, 1, 2) - dt.date(1970, 1, 1)).days
    with pytest.raises(ValueError):
        to_ticks(10, "fortnights")
