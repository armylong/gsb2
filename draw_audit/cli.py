"""命令行接口。

用法示例（在仓库根目录）::

    python3 -m draw_audit.cli audit data/small_case.json
    python3 -m draw_audit.cli audit data/large_case.json \
        --examiner 沈雪 --subject 综合 --observed 22 --out outputs/large_report.json
    python3 -m draw_audit.cli enumerate data/small_case.json --out outputs/small_enum.jsonl
    python3 -m draw_audit.cli compare data/large_case.json \
        --query 沈雪:综合:22 --query 沈雪:综合:20 --query 蒋涛:综合:10
    python3 -m draw_audit.cli verify data/small_case.json
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .engine import audit, compare_queries, compute_distribution
from .enumerate import count_assignments, enumeration_distributions, write_enumeration_jsonl
from .model import CaseFormatError, load_case


def _print_json(obj: dict) -> None:
    json.dump(obj, sys.stdout, ensure_ascii=False, indent=2, sort_keys=False)
    sys.stdout.write("\n")


def _human_summary(result_dict: dict) -> None:
    print("=" * 72)
    print(f"案例 {result_dict['case_id']}  {result_dict.get('title', '')}")
    print(f"核查目标：考官 {result_dict['examiner']} / 科目 {result_dict['subject']}"
          f" / 实测 k={result_dict['observed_count']}")
    print("-" * 72)
    print(f"判定：{result_dict['status']}")
    print(f"说明：{result_dict['status_message']}")
    feas = result_dict["feasibility"]
    print(
        f"约束可行性：{'可行' if feas['feasible'] else '不可行'} "
        f"(人数 {feas['total_people']} / 容量 {feas['total_capacity']} / "
        f"最大流 {feas['max_flow']})"
    )
    if result_dict.get("record_constraint_issues"):
        print(f"记录硬约束问题 {len(result_dict['record_constraint_issues'])} 条：")
        for issue in result_dict["record_constraint_issues"]:
            print(f"  - [{issue['code']}] {issue['message']}")
    dist = result_dict.get("distribution")
    if dist:
        print("-" * 72)
        print(f"精确分布（合法具体分配总数 T = {dist['total_legal_assignments']}，"
              f"DP 峰值状态 {dist['peak_dp_states']}）：")
        print(f"{'k':>4} {'分配数 T_k':>28} {'P(k) 精确分数':>40} {'P(k) 十进制':>24}")
        for row in dist["distribution"]:
            ex = row["probability_exact"]
            frac = f"{ex['numerator']}/{ex['denominator']}"
            dec = row["probability_decimal"]
            if len(dec) > 24:
                dec = dec[:10] + "…" + dec[-12:]
            print(f"{row['k']:>4} {row['assignment_count']:>28,} {frac:>40} {dec:>24}")
        norm = result_dict.get("normalization_check", {})
        print("-" * 72)
        print(f"归一性：ΣP(k) = {norm.get('sum_of_probabilities_exact')}，"
              f"残差 = {norm.get('residual_exact')}，"
              f"全量 DP 总数一致 = {norm.get('totals_match')}")
        tail = result_dict.get("tail")
        if tail:
            ex = tail["tail_probability_exact"]
            print("-" * 72)
            print(
                f"累计尾概率 P(X >= {tail['threshold_k_ge']}) = "
                f"{ex['numerator']}/{ex['denominator']}"
            )
            print(f"  十进制（{result_dict['precision_digits']} 位精度）: "
                  f"{tail['tail_probability_decimal']}")
            print(f"  log10 = {tail['tail_probability_log10']}")
            print(f"  尾部分配数 = {tail['tail_assignment_count']:,}（精确整数，非零即非 0）")
    mem = result_dict.get("memory")
    if mem:
        print("-" * 72)
        print(f"峰值常驻内存约 {mem['peak_rss_mib']} MiB（上限 192 MiB）")
    print("=" * 72)


def _cmd_audit(args: argparse.Namespace) -> int:
    case = load_case(args.case)
    result = audit(
        case,
        examiner=args.examiner,
        subject=args.subject,
        observed_count=args.observed,
        precision=args.precision,
        run_full_check=not args.skip_full_check,
    )
    report = result.to_dict()
    if args.out:
        out = Path(args.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"报告已写入 {out}")
    if args.json:
        _print_json(report)
    else:
        _human_summary(report)
    # 记录不可排或支撑外读数时以非零退出，便于流水线识别（但仍输出报告）。
    return 0 if result.status in ("feasible", "no_observation") else 2


def _cmd_enumerate(args: argparse.Namespace) -> int:
    case = load_case(args.case)
    if args.count_only:
        n = count_assignments(case)
        print(f"{case.case_id}: {n} legal concrete assignments")
        return 0
    n = write_enumeration_jsonl(case, args.out)
    print(f"已写出 {n} 个合法具体分配 -> {args.out}")
    return 0


def _parse_query(text: str) -> tuple[str, str, int]:
    parts = text.split(":")
    if len(parts) != 3:
        raise argparse.ArgumentTypeError("查询格式应为 考官:科目:实测值，例如 沈雪:综合:22")
    ename, sname, m = parts
    try:
        return ename, sname, int(m)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"实测值必须是整数：{m!r}") from exc


def _cmd_compare(args: argparse.Namespace) -> int:
    case = load_case(args.case)
    queries = [_parse_query(q) for q in args.query]
    report = compare_queries(case, queries, precision=args.precision)
    if args.out:
        out = Path(args.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"比较报告已写入 {out}")
    print("精确尾概率比较（同一抽签条件）：")
    for row in report["rows"]:
        ex = row["tail_exact"]
        print(
            f"  {row['label']:<28} T_tail={row['tail_assignment_count']:>12,} "
            f"P={ex['numerator']}/{ex['denominator']} "
            f"≈ {row['tail_decimal'][:18]}… log10={row['tail_log10']}"
        )
    print("尾概率从小到大排序：")
    for i, label in enumerate(report["ranking_tail_ascending"], 1):
        print(f"  {i}. {label}")
    if args.json:
        _print_json(report)
    return 0


def _cmd_verify(args: argparse.Namespace) -> int:
    """单案例自检：可行性 + DP/全量DP归一 + 小案例枚举对拍。"""
    case = load_case(args.case)
    result = audit(case, precision=40)
    report = result.to_dict()
    ok = True
    print(f"[verify] case={case.case_id} N={case.total_people} E={case.n_examiners}")
    print(f"[verify] 约束可行性: {result.feasibility['feasible']} "
          f"({result.feasibility['reason']})")
    if result.distribution is not None:
        dist = result.distribution
        norm_ok = dist.normalization_residual() == 0
        total_ok = result.full_dp_match is True
        print(f"[verify] 分布归一残差=0: {norm_ok}; 目标置后DP总数="
              f"{dist.total} 全量DP总数={result.full_dp_total} 一致: {total_ok}")
        ok = ok and norm_ok and total_ok
        # 小案例（<= 20 人）做逐考生枚举对拍。
        if case.total_people <= 20:
            enum_total, enum_dist = enumeration_distributions(case)
            mismatches = []
            for (i, j), edict in enum_dist.items():
                d = compute_distribution(
                    case, case.examiner_names[i], case.subject_names[j]
                )
                if d.k_counts != edict or d.total != enum_total:
                    mismatches.append((case.examiner_names[i], case.subject_names[j]))
            print(f"[verify] 枚举金标准: 合法分配 {enum_total} 个；"
                  f"全部 {len(enum_dist)} 个单元格分布与 DP 完全一致: {not mismatches}")
            if mismatches:
                ok = False
                print(f"[verify] 不一致单元格: {mismatches}")
        else:
            print("[verify] 人数 > 20，跳过全量枚举（由 tests/ 与小案例覆盖枚举对拍）")
    print(f"[verify] 峰值内存约 {result.peak_rss_bytes / 1048576:.1f} MiB")
    print("[verify] 结果:", "PASS" if ok and result.status in ("feasible", "no_observation") else f"CHECK({result.status})")
    return 0 if ok and result.status in ("feasible", "no_observation") else 2


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="draw_audit.cli",
        description="口试抽签记录精确复核：容量/科目约束下的考官-科目计数分布与尾概率",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_audit = sub.add_parser("audit", help="计算指定考官×科目的精确分布与累计尾概率")
    p_audit.add_argument("case", help="案例 JSON 路径")
    p_audit.add_argument("--examiner", "-e", help="考官名称（默认取 case.query）")
    p_audit.add_argument("--subject", "-s", help="科目名称（默认取 case.query）")
    p_audit.add_argument("--observed", "-m", type=int, help="实测人数（默认取 query/observed 矩阵）")
    p_audit.add_argument("--precision", type=int, default=60, help="十进制/对数精度位数")
    p_audit.add_argument("--out", "-o", help="JSON 报告输出路径")
    p_audit.add_argument("--json", action="store_true", help="向 stdout 输出 JSON 而非中文摘要")
    p_audit.add_argument("--skip-full-check", action="store_true", help="跳过全量 DP 独立总数核对")
    p_audit.set_defaults(func=_cmd_audit)

    p_enum = sub.add_parser("enumerate", help="枚举小规模案例的全部可区分考生合法分配")
    p_enum.add_argument("case")
    p_enum.add_argument("--out", "-o", required=True, help="JSONL 输出路径")
    p_enum.add_argument("--count-only", action="store_true", help="只打印分配总数")
    p_enum.set_defaults(func=_cmd_enumerate)

    p_cmp = sub.add_parser("compare", help="同一条件下多个观测的精确尾概率比较")
    p_cmp.add_argument("case")
    p_cmp.add_argument("--query", "-q", action="append", required=True,
                       help="格式 考官:科目:实测值，可重复")
    p_cmp.add_argument("--precision", type=int, default=60)
    p_cmp.add_argument("--out", "-o")
    p_cmp.add_argument("--json", action="store_true")
    p_cmp.set_defaults(func=_cmd_compare)

    p_verify = sub.add_parser("verify", help="单案例自检（归一/全量DP/枚举对拍）")
    p_verify.add_argument("case")
    p_verify.set_defaults(func=_cmd_verify)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return args.func(args)
    except CaseFormatError as exc:
        print(f"输入错误：{exc}", file=sys.stderr)
        return 1
    except BrokenPipeError:
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
