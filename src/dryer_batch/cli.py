"""命令行入口:

    PYTHONPATH=src python3 -m dryer_batch.cli test     # 26 项核对
    PYTHONPATH=src python3 -m dryer_batch.cli scale   # 5 万根规模/内存记录
    PYTHONPATH=src python3 -m dryer_batch.cli records  # 生成全部 records/ 证据
    PYTHONPATH=src python3 -m dryer_batch.cli all      # test + records
"""

from __future__ import annotations

import argparse
import sys

from .selftest import run_all


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="dryer_batch", description="纸带烘干线轴序列批训练/推断核对")
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("test", help="运行全部确定性对齐测试")
    p_scale = sub.add_parser("scale", help="5 万根轴规模与 160MiB 内存 benchmark")
    p_scale.add_argument("--record-dir", default="records")
    p_rec = sub.add_parser("records", help="生成 records/ 下全部模拟核对记录")
    p_rec.add_argument("--record-dir", default="records")
    sub.add_parser("all", help="先测试再生成全部记录")
    args = parser.parse_args(argv)

    if args.cmd == "test":
        rep = run_all(verbose=True)
        return 1 if rep.n_fail else 0

    if args.cmd == "scale":
        from .scale import run_scale_suite
        payload = run_scale_suite(args.record_dir)
        g = payload["grouping_A"]
        v = payload["budget_verdict"]
        print(f"[scale] n={payload['n_rollers']} hist={payload['length_histogram']}")
        print(f"[scale] A 周期耗时(含内存追踪) {g['elapsed_total_sec']}s, 分组 {g['num_groups']}, "
              f"监督点 {g['point_count']}, 接收 {g['accepted']}")
        print(f"[scale] 额外峰值(tracemalloc) {v['extra_peak_mib_tracemalloc']} MiB / 160 MiB "
              f"-> {'PASS' if v['pass'] else 'FAIL'}; ru_maxrss {g['ru_maxrss_mib']} MiB(进程总RSS旁证)")
        print(f"[scale] A vs B 参数最大差 {payload['cross_grouping_alignment']['param_max_abs_diff_A_vs_B']:.3e}, "
              f"探针输出差 {payload['cross_grouping_alignment']['probe_output_max_abs_diff']:.3e}")
        print(f"[scale] overall_pass={payload['overall_pass']}; 记录 -> {args.record_dir}/05_scale_50k_memory.json")
        return 0 if payload["overall_pass"] else 1

    if args.cmd == "records":
        from .records import build_records
        summary = build_records(args.record_dir)
        print(summary)
        return 0

    if args.cmd == "all":
        rep = run_all(verbose=True)
        if rep.n_fail:
            return 1
        from .records import build_records
        print(build_records("records"))
        return 0

    return 2


if __name__ == "__main__":
    sys.exit(main())
