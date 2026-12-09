"""一键对比运行器: 缺陷版 vs 修复版, 全部统计不变量验收."""

import argparse
import time

from .validators import ALL_CHECKS


def _print_group(results, elapsed):
    group = results[0].group
    print("=" * 100)
    print("检验 %s   (耗时 %.1fs)" % (group, elapsed))
    print("-" * 100)
    for r in results:
        print("  版本    : %s" % r.variant)
        print("  统计量  : %s" % r.statistic)
        print("  p值     : %s" % r.p_value)
        print("  分位数  : %s" % r.quantiles)
        print("  内存    : %s (有界, 与流长无关)" % r.memory)
        print("  判定    : %s" % r.verdict)
        print("-" * 100)


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="流式抽样/草图统计排障实验套件 (缺陷版 vs 修复版)")
    parser.add_argument("--quick", action="store_true",
                        help="快速冒烟模式 (减少重复试验次数, 统计功效降低)")
    args = parser.parse_args(argv)

    print("主种子固定, 全部结果完全可复现%s" % (" [QUICK 模式]" if args.quick else ""))
    t_start = time.time()
    all_results = []
    for fn in ALL_CHECKS:
        t0 = time.time()
        res = fn(quick=args.quick)
        all_results.extend(res)
        _print_group(res, time.time() - t0)

    fixed = [r for r in all_results if r.variant.startswith("修复版")]
    buggy = [r for r in all_results if r.variant.startswith("缺陷版")]
    fixed_pass = sum(r.ok for r in fixed)
    buggy_fail = sum(not r.ok for r in buggy)

    print("=" * 100)
    print("总结 (耗时 %.1fs)" % (time.time() - t_start))
    print("  修复版: %d/%d 项统计不变量验收通过 (要求全部通过)" % (fixed_pass, len(fixed)))
    print("  缺陷版: %d/%d 项被验收器检出不合格 (要求全部被检出)" % (buggy_fail, len(buggy)))
    coherent = fixed_pass == len(fixed) and buggy_fail == len(buggy)
    print("  实验套件自洽性: %s" % ("OK — 缺陷全部复现, 修复全部生效" if coherent
                                 else "异常 — 有检验结果不符合设计预期"))
    return 0 if coherent else 1


if __name__ == "__main__":
    raise SystemExit(main())
