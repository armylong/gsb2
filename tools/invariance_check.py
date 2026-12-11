"""Check that results are invariant to input order, labels and file splitting.

Takes one or more CSVs, then:

1. reads them all at once;
2. reads them in reverse file order;
3. splits every file at a fixed number of row chunks, in two different orders;
4. relabels batches and boxes deterministically and re-reads.

Every variant must produce the same estimate and interval to within the
tolerance (exact rational arithmetic means the tolerance is only for float
rounding at the last digit).

Usage::

    python tools/invariance_check.py data.csv [more.csv ...] --tolerance 1e-9
"""

from __future__ import annotations

import argparse
import csv
import json
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from rdreview.estimator import estimate_all  # noqa: E402
from rdreview.records import aggregate_paths  # noqa: E402


def _read_rows(path: str) -> list[dict]:
    with open(path, "r", encoding="utf-8-sig", newline="") as handle:
        return list(csv.DictReader(handle))


def _write_rows(path: Path, rows: list[dict]) -> None:
    with open(path, "w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(
            handle, fieldnames=["batch", "box", "face", "packaging", "reinspected"]
        )
        writer.writeheader()
        writer.writerows(rows)


def _signature(paths: list[str]) -> dict:
    table, _stats = aggregate_paths(paths)
    results = estimate_all(table)
    return {
        endpoint: {
            "estimate": result.estimate,
            "ci_low": result.ci_low,
            "ci_high": result.ci_high,
            "k": result.k_paired_batches,
        }
        for endpoint, result in results.items()
    }


def _compare(label: str, baseline: dict, candidate: dict, tol: float) -> dict:
    deltas = []
    ok = True
    for endpoint in baseline:
        a = baseline[endpoint]
        b = candidate[endpoint]
        if a["k"] != b["k"]:
            ok = False
            deltas.append({"endpoint": endpoint, "field": "k", "delta": a["k"] - b["k"]})
        for field in ("estimate", "ci_low", "ci_high"):
            av, bv = a[field], b[field]
            if av is None or bv is None:
                if av is not bv:
                    ok = False
                continue
            delta = abs(av - bv)
            deltas.append({"endpoint": endpoint, "field": field, "delta": delta})
            if delta > tol:
                ok = False
    return {"variant": label, "consistent": ok, "deltas": deltas}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("inputs", nargs="+")
    parser.add_argument("--tolerance", type=float, default=1e-9)
    parser.add_argument("--chunks", type=int, default=5)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)

    baseline = _signature(args.inputs)
    checks = []

    checks.append(
        _compare("文件逆序", baseline, _signature(list(reversed(args.inputs))), args.tolerance)
    )

    with tempfile.TemporaryDirectory() as tmp:
        tmpdir = Path(tmp)
        # split each input into --chunks row slices, then two different file orders
        splits: list[Path] = []
        for index, path in enumerate(args.inputs):
            rows = _read_rows(path)
            size = max(1, len(rows) // args.chunks + 1)
            for chunk_index in range(0, len(rows), size):
                chunk_path = tmpdir / f"split-{index:02d}-{chunk_index // size:04d}.csv"
                _write_rows(chunk_path, rows[chunk_index : chunk_index + size])
                splits.append(chunk_path)
        checks.append(
            _compare(
                f"按 {args.chunks} 段切分顺序读取",
                baseline,
                _signature([str(path) for path in splits]),
                args.tolerance,
            )
        )
        checks.append(
            _compare(
                f"按 {args.chunks} 段切分逆序读取",
                baseline,
                _signature([str(path) for path in reversed(splits)]),
                args.tolerance,
            )
        )

        # deterministic relabelling of batches and boxes
        rows = []
        for path in args.inputs:
            rows.extend(_read_rows(path))
        batch_map = {}
        box_map = {}
        for row in rows:
            row["batch"] = batch_map.setdefault(row["batch"], f"LOT-{len(batch_map):05d}")
            key = (row["batch"], row["box"])
            row["box"] = box_map.setdefault(key, f"UNIT-{len(box_map):06d}")
        renamed = tmpdir / "renamed.csv"
        _write_rows(renamed, rows)
        checks.append(_compare("箱号/批号重命名", baseline, _signature([str(renamed)]), args.tolerance))

    payload = {
        "inputs": list(args.inputs),
        "tolerance": args.tolerance,
        "baseline": baseline,
        "variants": checks,
        "all_consistent": all(check["consistent"] for check in checks),
    }
    if args.json:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        print(f"基准: {json.dumps(baseline, ensure_ascii=False)}")
        for check in checks:
            worst = max(
                (item["delta"] for item in check["deltas"] if isinstance(item["delta"], float)),
                default=0.0,
            )
            status = "一致" if check["consistent"] else "不一致"
            print(f"{check['variant']}: {status} (最大偏差 {worst:.3e})")
    return 0 if payload["all_consistent"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
