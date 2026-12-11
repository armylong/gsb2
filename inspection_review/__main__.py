"""Command line interface for the inspection-report review tool.

Examples::

    python -m inspection_review review report.json
    python -m inspection_review review report.jsonl --format json
    python -m inspection_review review report.json --tolerance 0.05 --unit percent
    python -m inspection_review review report.json --reference 5.0 --reference-unit V
    python -m inspection_review demo > demo.json
    python -m inspection_review selfcheck --readings 2000000

Input is streamed when it is JSON Lines, so a multi-million-reading file
is reviewed without loading it.  ``--format text`` (default) prints a
human-readable table; ``--format json`` prints the full machine report.
"""

from __future__ import annotations

import argparse
import json
import sys
from typing import List, Optional, TextIO

from .engine import Review, ReviewBuilder, ReviewError
from .schema import (
    Dataset,
    decode_json_text,
    iter_json_lines,
    parse_dataset,
)


def _read_input(path: Optional[str]) -> Optional[Dataset]:
    if path is None or path == "-":
        text = sys.stdin.read()
    else:
        try:
            with open(path, "r", encoding="utf-8") as handle:
                text = handle.read()
        except OSError as exc:
            raise ReviewError(f"cannot read {path!r}: {exc}") from exc
    return parse_dataset(decode_json_text(text))


def _stream_builder(path: Optional[str], args) -> ReviewBuilder:
    builder = ReviewBuilder(
        confidence=args.confidence,
        reference=args.reference,
        reference_unit=args.reference_unit,
        tolerance=args.tolerance,
        tolerance_unit=args.tolerance_unit,
        display_unit=args.unit,
    )
    if path in (None, "-"):
        builder.load_rows(iter_json_lines(sys.stdin))
    else:
        try:
            handle = open(path, "r", encoding="utf-8")
        except OSError as exc:
            raise ReviewError(f"cannot read {path!r}: {exc}") from exc
        try:
            builder.load_rows(iter_json_lines(handle))
        finally:
            handle.close()
    return builder


def _builder_from_dataset(dataset: Dataset, args) -> ReviewBuilder:
    return ReviewBuilder(
        confidence=args.confidence,
        reference=args.reference if args.reference is not None else dataset.reference,
        reference_unit=args.reference_unit or dataset.reference_unit,
        tolerance=args.tolerance if args.tolerance is not None else dataset.tolerance,
        tolerance_unit=args.tolerance_unit or dataset.tolerance_unit,
        display_unit=args.unit,
    )


def build_review(path: Optional[str], args) -> Review:
    streaming = path is not None and path.endswith((".jsonl", ".ndjson", ".jsonlines"))
    if args.stream:
        streaming = True
    if streaming:
        return _stream_builder(path, args).finalize()
    dataset = _read_input(path)
    if dataset is None:
        raise ReviewError("could not read input")
    builder = _builder_from_dataset(dataset, args)
    builder.load_dataset(dataset)
    return builder.finalize()


# ---------------------------------------------------------------------
# text rendering
# ---------------------------------------------------------------------
def _fmt(value: Optional[float], digits: int = 6) -> str:
    if value is None:
        return "-"
    if value == int(value) and abs(value) < 1e15:
        return str(int(value))
    return f"{value:.{digits}g}"


