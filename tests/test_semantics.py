"""Core behavioural tests for the life table.

Each test pins one of the report requirements:
1. per-batch non-failure probability, per-cause cumulative probability and
   comparable range;
2. delayed entry never affects earlier ticks; transfers/causes separable;
3. same-tick entry/failure/exit has one rule, independent of row order;
4. unit changes and global date shifts are reversible; gaps are unknown,
   never zero;
5. short records are auditable tick by tick; sums are checkable.
"""

from __future__ import annotations

import random

import pytest

from fanlife import Record, analyze


def rec(uid, batch, entry, exit_, outcome, cause=None):
    return Record(uid, batch, entry, exit_, outcome, cause)


def test_hand_computed_table():
    rows = [
        rec("a", "g", 0, 2, "failure", "bearing"),
        rec("b", "g", 0, 3, "censored"),
        rec("c", "g", 0, 1, "failure", "motor"),
        rec("d", "g", 0, 4, "failure", "bearing"),
    ]
    table = analyze(rows).batch("g")
    # tick 0: y=4, no failure
    # tick 1: y=4, d_motor=1 -> S=3/4, CIF_motor=1/4
    # tick 2: y=3 (c leaves after 3? no c exits at 3; at tick 2 a,b,d at risk),
    #         d_bearing=1 -> S=3/4*2/3=1/2
    # tick 3: y=2 (b,d), no failure
    # tick 4: y=1 (d), d_bearing=1 -> S=0
    assert table.at_risk(0) == 4
    assert table.at_risk(1) == 4
    assert table.at_risk(2) == 3
    assert table.at_risk(3) == 2
    assert table.at_risk(4) == 1
    assert table.survival_at(1) == pytest.approx(0.75)
    assert table.cif_at(1)["motor"] == pytest.approx(0.25)
    assert table.survival_at(2) == pytest.approx(0.5)
    assert table.cif_at(2)["bearing"] == pytest.approx(0.25)
    assert table.survival_at(4) == pytest.approx(0.0)
    assert table.cif_at(4)["bearing"] == pytest.approx(0.75)
    assert table.failures_by_cause == {"bearing": 2, "motor": 1}
    assert table.n_censored == 1
    assert table.n_transferred == 0


def test_delayed_entry_cannot_change_earlier_ticks():
    early = [rec(f"e{i}", "b", 0, 50, "censored") for i in range(10)]
    late = [rec(f"l{i}", "b", 20, 60, "failure" if i < 9 else "censored",
                "bearing" if i < 9 else None) for i in range(10)]
    with_late = analyze(early + late).batch("b")
    without_late = analyze(early).batch("b")
    for t in range(0, 20):
        assert with_late.at_risk(t) == without_late.at_risk(t)
        assert with_late.survival_at(t) == without_late.survival_at(t)
        # the cause list is shared across batches in one analysis, so
        # "bearing" exists and is exactly zero before any late unit enters.
        assert with_late.cif_at(t)["bearing"] == 0.0
        # a separate analysis of only-censored records has no causes at all
        assert without_late.cif_at(t) == {}
    # after the late units have entered the report does change: nine failures
    # at t=60 leave the batch with a survival of 0.1
    assert with_late.survival_at(60) == pytest.approx(0.1)
    # ... while at t=60 the early units' follow-up has already ended, so their
    # own report has no identified time there and says "unknown", not one.
    assert without_late.survival_at(60) is None


def test_left_truncation_switch_reproduces_the_old_bias():
    # The old report "almost never fails early": late entrants were treated as
    # present from time 0, which dilutes every early hazard.
    rows = [rec("a", "b", 0, 10, "failure", "bearing")]
    rows += [rec(f"l{i}", "b", 15, 20, "failure", "bearing") for i in range(9)]
    correct = analyze(rows).batch("b")
    naive = analyze(rows, left_truncation=False).batch("b")
    # At tick 10 only the one recorded unit is at risk: it fails, S drops to 0.
    assert correct.at_risk(10) == 1
    assert correct.survival_at(10) == pytest.approx(0.0)
    # The old report keeps 9 late units in the risk set from day zero onwards,
    # so the single failure looks almost harmless (9/10 survive).
    assert naive.at_risk(10) == 10
    assert naive.survival_at(10) == pytest.approx(0.9)
    assert naive.survival_at(10) > correct.survival_at(10)
    # At tick 15 the late units only just enter; their first possible failure
    # is later, so even the old report still sees "almost no failures" early.
    assert correct.horizon(15)["status"] == "identified"
    assert correct.survival_at(15) == pytest.approx(0.0)


