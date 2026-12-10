"""Command line interface for the device conversation splitter.

Two subcommands:

``parse``   stream a capture file (or several chunks) and write JSON lines
``verify``  re-read a capture with a randomised chunk plan and confirm the
            event stream is identical to a whole-file read

Run ``python -m devicepar -h`` for details.
"""

from __future__ import annotations

import argparse
import json
import sys

from .stream import StreamParser

# flush the JSONL writer every this many events to bound memory without
# paying a system call per record
_FLUSH_EVERY = 8192


def _jsonable(ev: dict) -> dict:
    return ev


def _batched_reader(path: str, max_bytes: int) -> StreamParser:
    """Yield events incrementally; the file is never fully buffered.

    ``-`` reads the capture from stdin so the tool can sit in a pipeline.
    """
    parser = StreamParser()
    fh = sys.stdin.buffer if path == "-" else open(path, "rb")
    try:
        while True:
            chunk = fh.read(max_bytes)
            if not chunk:
                break
            yield from parser.feed(chunk)
    finally:
        if fh is not sys.stdin.buffer:
            fh.close()
    yield from parser.finish()


def cmd_parse(args: argparse.Namespace) -> int:
    out = open(args.output, "w", encoding="utf-8") if args.output else sys.stdout
    try:
        count = 0
        errors = 0
        for ev in _batched_reader(args.input, args.batch):
            out.write(json.dumps(ev, ensure_ascii=False, sort_keys=True))
            out.write("\n")
            count += 1
            if ev.get("kind") == "error":
                errors += 1
            if count % _FLUSH_EVERY == 0:
                out.flush()
        out.flush()
    finally:
        if out is not sys.stdout:
            out.close()
    if args.summary:
        print(f"{count} events, {errors} unparseable spans", file=sys.stderr)
    return 2 if errors and not args.allow_errors else 0


def cmd_verify(args: argparse.Namespace) -> int:
    from .selfcheck import verify_file

    report = verify_file(args.input, batch=args.batch)
    json.dump(report, sys.stdout, ensure_ascii=False, indent=2, sort_keys=True)
    sys.stdout.write("\n")
    return 0 if report["equivalent"] else 1


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="devicepar",
        description="Split interleaved device conversation records into "
                    "aligned, byte-addressed events.",
    )
    sub = p.add_subparsers(dest="command", required=True)

    sp = sub.add_parser("parse", help="parse a capture into JSON lines")
    sp.add_argument("input")
    sp.add_argument("-o", "--output", help="output JSONL path (default stdout)")
    sp.add_argument("--batch", type=int, default=65536,
                    help="read size in bytes (default 65536)")
    sp.add_argument("--summary", action="store_true")
    sp.add_argument("--allow-errors", action="store_true",
                    help="exit 0 even when unparseable spans were found")
    sp.set_defaults(func=cmd_parse)

    sv = sub.add_parser("verify", help="check chunked parse equals whole read")
    sv.add_argument("input")
    sv.add_argument("--batch", type=int, default=65536)
    sv.set_defaults(func=cmd_verify)
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
