"""Command line entry point: ``python -m fanlife ...``."""

from __future__ import annotations

import argparse
import json
import math
import sys
from typing import Any

from .core import CONVENTIONS, analyze, to_ticks
from .report import to_dict, write_json, write_series_csv


def _parse_time(text: str) -> Any:
    text = text.strip()
    try:
        return float(text)
    except ValueError:
        return text  # date / datetime handled by to_ticks


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="fanlife",
        description=(
            "Left-truncated, right-censored competing-risks life table for "
            "ventilation-fan batches."
        ),
    )
    parser.add_argument("records", help="CSV, JSONL or JSON input file")
    parser.add_argument("-o", "--output", help="write the JSON summary here")
    parser.add_argument(
        "--series", help="write the per-tick table as CSV to this path"
    )
    parser.add_argument(
        "--ticks", choices=("events", "exits", "all"), default="events",
        help="which ticks the series table should contain (default: events)",
    )
    parser.add_argument(
        "--time-unit", default="days",
        help="seconds/minutes/hours/days/weeks (default: days)",
    )
    parser.add_argument(
        "--t0", type=_parse_time, default=0.0,
        help=(
            "origin of the global tick grid (default 0.0); ticks are "
            "floor(value - t0).  Global only: it must not depend on rows."
        ),
    )
    parser.add_argument(
        "--transfer-as-event", action="store_true",
        help="count transfers as their own competing cause instead of censoring",
    )
    parser.add_argument(
        "--no-left-truncation", action="store_true",
        help="reproduce the old report that ignores delayed entry (diagnostic)",
    )
    parser.add_argument(
        "--at", nargs="*", type=_parse_time, default=[],
        help="times at which to report survival / cumulative incidence",
    )
    parser.add_argument(
        "--keep-ids", action="store_true",
        help="retain unit ids for auditing (small inputs only)",
    )
    parser.add_argument(
        "--max-units-for-ids", type=int, default=10_000,
        help="refuse --keep-ids above this number of units (default: 10000)",
    )
    parser.add_argument(
        "--conventions", action="store_true", help="print the conventions and exit"
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.conventions:
        print(json.dumps(CONVENTIONS, ensure_ascii=False, indent=2))
        return 0

    origin = to_ticks(args.t0, args.time_unit)
    analysis = analyze(
        args.records,
        time_unit=args.time_unit,
        t0=origin,
        transfer_as_event=args.transfer_as_event,
        left_truncation=not args.no_left_truncation,
        keep_ids=args.keep_ids,
        max_units_for_ids=args.max_units_for_ids,
    )
    at = [to_ticks(t, analysis.time_unit) for t in args.at]
    at = [math.floor(t - origin) + origin for t in at]

    if args.output:
        write_json(analysis, args.output, at=at)
    else:
        print(json.dumps(to_dict(analysis, at=at), ensure_ascii=False, indent=2))

    if args.series:
        write_series_csv(analysis, args.series, ticks=args.ticks)
    return 0


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
