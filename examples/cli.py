"""Minimal command-line example: read a JSON feed, print a report.

    python3 examples/cli.py --sample
    python3 examples/cli.py feed.json --tariff peak.json

The feed is JSON with a ``sessions`` list and an optional ``amendments`` list::

    {
      "tariff": {"segments": [[0, 0.30], [28800, 0.70], [79200, 0.45]],
                 "labels": ["valley", "peak", "mid"], "tz_offset": 28800},
      "devices": {"101": 0, "102": 1},
      "default_class": 2,
      "sessions": [
        {"id": 1, "device": 101, "start": 1799990000, "end": 1800003600,
         "energy_kwh": 36.0}
      ],
      "amendments": [
        {"id": 1, "at": 1799995000, "seq": 0, "fields": ["energy"],
         "energy_kwh": 38.5}
      ]
    }
"""

from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from touledger import Amendment, Ledger, SessionRecord, Tariff  # noqa: E402


def load(path):
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def build(feed):
    tariff = Tariff([tuple(p) for p in feed["tariff"]["segments"]],
                    labels=feed["tariff"].get("labels"),
                    tz_offset=feed["tariff"].get("tz_offset", 0))
    devices = {int(k): int(v) for k, v in feed.get("devices", {}).items()}
    ledger = Ledger(tariff, device_classes=devices,
                    default_class=feed.get("default_class"))
    ledger.ingest([SessionRecord(id=int(s["id"]), device=int(s["device"]),
                                 start=int(s["start"]), end=int(s["end"]),
                                 energy_kwh=s["energy_kwh"])
                   for s in feed.get("sessions", [])])
    ledger.amend([Amendment(id=int(a["id"]), at=int(a["at"]),
                            seq=int(a.get("seq", 0)),
                            fields=tuple(a["fields"]),
                            start=a.get("start"), end=a.get("end"),
                            energy_kwh=a.get("energy_kwh"))
                  for a in feed.get("amendments", [])])
    return tariff, ledger


def print_report(tariff, ledger):
    report = ledger.report()
    print(f"{'class':>6} {'segment':>8} {'kWh':>12} {'amount':>12} "
          f"{'cents':>10} {'sessions':>8}")
    for row in report.rows:
        print(f"{row.cls:>6} {tariff.label(row.seg):>8} {row.kwh:>12} "
              f"{row.amount:>12} {row.amount_cents:>10} {row.session_count:>8}")
    print(f"{'total':>6} {'':>8} {report.total_kwh:>12} "
          f"{report.total_amount:>12} {report.total_amount_cents:>10} "
          f"{report.session_count:>8}")
    print(f"rounding residual: {report.rounding_au} au "
          f"({report.rounding_au / 1e8:.8f} currency)")


SAMPLE = {
    "tariff": {"segments": [[0, 0.30], [8 * 3600, 0.70], [22 * 3600, 0.45]],
               "labels": ["valley", "peak", "mid"], "tz_offset": 8 * 3600},
    "devices": {"101": 0, "102": 1},
    "default_class": 2,
    "sessions": [
        {"id": 1, "device": 101, "start": 1799976000, "end": 1800003600,
         "energy_kwh": 36.0},
        {"id": 2, "device": 102, "start": 1800000000, "end": 1800007200,
         "energy_kwh": 7.2},
        {"id": 3, "device": 101, "start": 1799990000, "end": 1800003600,
         "energy_kwh": 11.0},
    ],
    "amendments": [
        {"id": 1, "at": 1800004000, "seq": 0, "fields": ["energy"],
         "energy_kwh": 38.5},
        {"id": 3, "at": 1800005000, "seq": 1, "fields": ["start"],
         "start": 1799979600},
    ],
}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("feed", nargs="?", help="JSON feed path")
    parser.add_argument("--sample", action="store_true", help="use the built-in sample")
    parser.add_argument("--json", help="also write the report as JSON here")
    args = parser.parse_args(argv)

    if args.sample or not args.feed:
        feed = SAMPLE
    else:
        feed = load(args.feed)

    tariff, ledger = build(feed)
    print_report(tariff, ledger)
    if args.json:
        report = ledger.report()
        with open(args.json, "w", encoding="utf-8") as fh:
            json.dump([r.as_dict() for r in report.rows], fh, indent=2)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
