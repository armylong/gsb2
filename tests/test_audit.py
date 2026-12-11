"""Short-record audit: every reported count can be traced to unit ids."""

from __future__ import annotations

import pytest

from fanlife import Record, analyze
from fanlife.report import to_dict, write_series_csv


def _records():
    return [
        Record("a", "old", 0, 2, "failure", "bearing"),
        Record("b", "old", 0, 4, "censored"),
        Record("c", "old", 0, 3, "failure", "motor"),
        Record("d", "new", 1, 3, "censored"),
        Record("e", "new", 2, 4, "failure", "bearing"),
        Record("f", "new", 2, 4, "transfer"),
    ]


def test_series_rows_are_exactly_auditable():
    rows = _records()
    result = analyze(rows, keep_ids=True)
    for name, batch in result.batches.items():
        member = [r for r in rows if r.batch == name]
        for row in batch.series("all"):
            t = row["time"]
            expected_risk = {r.unit_id for r in member if r.entry <= t <= r.exit}
            assert row["at_risk"] == len(expected_risk)
            assert set(row["at_risk_ids"]) == expected_risk

            expected_failures = {
                cause: {r.unit_id for r in member
                        if r.exit == t and r.outcome == "failure" and r.cause == cause}
                for cause in result.causes
            }
            assert {k: set(v) for k, v in row["failure_ids"].items()} == expected_failures
            assert {r.unit_id for r in member
                    if r.exit == t and r.outcome == "failure"} == {
                uid for ids in row["failure_ids"].values() for uid in ids
            }
            assert set(row["censored_ids"]) == {
                r.unit_id for r in member if r.exit == t and r.outcome == "censored"
            }
            assert set(row["transferred_ids"]) == {
                r.unit_id for r in member if r.exit == t and r.outcome == "transfer"
            }


def test_keep_ids_is_refused_above_the_limit():
    many = [Record(str(i), "b", 0, i, "censored") for i in range(50)]
    with pytest.raises(ValueError, match="keep_ids"):
        analyze(many, keep_ids=True, max_units_for_ids=10)
    okay = analyze(many, keep_ids=True, max_units_for_ids=50)
    assert len(next(iter(okay.batches.values())).ids) == 50


def test_json_report_and_csv_series(tmp_path):
    result = analyze(_records())
    payload = to_dict(result, at=[0, 2, 3])
    assert set(payload) >= {"conventions", "batches", "common_support", "causes"}
    old = next(b for b in payload["batches"] if b["name"] == "old")
    at2 = next(a for a in old["at_times"] if a["time"] == 2)
    assert at2["status"] == "identified"
    assert at2["survival"] == pytest.approx(2 / 3)
    assert at2["probability_total"] == pytest.approx(1.0)

    path = tmp_path / "series.csv"
    write_series_csv(result, str(path), ticks="all")
    text = path.read_text(encoding="utf-8")
    header = text.splitlines()[0].split(",")
    assert "cif_bearing" in header and "at_risk" in header
    assert len(text.splitlines()) > 5


def test_empty_and_degenerate_inputs():
    assert analyze([]).n_units == 0
    one = analyze([Record("x", "b", 5, 5, "censored")]).batch("b")
    assert one.support == [(5.0, 5.0)]
    assert one.horizon(5)["survival"] == 1.0
    assert one.horizon(5)["probability_total"] == 1.0
    with pytest.raises(ValueError):
        analyze([Record("x", "b", 6, 5, "censored")])


def test_bundled_example_reproduces_the_documented_numbers():
    from pathlib import Path

    example = Path(__file__).resolve().parent.parent / "examples" / "fans.csv"
    result = analyze(str(example))
    old = result.batch("old")
    new = result.batch("new")
    assert old.n_units == new.n_units == 40
    assert old.failures_by_cause["bearing"] + old.failures_by_cause["motor"] == 11
    assert new.n_transferred == 9
    # The two batches only share a comparable range from 280 to 817 days.
    assert result.common_support == [(280.0, 817.0)]
    # In the old (naive) report the new batch looks failure-free before it was
    # recorded; the corrected report says "unknown" there.
    naive = analyze(str(example), left_truncation=False)
    assert naive.batch("new").survival_at(150) == pytest.approx(1.0)
    assert result.batch("new").survival_at(150) is None
    # Once both batches are observable, the new batch is not more reliable:
    # it has a substantially lower non-failure probability at 730 days.
    assert result.batch("new").survival_at(730) < result.batch("old").survival_at(730)
    # Transfers can be separated out as their own competing cause.
    as_event = analyze(str(example), transfer_as_event=True)
    assert as_event.batch("new").cif_at(730)["transfer"] == pytest.approx(0.1787037, abs=1e-6)
    assert as_event.batch("new").n_transferred == 0
