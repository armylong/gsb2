"""Shared fixtures for the test suite."""

from __future__ import annotations

import random

from touledger import Amendment, SessionRecord, Tariff

BASE = 1_700_000_000  # a Sunday in 2023; day = 19675


def sample_tariff(labels=("valley", "peak", "mid")):
    return Tariff(
        [(0, 0.30), (8 * 3600, 0.70), (22 * 3600, 0.45)],
        labels=list(labels),
        tz_offset=0,
    )


def random_sessions(rng: random.Random, count, devices=10, days=20):
    out = []
    for i in range(count):
        start = BASE + rng.randrange(0, days * 86400)
        dur = rng.choice([0, 60, 1800, 3600, 7 * 3600, 25 * 3600, 86400,
                          3 * 86400])
        energy = round(rng.randrange(0, 500_000) / 10_000, 4)
        if dur == 0:
            energy = 0.0
        out.append(SessionRecord(id=i, device=rng.randrange(devices),
                                 start=start, end=start + dur,
                                 energy_kwh=energy))
    return out


def random_amendments(rng: random.Random, count, session_ids, days=20):
    out = []
    for i in range(count):
        sid = rng.choice(session_ids)
        fields = rng.choice([("energy",), ("start", "end"), ("end",),
                             ("energy", "end")])
        kwargs = {}
        if "start" in fields:
            kwargs["start"] = BASE + rng.randrange(0, days * 86400)
        if "end" in fields:
            kwargs["end"] = BASE + rng.randrange(0, days * 86400 + 86400)
        if "energy" in fields:
            kwargs["energy_kwh"] = round(rng.randrange(0, 300_000) / 10_000, 4)
        out.append(Amendment(id=sid, at=rng.randrange(10),
                             seq=rng.randrange(3), fields=fields, **kwargs))
    return out


def device_classes(devices=10):
    return {d: d % 3 for d in range(devices)}
