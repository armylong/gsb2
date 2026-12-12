"""Render acceptance/results/REPORT.md from the JSON artifacts."""

from __future__ import annotations

import json
import os
import platform
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
RESULTS = os.path.join(HERE, "results")


def load(name):
    path = os.path.join(RESULTS, name)
    if not os.path.exists(path):
        return None
    with open(path) as fh:
        return json.load(fh)


def main() -> int:
    bench = load("bench-result.json")
    acc = load("acceptance.json")
    if bench is None or acc is None:
        print("missing results; run acceptance/run.sh first", file=sys.stderr)
        return 1
    gen = time.strftime("%Y-%m-%d %H:%M:%S %Z", time.localtime())
    cpu = os.cpu_count()
    lines = []
    add = lines.append

    add("# chainopt · 焊接工序链最低成本比较工具 · 验收报告")
    add("")
    add(f"生成时间：{gen}  ")
    add(f"环境：{platform.system()} / {platform.machine()}，逻辑核数 {cpu}，"
        f"Python {platform.python_version()}  ")
    add("")
    overall = bench["ratio_pass"] and bench["correctness"]["pass"] \
        and acc["pass"] and bench["memory"]["pass"]
    add(f"## 总体结论：**{'全部通过 ✅' if overall else '存在未通过项 ❌'}**")
    add("")
    add("| 要求 | 结论 |")
    add("| --- | --- |")
    add(f"| 4. 300,000 道工序 × 2,000 组交付查询，含 I/O 比 Python 逐条参照快 ≥12× "
        f"| {'✅ PASS' if bench['ratio_pass'] else '❌ FAIL'} "
        f"（{bench['ratio_projected']}×） |")
    add(f"| 1/2. 最低成本与可解释工序链正确，等价选择稳定 | "
        f"{'✅ PASS' if bench['correctness']['pass'] else '❌ FAIL'} |")
    add(f"| 3. 并发/批量与单条结果一致，无解/空链/冲突有明确结果 | "
        f"{'✅ PASS' if acc['determinism']['pass'] and acc['edge_cases']['pass'] else '❌ FAIL'} |")
    add(f"| 5. 额外内存 ≤ 192 MB | "
        f"{'✅ PASS' if bench['memory']['pass'] else '❌ FAIL'} "
        f"（增量 {bench['memory']['incremental_mb']} MB） |")
    add("")
    add("## 1. 性能验收（要求 4）")
    add("")
    add(f"- 规模：**{bench['ops']:,} 道工序**，每题 3 个机台备选，"
        f"{bench['machines']} 台机台，**{bench['queries']:,} 组交付查询**。")
    add(f"- 工作负载 SHA-256：`{bench['workload_digest']}`（种子 {bench['seed']}，可复现）。")
    add(f"- 本机端到端耗时（生成输入 + 建库 + 预热 + 全部 2,000 条查询）："
        f"**{bench['native_total_incl_io_seconds']} s**。")
    add(f"- Python 逐条参照（`tests/ref.py`，每条查询重跑整个 DP、无缓存无并发）"
        f"在 {bench['ref_sample_queries']} 条抽样查询上实测 "
        f"**{bench['ref_seconds_per_query']} s/条**，按同一查询集外推 2,000 条为 "
        f"**{bench['ref_projected_seconds']} s**。")
    add(f"- 比率：**{bench['ratio_projected']}×** ≥ 12×，"
        f"{'通过' if bench['ratio_pass'] else '未通过'}。")
    add("")
    add("> 参照按抽样外推：纯 Python 在 300k 工序上逐条重算 2,000 次需数小时。"
        "两边使用同一 blob、同一查询清单，仅耗时不同；抽样查询覆盖整个批次。")
    add("")
    add("| 指标 | 值 |")
    add("| --- | ---: |")
    add(f"| 引擎批量耗时（不含生成/建库） | {bench['native_batch_seconds']} s |")
    add(f"| 端到端含 I/O | {bench['native_total_incl_io_seconds']} s |")
    add(f"| DP 分组数（按班次相位复用） | {bench['stats']['groups']:,} |")
    add(f"| 处理层数 | {bench['stats']['layers']:,} |")
    add(f"| 单层最大 Pareto 标签数 | {bench['stats']['max_frontier']:,} |")
    add(f"| 答案：OK / 无可行链 | {bench['answers']['ok']:,} / {bench['answers']['no_path']:,} |")
    add("")
    add("## 2. 正确性验收（要求 1、2）")
    add("")
    c = bench["correctness"]
    add(f"- 抽样 {bench['ref_sample_queries']} 条查询与 Python 参照逐字段比对，"
        f"不一致 **{c['reference_mismatches']}** 条。")
    add(f"- 批量结果与单条查询不一致 **{c['batch_vs_single_mismatches']}** 条。")
    add(f"- 不同线程数结果不一致 **{c['thread_count_mismatches']}** 条。")
    add("")
    rc = acc["reference_cross_check"]
    add(f"- 缩小规模（{rc['ops']:,} 道工序 × {rc['queries']} 组查询，等价选择密集）"
        f"下对**全部**查询做参照比对，不一致 **{rc['mismatches']}** 条"
        f"（参照耗时 {rc['reference_seconds']} s）。")
    rt = acc["reference_cross_check_tradeoff"]
    add(f"- 成本/时间权衡场景（快机更贵，{rt['ops']:,} 道工序 × {rt['queries']} 组查询）"
        f"同样全部比对，不一致 **{rt['mismatches']}** 条"
        f"（参照耗时 {rt['reference_seconds']} s）。")
    d = acc["determinism"]
    add(f"- 批量 vs 单条 {d['batch_vs_single_mismatches']} 条 / 线程数 "
        f"{d['thread_count_mismatches']} 条 / 查询次序 {d['query_order_mismatches']} 条 / "
        f"重复调用 {d['repeat_mismatches']} 条不一致。")
    add("")
    add("## 3. 边界与异常结果（要求 3）")
    add("")
    add("| 场景 | 结果 | 结论 |")
    add("| --- | --- | --- |")
    e = acc["edge_cases"]
    add(f"| 空工单（0 道工序） | status=`{e['empty_chain']['status']}`, cost={e['empty_chain']['cost']} "
        f"| {'✅' if e['empty_chain']['pass'] else '❌'} |")
    add(f"| 意图内的依赖冲突 | status=`{e['dependency_conflict']['status']}`, "
        f"reason=`{e['dependency_conflict']['reason']}`, conflict_op="
        f"{e['dependency_conflict']['conflict_op']} "
        f"| {'✅' if e['dependency_conflict']['pass'] else '❌'} |")
    add(f"| 机台全天不可用 | status=`{e['no_usable_option']['status']}`, "
        f"reason=`{e['no_usable_option']['reason']}` "
        f"| {'✅' if e['no_usable_option']['pass'] else '❌'} |")
    add(f"| 停机边缘（刚好卡窗口边界） | 可行→`{e['window_edge']['ok_status']}` "
        f"finish={e['window_edge']['ok_finish']}，越界→`{e['window_edge']['bad_status']}` "
        f"| {'✅' if e['window_edge']['pass'] else '❌'} |")
    add(f"| 超出内存预算的精确解 | status=`{e['resource_limit']['status']}` "
        f"| {'✅' if e['resource_limit']['pass'] else '❌'} |")
    add("")
    ps = acc.get("pareto_stress")
    if ps:
        add("## 3a. Pareto 前沿压测（要求 2/5）")
        add("")
        add(f"- 快机更贵、慢机更便宜且班次窗口更窄：{ps['ops']:,} 道工序、"
            f"{ps['queries']} 组查询，单层前沿最大 **{ps['max_frontier']:,}** 个标签"
            f"（远高于等质量场景的 1 个）。")
        add(f"- 回溯出的工序链按 blob 独立重放，成本/完成时间与查询结果不一致 "
            f"**{ps['replay_mismatches']}** 条（耗时 {ps['elapsed_seconds']} s）。")
        add("")
    add("## 4. 内存验收（要求 5）")
    add("")
    m = bench["memory"]
    am = acc["memory"]
    add("- 独立干净解释器中（仅生成输入、建库、回答全部 2,000 条查询）"
        f"峰值 RSS **{m['peak_rss_mb']} MB**，基线 {m['baseline_rss_mb']} MB，"
        f"额外占用 **{m['incremental_mb']} MB** ≤ 192 MB。")
    add(f"- 正确性验收的同类独立测量：额外占用 **{am['incremental_mb']} MB**，"
        f"OK 答案 {am['ok_answers']:,} 条，耗时 {am['elapsed_seconds']} s"
        f"（含 20 MB 左右的解释器基线，其余为输入 blob 与索引）。")
    add(f"- DP 表峰值：{m['dp_table_bytes']:,} 字节（Pareto 前沿逐层剪枝后极小，"
        f"大部分内存是输入与索引）。")
    add("")
    add("## 5. 复现方式")
    add("")
    add("```sh")
    add("./build.sh                     # 编译 libchainopt")
    add("./run_tests.sh                 # C++/Python 全部测试")
    add("bash acceptance/run.sh         # 完整验收并生成本报告")
    add("```")
    add("")
    add("Python 调用示例见 `README.md`。")
    add("")

    path = os.path.join(RESULTS, "REPORT.md")
    with open(path, "w") as fh:
        fh.write("\n".join(lines))
    print(f"wrote {path}")
    return 0 if overall else 1


if __name__ == "__main__":
    sys.exit(main())
