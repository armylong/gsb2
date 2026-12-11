#!/usr/bin/env python3
"""生成 outputs/ 下的全部复核产物与验证摘要。

运行（仓库根目录）：
    python3 tools/generate_outputs.py

产物：
    outputs/small_report.json          小案例默认核查（丁/英语/3）完整报告
    outputs/large_report.json          大案例默认核查（沈雪/综合/22）完整报告
    outputs/comparison_small.json      小案例多观测精确比较
    outputs/comparison_large.json      大案例多观测精确比较
    outputs/infeasible_reports.json    两个“排不出来”夹具的判定
    outputs/small_enumeration.jsonl    8000 个逐考生区分的合法分配
    outputs/small_crosscheck.json      枚举金标准 vs DP 的全单元格对拍
    outputs/invariance_check.json       列置换/类别改名/同容量交换不变性核查
    outputs/verification_summary.json  上述关键结论与内存/归一证据汇总
"""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from draw_audit.engine import (  # noqa: E402
    audit,
    compare_queries,
    compute_all_subject_distributions,
    peak_rss_bytes,
)
from draw_audit.enumerate import enumeration_distributions, write_enumeration_jsonl  # noqa: E402
from draw_audit.invariance import check_invariance  # noqa: E402
from draw_audit.model import load_case  # noqa: E402

DATA = ROOT / "data"
OUT = ROOT / "outputs"


def dump_json(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {path.relative_to(ROOT)}")


def main() -> int:
    started = time.perf_counter()
    OUT.mkdir(exist_ok=True)

    small = load_case(DATA / "small_case.json")
    large = load_case(DATA / "large_case.json")
    bad_record = load_case(DATA / "infeasible_record.json")
    bad_constraints = load_case(DATA / "infeasible_constraints.json")

    # 1) 两份主报告（audit 内部已做全量 DP 独立总数核对）。
    small_result = audit(small)
    large_result = audit(large)
    dump_json(OUT / "small_report.json", small_result.to_dict())
    dump_json(OUT / "large_report.json", large_result.to_dict())

    # 2) 相同条件下的多观测精确比较。
    small_cmp = compare_queries(small, [tuple(q) for q in small.raw["comparison_queries"]])
    large_cmp = compare_queries(large, [tuple(q) for q in large.raw["comparison_queries"]])
    dump_json(OUT / "comparison_small.json", small_cmp)
    dump_json(OUT / "comparison_large.json", large_cmp)

    # 3) 边界夹具判定。
    infeasible = {
        "infeasible_record": audit(bad_record).to_dict(),
        "infeasible_constraints": audit(bad_constraints).to_dict(),
    }
    dump_json(OUT / "infeasible_reports.json", infeasible)

    # 4) 小案例：逐考生枚举 JSONL + 全单元格对拍。
    enum_path = OUT / "small_enumeration.jsonl"
    n_enum = write_enumeration_jsonl(small, enum_path)
    enum_total, enum_dist = enumeration_distributions(small)
    cross_cells = []
    cross_all_match = True
    for i, e_name in enumerate(small.examiner_names):
        dp_by_s = compute_all_subject_distributions(small, e_name)
        for j, s_name in enumerate(small.subject_names):
            enum_k = enum_dist[(i, j)]
            dp = dp_by_s[j]
            match = dp.k_counts == enum_k and dp.total == enum_total
            cross_all_match = cross_all_match and match
            cross_cells.append(
                {
                    "examiner": e_name,
                    "subject": s_name,
                    "enumeration_distribution": {
                        str(k): v for k, v in sorted(enum_k.items())
                    },
                    "dp_distribution": {
                        str(k): v for k, v in sorted(dp.k_counts.items())
                    },
                    "exact_match": match,
                }
            )
    dump_json(
        OUT / "small_crosscheck.json",
        {
            "case_id": small.case_id,
            "legal_concrete_assignments": enum_total,
            "jsonl_assignment_lines": n_enum,
            "cells_checked": len(cross_cells),
            "all_cells_exact_match": cross_all_match,
            "cells": cross_cells,
        },
    )

    # 5) 置换不变性（两个主案例都查）。
    inv_small = check_invariance(small)
    inv_large = check_invariance(large)
    dump_json(
        OUT / "invariance_check.json",
        {"small-12": inv_small, "large-480": inv_large},
    )

    # 6) 汇总。
    sr = small_result.to_dict()
    lr = large_result.to_dict()
    summary = {
        "tool": "draw-audit",
        "version": "1.0.0",
        "elapsed_seconds_total": round(time.perf_counter() - started, 3),
        "peak_rss_mib_at_end": round(peak_rss_bytes() / 1048576, 2),
        "memory_limit_mib": 192,
        "small_case": {
            "case_id": small.case_id,
            "people": small.total_people,
            "legal_assignments": enum_total,
            "enumeration_crosscheck_all_cells_match": cross_all_match,
            "primary_query": sr["tail"],
            "normalization": sr["normalization_check"],
            "invariance_all_equal": inv_small["all_equal"],
        },
        "large_case": {
            "case_id": large.case_id,
            "people": large.total_people,
            "examiners": large.n_examiners,
            "primary_query": lr["tail"],
            "normalization": lr["normalization_check"],
            "dp_peak_states": lr["distribution"]["peak_dp_states"],
            "dp_seconds": lr["distribution"]["dp_seconds"],
            "invariance_all_equal": inv_large["all_equal"],
        },
        "infeasible_fixtures": {
            "infeasible_record": audit(bad_record).status,
            "infeasible_constraints": audit(bad_constraints).status,
        },
        "all_checks_passed": (
            cross_all_match
            and inv_small["all_equal"]
            and inv_large["all_equal"]
            and sr["normalization_check"]["totals_match"]
            and lr["normalization_check"]["totals_match"]
            and small_result.status == "feasible"
            and large_result.status == "feasible"
        ),
    }
    dump_json(OUT / "verification_summary.json", summary)

    print("\n==== 关键结论 ====")
    print(f"小案例 丁/英语 k>=3 : {sr['tail']['tail_probability_exact']} "
          f"≈ {sr['tail']['tail_probability_decimal'][:20]}")
    print(f"大案例 沈雪/综合 k>=22: {lr['tail']['tail_probability_decimal']} "
          f"log10={lr['tail']['tail_probability_log10'][:12]}")
    print(f"枚举对拍全部单元格一致: {cross_all_match} "
          f"({enum_total} 个分配, {len(cross_cells)} 单元格)")
    print(f"置换不变性: small={inv_small['all_equal']} large={inv_large['all_equal']}")
    print(f"峰值 RSS ≈ {summary['peak_rss_mib_at_end']} MiB (< 192)")
    print(f"ALL CHECKS PASSED: {summary['all_checks_passed']}")
    return 0 if summary["all_checks_passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