def render_text(review: Review, out: TextIO) -> None:
    ctx = review.context
    out.write(f"unit: {ctx.display.name} (canonical {ctx.canonical.name})")
    out.write(f"  reference: {_fmt(_disp(ctx, ctx.reference))}")
    if ctx.reference_source == "assumed-zero":
        out.write(" (assumed zero)")
    out.write(
        f"  tolerance: "
        f"{'-' if ctx.tolerance is None else '+/-' + _fmt(_disp_delta(ctx, ctx.tolerance))}"
    )
    out.write(f"  confidence: {ctx.confidence:.0%}")
    out.write(f"  total readings: {review.total_n}")
    out.write("\n\n")

    header = (
        f"{'group':<12} {'n':>10} {'batches':>7} {'mean':>13} {'dev':>12} "
        f"{'sd':>11} {'interval':>26} {'verdict':<14} {'pass':>7}"
    )
    out.write(header + "\n")
    out.write("-" * len(header) + "\n")
    rows = list(review.stations) + [review.global_result]
    for r in rows:
        interval = r.interval
        if interval.low is None:
            iv = f"{interval.method}"
        else:
            iv = (
                f"[{_fmt(_disp(ctx, interval.low))}, "
                f"{_fmt(_disp(ctx, interval.high))}]"
            )
        pass_txt = "-" if r.pass_rate is None else f"{r.pass_rate:.3f}"
        name = "GLOBAL" if r.name == "global" else r.name
        flag = "*" if r.variance_status != "complete" else " "
        out.write(
            f"{name:<12} {r.n:>10} {r.batches:>7} "
            f"{_fmt(_disp(ctx, r.mean)):>13} "
            f"{_fmt(_disp_delta(ctx, r.deviation)):>12} "
            f"{_fmt(_disp_delta(ctx, r.sd)):>11} "
            f"{iv:>26} {r.verdict + flag:<14} {pass_txt:>7}\n"
        )

    out.write("\n")
    for r in rows:
        if r.notes:
            name = "GLOBAL" if r.name == "global" else r.name
            for note in r.notes:
                out.write(f"  [{name}] {note}\n")
        if r.comparison and r.comparison.get("verdict_differs"):
            name = "GLOBAL" if r.name == "global" else r.name
            out.write(
                f"  [{name}] pooling vs per-batch averaging changes the "
                f"verdict: pooled deviation "
                f"{_fmt(_disp_delta(ctx, float(r.comparison['pooled_deviation'])))}, "
                f"mean-of-batch-means "
                f"{_fmt(_disp_delta(ctx, float(r.comparison['equal_batch_deviation'])))}\n"
            )
    for note in review.notes:
        out.write(f"  [report] {note}\n")
    out.write(
        "\nlegend: 'variance' marked '*' means it is not fully known; "
        "verdicts are on the pooled (n-weighted) estimate\n"
    )


def _disp(ctx, value: Optional[float]) -> Optional[float]:
    from .stats import round_significant
    if value is None:
        return None
    return round_significant(ctx.to_display(value), 10)


def _disp_delta(ctx, value: Optional[float]) -> Optional[float]:
    from .stats import round_significant
    if value is None:
        return None
    return round_significant(ctx.to_display(value, delta=True), 10)


# ---------------------------------------------------------------------
# argument parsing
# ---------------------------------------------------------------------
def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="inspection_review",
        description="Local inspection-report review: deviations, intervals, "
                    "pass rates and split/merge- and unit-invariant verdicts.",
    )
    sub = parser.add_subparsers(dest="command")

    review = sub.add_parser("review", help="review a report file")
    review.add_argument("path", nargs="?", help="JSON/JSONL file; '-' or omit for stdin")
    review.add_argument("--format", choices=("text", "json"), default="text")
    review.add_argument("--confidence", type=float, default=0.95)
    review.add_argument("--tolerance", type=float, default=None,
                        help="tolerance magnitude (in --tolerance-unit)")
    review.add_argument("--tolerance-unit", default=None)
    review.add_argument("--reference", type=float, default=None,
                        help="nominal/reference value")
    review.add_argument("--reference-unit", default=None)
    review.add_argument("--unit", default=None,
                        help="unit used in the output (data are converted)")
    review.add_argument("--stream", action="store_true",
                        help="read input as JSON Lines even without a .jsonl name")

    demo = sub.add_parser("demo", help="write a small synthetic report to stdout")
    demo.add_argument("--out", default=None)

    check = sub.add_parser("selfcheck", help="run the built-in reproducibility checks")
    check.add_argument("--readings", type=int, default=200_000)
    return parser


def _run_selfcheck(args) -> int:
    from .selfcheck import run_selfcheck

    return run_selfcheck(args.readings)


def _run_demo(args) -> int:
    from .demo import demo_payload

    text = json.dumps(demo_payload(), indent=2, ensure_ascii=False)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as fh:
            fh.write(text + "\n")
    else:
        sys.stdout.write(text + "\n")
    return 0


def main(argv: Optional[List[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        if args.command == "review":
            review = build_review(args.path, args)
            if args.format == "json":
                json.dump(review.to_dict(), sys.stdout, indent=2, ensure_ascii=False)
                sys.stdout.write("\n")
            else:
                render_text(review, sys.stdout)
            return 0
        if args.command == "demo":
            return _run_demo(args)
        if args.command == "selfcheck":
            return _run_selfcheck(args)
        parser.print_help()
        return 1
    except ReviewError as exc:
        sys.stderr.write(f"error: {exc}\n")
        return 2
    except (LookupError, ValueError) as exc:
        sys.stderr.write(f"error: {exc}\n")
        return 2


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