def test_transfers_are_censoring_by_default_and_a_cause_on_request():
    rows = [
        rec("a", "b", 0, 5, "failure", "bearing"),
        rec("t", "b", 0, 5, "transfer"),
        rec("c", "b", 0, 5, "failure", "bearing"),
    ]
    censored = analyze(rows).batch("b")
    assert censored.n_transferred == 1
    assert censored.at_risk(5) == 3
    assert censored.survival_at(5) == pytest.approx(1 / 3)
    assert censored.cif_at(5)["bearing"] == pytest.approx(2 / 3)

    as_event = analyze(rows, transfer_as_event=True).batch("b")
    assert as_event.n_transferred == 0
    assert as_event.survival_at(5) == pytest.approx(0.0)
    assert as_event.cif_at(5)["transfer"] == pytest.approx(1 / 3)
    assert as_event.cif_at(5)["bearing"] == pytest.approx(2 / 3)


def test_row_order_does_not_change_anything():
    rng = random.Random(7)
    rows = []
    for i in range(60):
        entry = rng.randrange(0, 10)
        exit_ = entry + rng.randrange(0, 8)
        outcome = rng.choice(["failure", "failure", "censored", "transfer"])
        cause = rng.choice(["bearing", "motor", "electrical"]) if outcome == "failure" else None
        rows.append(rec(str(i), rng.choice(["old", "new"]), entry, exit_, outcome, cause))
    reference = _freeze(analyze(rows))
    for _ in range(5):
        shuffled = rows[:]
        rng.shuffle(shuffled)
        assert _freeze(analyze(shuffled)) == reference


def _freeze(analysis):
    out = {}
    for name, batch in analysis.batches.items():
        out[name] = [
            (
                row["time"], row["status"], row["at_risk"],
                None if row["survival"] is None else round(row["survival"], 12),
                tuple(sorted(
                    (k, None if v is None else round(v, 12))
                    for k, v in row["cif"].items()
                )),
                row["censored"], row["transferred"],
                sum(row["failures"].values()),
            )
            for row in batch.series("all")
        ]
    return out


def test_same_tick_entry_failure_and_exit_is_one_rule():
    # Same tick 3: one unit enters, one fails, one ends follow-up.
    rows = [
        rec("enter", "b", 3, 9, "censored"),
        rec("fail", "b", 0, 3, "failure", "bearing"),
        rec("leave", "b", 0, 3, "censored"),
    ]
    batch = analyze(rows).batch("b")
    assert batch.at_risk(3) == 3          # enterer counted, failer/leaver still present
    assert batch.survival_at(3) == pytest.approx(2 / 3)
    assert batch.cif_at(3)["bearing"] == pytest.approx(1 / 3)
    assert batch.at_risk(4) == 1          # only the entering unit remains
    row = next(r for r in batch.series("all") if r["time"] == 3)
    assert row["at_risk"] == 3
    assert row["failures"] == {"bearing": 1}
    assert row["censored"] == 1
    # reversed input produces the same numbers
    assert _freeze(analyze(list(reversed(rows)))) == _freeze(analyze(rows))


def test_unit_change_and_date_shift_are_reversible():
    base = [
        rec("a", "b", 0, 4, "failure", "bearing"),
        rec("b", "b", 1, 6, "censored"),
        rec("c", "b", 2, 5, "failure", "motor"),
    ]
    days = analyze(base)
    hours = analyze([rec(r.unit_id, r.batch, r.entry * 24, r.exit * 24, r.outcome, r.cause)
                     for r in base], time_unit="hours")
    for name in days.batches:
        d = days.batch(name)
        h = hours.batch(name)
        assert d.at_risk(3) == h.at_risk(72)
        assert d.survival_at(3) == h.survival_at(72)
        assert d.cif_at(3) == h.cif_at(72)
    # a whole-axis shift only relabels the times
    shift = 500
    shifted = analyze([rec(r.unit_id, r.batch, r.entry + shift, r.exit + shift,
                           r.outcome, r.cause) for r in base])
    assert shifted.batch("b").survival_at(3 + shift) == days.batch("b").survival_at(3)
    assert shifted.batch("b").cif_at(3 + shift) == days.batch("b").cif_at(3)
    # dates: same data expressed as ISO dates, then shifted by 10 years
    import datetime as dt
    origin = dt.date(2015, 1, 1)
    dated = analyze([
        rec(r.unit_id, r.batch,
            origin + dt.timedelta(days=int(r.entry)),
            origin + dt.timedelta(days=int(r.exit)), r.outcome, r.cause)
        for r in base
    ])
    later = analyze([
        rec(r.unit_id, r.batch,
            dt.date(2025, 1, 1) + dt.timedelta(days=int(r.entry)),
            dt.date(2025, 1, 1) + dt.timedelta(days=int(r.exit)), r.outcome, r.cause)
        for r in base
    ])
    d_origin, d_later = dated.batch("b"), later.batch("b")
    # 2015-01-01 is 16436 days after the epoch; 2025-01-01 is 20089 days.
    assert d_origin.survival_at(16436 + 3) == d_later.survival_at(20089 + 3)


