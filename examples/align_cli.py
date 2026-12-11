#!/usr/bin/env python3
"""Tiny command line demo for alignfast, usable without any build.

Reads a JSON document from stdin (or --file) shaped like::

    {
      "records": [[time, value, series], ...],
      "gaps": [[series, start, end], ...],
      "max_gap": 0.0,
      "queries": [[time, series], ...],
      "mode": "linear"
    }

and prints one line per query.  ``--reference-only`` forces the pure Python
implementation so the demo also works before the native library is built::

    python examples/align_cli.py --reference-only < examples/sample.json

The output is::

    <index> <time> <series> <value|nan> <source_position> <kind> <reason>
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from alignfast import (AlignIndex, Gap, Mode, KIND_NAMES, REASON_NAMES)  # noqa: E402


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sample", action="store_true",
                        help="run the bundled examples/sample.json instead of stdin")
    parser.add_argument("--file", type=Path, default=None)
    parser.add_argument("--reference-only", action="store_true")
    args = parser.parse_args(argv)

    if args.sample:
        args.file = Path(__file__).resolve().parent / "sample.json"
    source = args.file.open(encoding="utf-8") if args.file else sys.stdin
    document = json.load(source)
    records = document.get("records", [])
    gaps = [Gap(int(sid), float(start), float(end))
            for sid, start, end in document.get("gaps", [])]
    max_gap = float(document.get("max_gap", 0.0))
    queries = document.get("queries", [])
    mode = Mode(document.get("mode", "linear"))

    index = AlignIndex(
        [row[0] for row in records],
        [row[1] for row in records],
        [row[2] for row in records],
        gaps, max_gap, reference=args.reference_only,
    )
    result = index.query([row[0] for row in queries],
                         [row[1] for row in queries], mode)
    print(f"backend={'python-reference' if args.reference_only else 'native'}"
          f" records={len(records)} queries={len(queries)} mode={mode.value}")
    for slot, (time, sid) in enumerate(queries):
        value = result.values[slot]
        presented = "nan" if value != value else f"{value:g}"
        print(f"{slot:4d} t={time:g} s={sid} value={presented} "
              f"pos={result.positions[slot]} "
              f"right={result.right_positions[slot]} "
              f"kind={KIND_NAMES[result.kinds[slot]]} "
              f"reason={REASON_NAMES[result.reasons[slot]]} "
              f"missing={result.missing[slot]}")
    missing_count = sum(result.missing)
    print(f"missing={missing_count} present={len(queries) - missing_count}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
