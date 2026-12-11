"""Command line entry point: ``python -m rdreview``."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Sequence

from .estimator import estimate_all
from .records import RecordError, aggregate_paths
from .report import build_report, dumps, render_summary, write_json
from .simulation import DEFAULT_SCENARIOS, run_simulation


def _parse_alias(items: Sequence[str] | None) -> dict[str, str] | None:
    if not items:
        return None
    table: dict[str, str] = {}
    for item in items:
        if "=" not in item:
            raise SystemExit(f"--arm-alias 需要 '标签=A' 或 '标签=B' 形式: {item!r}")
        label, arm = item.split("=", 1)
        arm = arm.strip().upper()
        if arm not in ("A", "B"):
            raise SystemExit(f"--arm-alias 目标必须是 A 或 B: {item!r}")
        table[label.strip()] = arm
        table[label.strip().upper()] = arm
    return table


def _parse_columns(items: Sequence[str] | None) -> dict[str, str] | None:
    if not items:
        return None
    columns = {}
    mapping = {
        "batch": "batch",
        "box": "box",
        "face": "face",
        "packaging": "packaging",
        "reinspected": "reinspected",
    }
    for item in items:
        if "=" not in item:
            raise SystemExit(f"--column 需要 '角色=列名' 形式: {item!r}")
        role, name = item.split("=", 1)
        if role not in mapping:
            raise SystemExit(f"未知列角色 {role!r}; 可用 {sorted(mapping)}")
        mapping[role] = name.strip()
    columns.update(mapping)
    return columns


def _load_manifest(path: str) -> dict:
    with open(path, "r", encoding="utf-8") as handle:
        try:
            return json.load(handle)
        except json.JSONDecodeError as exc:
            raise SystemExit(f"批次清单 {path} 不是合法 JSON: {exc}") from None


def _manifest_paths(manifest: dict, base: Path) -> list[str]:
    entries = manifest.get("files")
    if entries is None and "paths" in manifest:
        entries = [{"path": p} for p in manifest["paths"]]
    if not isinstance(entries, list):
        raise SystemExit("单位清单需要 'files': [{'path': ...}, ...] 或 'paths': [...]")
    paths = []
    for entry in entries:
        if isinstance(entry, str):
            name = entry
        elif isinstance(entry, dict) and "path" in entry:
            name = entry["path"]
        else:
            raise SystemExit(f"清单条目无法识别: {entry!r}")
        candidate = Path(name)
        if not candidate.is_absolute():
            candidate = base / candidate
        paths.append(str(candidate))
    return paths


def _cmd_review(args: argparse.Namespace) -> int:
    aliases = _parse_alias(args.arm_alias)
    columns = _parse_columns(args.column)
    paths: list[str] = list(args.inputs or [])
    if args.manifest:
        manifest_path = Path(args.manifest)
        paths.extend(_manifest_paths(_load_manifest(str(manifest_path)), manifest_path.parent))
    if not paths:
        raise SystemExit("至少需要一个 CSV 输入或 --manifest")

    table, stats = aggregate_paths(
        paths,
        columns=columns,
        arm_aliases=aliases,
        arms=(args.arm_a, args.arm_b),
        workdir=args.workdir,
    )
    results = estimate_all(table, arms=(args.arm_a, args.arm_b), alpha=args.alpha)
    simulation = None
    if args.simulation_report:
        simulation = _load_manifest(args.simulation_report)
    elif args.attach_simulation:
        # Attach a reproducible digest to the report so the interval can be
        # judged together with the calibration evidence; the seed is printed in
        # the digest and re-running ``simulate`` with it reproduces the numbers.
        simulation = run_simulation(
            replicates=args.simulation_replicates,
            seed=args.simulation_seed,
            alpha=args.alpha,
        )
    report = build_report(
        table,
        stats,
        results,
        arms=(args.arm_a, args.arm_b),
        alpha=args.alpha,
        simulation=simulation,
        inputs=paths,
        detail="summary" if args.brief else "batches",
    )
    if args.output:
        write_json(report, args.output)
    print(render_summary(report))
    if args.json_only:
        print(dumps(report))
    return 0


def _cmd_simulate(args: argparse.Namespace) -> int:
    scenarios = DEFAULT_SCENARIOS
    if args.scenario:
        known = {s.name: s for s in DEFAULT_SCENARIOS}
        chosen = []
        for name in args.scenario:
            if name not in known:
                raise SystemExit(
                    f"未知场景 {name!r}; 可用 {sorted(known)}"
                )
            chosen.append(known[name])
        scenarios = tuple(chosen)
    digest = run_simulation(
        scenarios=scenarios,
        replicates=args.replicates,
        seed=args.seed,
        alpha=args.alpha,
    )
    text = json.dumps(digest, ensure_ascii=False, indent=2)
    if args.output:
        Path(args.output).write_text(text, encoding="utf-8")
    print(text)
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m rdreview",
        description="防振包装跌落试验复核：按箱合并重复试验，按生产批推断差值。",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    review = sub.add_parser("review", help="从 CSV 读入记录并输出复核结果")
    review.add_argument("inputs", nargs="*", help="CSV 文件（可多个，任意切分）")
    review.add_argument("--manifest", help="批次清单 JSON（可代替位置参数）")
    review.add_argument("--output", help="把 JSON 报告写到该路径")
    review.add_argument(
        "--brief",
        action="store_true",
        help="只输出批级摘要（不含逐批列表），大输入时显著减小文件与内存",
    )
    review.add_argument("--json-only", action="store_true", help="同时把 JSON 打到 stdout")
    review.add_argument("--workdir", help="临时 SQLite 目录（默认系统临时目录）")
    review.add_argument("--alpha", type=float, default=0.05)
    review.add_argument("--arm-a", default="A")
    review.add_argument("--arm-b", default="B")
    review.add_argument("--arm-alias", action="append", help="额外包装别名，如 '新版=A'")
    review.add_argument("--column", action="append", help="列名映射，如 'batch=生产批号'")
    review.add_argument("--simulation-report", help="附带的模拟摘要 JSON")
    review.add_argument(
        "--attach-simulation",
        action="store_true",
        help="在报告中附上可重现的覆盖模拟摘要",
    )
    review.add_argument(
        "--simulation-replicates",
        type=int,
        default=400,
        help="附带模拟的每场景重复数 (默认 400)",
    )
    review.add_argument(
        "--simulation-seed",
        type=int,
        default=20261212,
        help="附带模拟的随机种子 (默认 20261212)",
    )

    simulate = sub.add_parser("simulate", help="运行可重现的覆盖模拟")
    simulate.add_argument("--replicates", type=int, default=400)
    simulate.add_argument("--seed", type=int, default=20261212)
    simulate.add_argument("--alpha", type=float, default=0.05)
    simulate.add_argument("--scenario", action="append", help="只跑指定场景")
    simulate.add_argument("--output", help="把 JSON 摘要写到该路径")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        if args.command == "review":
            return _cmd_review(args)
        if args.command == "simulate":
            return _cmd_simulate(args)
    except RecordError as exc:
        print(f"输入错误: {exc}", file=sys.stderr)
        return 2
    parser.error("unknown command")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