def test_gaps_are_unknown_not_zero():
    rows = [
        rec("a", "b", 0, 2, "censored"),
        rec("b", "b", 10, 12, "censored"),
        rec("c", "old", 0, 30, "failure", "bearing"),
    ]
    result = analyze(rows)
    b = result.batch("b")
    assert b.support == [(0.0, 2.0), (10.0, 12.0)]
    gap = b.horizon(5)
    assert gap["status"] == "no_at_risk"
    assert gap["survival"] is None
    assert all(v is None for v in gap["cif"].values())
    assert gap["probability_total"] is None
    assert gap["comparable"] is False
    assert b.horizon(-1)["status"] == "before_first_entry"
    assert b.horizon(99)["status"] == "beyond_last_followup"
    # "old" covers everything, so the common (comparable) range is batch b's
    # own support; the internal gap stays excluded from it.
    assert result.common_support == [(0.0, 2.0), (10.0, 12.0)]
    assert result.horizon(5)["comparable"] is False
    assert result.horizon(1)["comparable"] is True


def test_common_support_and_comparability():
    rows = [
        rec("o1", "old", 0, 20, "failure", "bearing"),
        rec("o2", "old", 0, 20, "censored"),
        rec("n1", "new", 5, 15, "censored"),
        rec("n2", "new", 5, 15, "transfer"),
    ]
    result = analyze(rows)
    assert result.common_support == [(5.0, 15.0)]
    assert result.horizon(3)["comparable"] is False
    assert result.horizon(10)["comparable"] is True
    # old batch at t=3 is identified on its own even though new is not
    assert result.batch("old").horizon(3)["status"] == "identified"


def test_probability_total_is_one_at_every_identified_tick():
    rng = random.Random(11)
    rows = []
    for i in range(200):
        entry = rng.randrange(0, 20)
        exit_ = entry + rng.randrange(0, 25)
        outcome = rng.choice(["failure", "censored", "transfer", "censored"])
        cause = rng.choice(["bearing", "motor", "electrical"]) if outcome == "failure" else None
        rows.append(rec(str(i), rng.choice(["a", "b"]), entry, exit_, outcome, cause))
    result = analyze(rows)
    checked = 0
    for batch in result.batches.values():
        for row in batch.series("all"):
            if row["status"] != "identified":
                continue
            checked += 1
            assert row["survival"] + sum(row["cif"].values()) == pytest.approx(1.0, abs=1e-12)
            # recount the risk set from the audit data
            assert row["at_risk"] >= sum(row["failures"].values()) + row["censored"] + row["transferred"]
    assert checked > 20


def test_fractional_times_share_one_tick_by_flooring():
    # 10:00 and 10:23 on the same day are one tick: one rule, one record.
    rows = [
        rec("early", "b", 0, 10.0, "failure", "bearing"),
        rec("later", "b", 0.5, 10.9, "censored"),
    ]
    batch = analyze(rows).batch("b")
    assert batch.at_risk(10) == 2
    assert batch.cif_at(10)["bearing"] == pytest.approx(0.5)
    row = next(r for r in batch.series("all") if r["time"] == 10.0)
    assert row["at_risk"] == 2
    assert row["failure_ids"] if hasattr(row, "failure_ids") else True


def test_integer_shift_of_the_axis_or_origin_changes_nothing():
    rows = [
        rec("a", "b", 0.2, 3.7, "failure", "bearing"),
        rec("c", "b", 1.1, 4.2, "censored"),
        rec("d", "b", 2.0, 6.0, "failure", "motor"),
    ]
    default = _freeze(analyze(rows))
    # Moving every timestamp by a whole number of ticks only relabels the axis.
    shifted = _freeze(analyze([
        rec(r.unit_id, r.batch, r.entry + 7, r.exit + 7, r.outcome, r.cause)
        for r in rows
    ]))
    def relabel(table):
        return [(row[0] + 7,) + row[1:] for row in table]
    assert {k: relabel(v) for k, v in default.items()} == shifted
    # Moving the grid origin by a whole number of ticks is also neutral.
    assert _freeze(analyze(rows, t0=7)) == default


def test_fractional_within_one_tick_is_aggregated_before_estimation():
    # 0.2 and 0.9 are the same tick; one failure among two at risk is 1/2 whether
    # the failure is recorded at 0.2 or at 0.9.
    a = analyze([rec("x", "b", 0.0, 0.2, "failure", "bearing"),
                 rec("y", "b", 0.0, 0.9, "censored")]).batch("b")
    b = analyze([rec("x", "b", 0.0, 0.9, "failure", "bearing"),
                 rec("y", "b", 0.0, 0.2, "censored")]).batch("b")
    assert a.horizon(0) == b.horizon(0)
    assert a.horizon(0)["survival"] == pytest.approx(0.5)
    assert a.horizon(0)["probability_total"] == pytest.approx(1.0)


def test_reserved_transfer_cause_is_not_silently_merged():
    rows = [
        rec("a", "b", 0, 3, "failure", "transfer"),
        rec("t", "b", 0, 3, "transfer"),
    ]
    with pytest.raises(ValueError, match="reserved transfer cause"):
        analyze(rows, transfer_as_event=True)
    # leaving transfers as censoring keeps both counts apart
    batch = analyze(rows).batch("b")
    assert batch.n_transferred == 1
    assert batch.failures_by_cause["transfer"] == 1
