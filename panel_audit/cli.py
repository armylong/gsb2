"""命令行入口:

python -m panel_audit.cli gen-small --out tmp/small
python -m panel_audit.cli gen-large --out tmp/large
python -m panel_audit.cli audit --roster tmp/small/roster.csv \
    --records tmp/small/records.csv --report tmp/small/report.txt [--json out.json]
"""

from __future__ import annotations

import argparse
import sys

from .generate import generate_large, generate_small
from .ingest import audit_records, read_roster
from .report import render_json, render_text


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="panel_audit",
        description="多检台压痕发现记录的捕获-再捕获 (M_t) 本地复核",
    )
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_sm = sub.add_parser("gen-small", help="生成总数已知的小样")
    p_sm.add_argument("--out", required=True)
    p_sm.add_argument("--seed", type=int, default=20261212)

    p_lg = sub.add_parser("gen-large", help="生成可复现的 300 万行大样")
    p_lg.add_argument("--out", required=True)
    p_lg.add_argument("--seed", type=int, default=20261212)
    p_lg.add_argument("--groups", type=int, default=200)
    p_lg.add_argument("--rows", type=int, default=3_000_000)

    p_au = sub.add_parser("audit", help="读入名册与记录并产出复核报告")
    p_au.add_argument("--roster", required=True)
    p_au.add_argument("--records", required=True)
    p_au.add_argument("--report", required=True, help="文本报告输出路径")
    p_au.add_argument("--json", dest="json_path", default=None, help="可选 JSON 输出")
    p_au.add_argument(
        "--workdir",
        default=None,
        help="外排临时目录 (默认使用系统临时目录)",
    )

    args = parser.parse_args(argv)

    if args.cmd == "gen-small":
        specs = generate_small(args.out, seed=args.seed)
        print(f"小样已生成于 {args.out}, 共 {len(specs)} 个组")
        return 0

    if args.cmd == "gen-large":
        info = generate_large(
            args.out, seed=args.seed, n_groups=args.groups, target_rows=args.rows
        )
        print(
            f"大样已生成于 {args.out}: {info['n_groups']} 组, "
            f"写入 {info['rows_written']} 行 (其中补报 "
            f"{info['rows_written'] - info['unique_rows_written']} 行)"
        )
        return 0

    roster = read_roster(args.roster)
    results, stats = audit_records(args.records, roster, workdir=args.workdir)
    text = render_text(results, stats)
    with open(args.report, "w", encoding="utf-8") as f:
        f.write(text)
    if args.json_path:
        with open(args.json_path, "w", encoding="utf-8") as f:
            f.write(render_json(results, stats))
    sys.stdout.write(text)
    print(f"\n报告已写入 {args.report}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
