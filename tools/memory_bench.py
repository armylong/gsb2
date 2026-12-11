"""Peak-RSS benchmark for the full review pipeline.

Runs the ingestion + estimation path in a child process and reports the peak
resident set size, so the number is not polluted by the parent.  The child also
prints its own ``resource`` peak, and the total must stay under the stated
budget.

Usage::

    python tools/memory_bench.py --records 500000 --budget-mb 192
"""

from __future__ import annotations

import argparse
import json
import os
import resource
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CHILD = r"""
import os
import sys
sys.path.insert(0, {root!r})
import resource
from rdreview.estimator import estimate_all
from rdreview.records import aggregate_paths
from rdreview.report import build_report, render_summary, write_json

table, stats = aggregate_paths([{path!r}])
results = estimate_all(table)
# Same path as the CLI: full per-batch detail, streamed to disk.
report = build_report(table, stats, results, inputs=[{path!r}])
render_summary(report)
write_json(report, {out!r})
print('REPORT_BYTES', os.path.getsize({out!r}))
print('PEAK_KB', resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
"""


def _run_child(path: str, out: str) -> int:
    code = CHILD.format(root=str(ROOT), path=path, out=out)
    proc = subprocess.run(
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        env={**os.environ, "PYTHONHASHSEED": "0"},
    )
    if proc.returncode != 0:
        raise SystemExit(proc.stderr)
    peak = None
    for line in proc.stdout.splitlines():
        if line.startswith("PEAK_KB "):
            peak = int(line.split()[1])
    if peak is None:
        raise SystemExit("child did not report peak memory")
    return peak


def _self_peak_kb() -> int:
    usage = resource.getrusage(resource.RUSAGE_CHILDREN)
    return usage.ru_maxrss


def _peak_kb_to_mb(value: int) -> float:
    """``ru_maxrss`` is bytes on macOS, kibibytes on Linux."""
    if sys.platform == "darwin":
        return value / (1024.0 * 1024.0)
    return value / 1024.0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--records", type=int, default=500_000)
    parser.add_argument("--budget-mb", type=float, default=192.0)
    parser.add_argument("--seed", type=int, default=7)
    parser.add_argument("--keep", help="keep the generated CSV at this path")
    args = parser.parse_args(argv)

    from tools.gen_records import generate

    if args.keep:
        path = args.keep
    else:
        tmp = tempfile.NamedTemporaryFile(suffix=".csv", delete=False)
        tmp.close()
        path = tmp.name
    written = generate(path, args.records, args.seed)
    out_path = tempfile.NamedTemporaryFile(suffix=".json", delete=False)
    out_path.close()
    peak_kb = _run_child(path, out_path.name)
    report_bytes = os.path.getsize(out_path.name)
    os.unlink(out_path.name)
    peak_mb = _peak_kb_to_mb(peak_kb)
    result = {
        "records": written,
        "peak_rss_mb": round(peak_mb, 1),
        "budget_mb": args.budget_mb,
        "within_budget": peak_mb <= args.budget_mb,
        "report_bytes": report_bytes,
        "csv_path": path,
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    if not args.keep:
        try:
            os.unlink(path)
        except FileNotFoundError:
            pass
    return 0 if result["within_budget"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
