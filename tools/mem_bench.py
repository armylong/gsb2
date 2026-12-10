"""Memory benchmark for the streaming parser.

The capture is generated in a separate child process and written straight to
a file, so the measuring process never holds stream data of its own.  That
process then parses the file and reports:

* ``peak_rss`` growth over the baseline taken just before parsing starts
  (macOS reports ``ru_maxrss`` in bytes, Linux in KiB),
* the peak Python heap from ``tracemalloc`` (buffer plus temporary bytes),
* the parser's largest retained buffer.

Run from the repo root, e.g.::

    python3 tools/mem_bench.py --records 12000000 --budget-mb 32
"""

from __future__ import annotations

import argparse
import json
import os
import resource
import subprocess
import sys
import tempfile
import tracemalloc

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, REPO)


def _peak_rss_bytes() -> int:
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    if sys.platform == "darwin":
        return peak  # bytes
    return peak * 1024  # KiB on Linux


def generate(path: str, records: int, seed: int) -> int:
    code = (
        "import sys; sys.path.insert(0, %r);"
        "from tools.gen_samples import iter_large_bytes;"
        "fh=open(%r,'wb');"
        "total=0\n"
        "for chunk in iter_large_bytes(%d, %d):\n"
        "    fh.write(chunk); total+=len(chunk)\n"
        "fh.close(); print(total)"
    ) % (REPO, path, records, seed)
    out = subprocess.check_output([sys.executable, "-I", "-c", code])
    return int(out.strip())


def measure_parse(path: str, batch: int) -> dict:
    from devicepar.stream import StreamParser

    with open(path, "rb") as fh:
        # warm the parser class before taking the baseline
        pass
    parser = StreamParser()
    base_rss = _peak_rss_bytes()
    tracemalloc.start()
    tracemalloc.reset_peak()
    counts = {"record": 0, "error": 0, "calibration_window": 0}
    with open(path, "rb") as fh:
        while True:
            chunk = fh.read(batch)
            if not chunk:
                break
            for ev in parser.feed(chunk):
                counts[ev["kind"]] = counts.get(ev["kind"], 0) + 1
    for ev in parser.finish():
        counts[ev["kind"]] = counts.get(ev["kind"], 0) + 1
    current, peak_heap = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    peak_rss = _peak_rss_bytes()
    return {
        "file_bytes": os.path.getsize(path),
        "batch": batch,
        "records": counts["record"],
        "errors": counts["error"],
        "windows": counts["calibration_window"],
        "base_rss_bytes": base_rss,
        "peak_rss_bytes": peak_rss,
        "extra_rss_bytes": max(0, peak_rss - base_rss),
        "peak_python_heap_bytes": peak_heap,
        "parser_max_buffer_bytes": parser.max_buffered,
    }


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--records", type=int, default=12_000_000)
    ap.add_argument("--batch", type=int, default=65536)
    ap.add_argument("--seed", type=int, default=2024)
    ap.add_argument("--keep", help="write the capture here instead of a temp file")
    ap.add_argument("--budget-mb", type=float, default=32.0)
    args = ap.parse_args(argv)

    cleanup = False
    if args.keep:
        path = args.keep
    else:
        fd, path = tempfile.mkstemp(prefix="devicepar-", suffix=".cap")
        os.close(fd)
        cleanup = True
    try:
        size = generate(path, args.records, args.seed)
        result = measure_parse(path, args.batch)
    finally:
        if cleanup:
            os.unlink(path)
    result["generated_bytes"] = size
    result["budget_bytes"] = int(args.budget_mb * 1024 * 1024)
    result["within_budget"] = result["extra_rss_bytes"] <= result["budget_bytes"]
    result["heap_within_budget"] = (
        result["peak_python_heap_bytes"] <= result["budget_bytes"]
    )
    result["parser_buffer_within_budget"] = (
        result["parser_max_buffer_bytes"] <= result["budget_bytes"]
    )
    json.dump(result, sys.stdout, indent=2)
    sys.stdout.write("\n")
    return 0 if result["within_budget"] and result["heap_within_budget"] else 1


if __name__ == "__main__":
    sys.exit(main())
