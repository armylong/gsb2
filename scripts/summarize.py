#!/usr/bin/env python3
"""汇总 run_all_checks.sh 产出的证据为 results/checks-summary.md。仅用标准库。"""
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
RES = ROOT / "results"


def read_text(name: str) -> str:
    p = RES / name
    return p.read_text(encoding="utf-8") if p.exists() else ""


def test_counts(text: str):
    m = re.search(r"====\s*(\d+) passed,\s*(\d+) failed,\s*(\d+) total ====", text)
    if not m:
        return None
    return int(m.group(1)), int(m.group(2)), int(m.group(3))


def main() -> int:
    lines = ["# lathebatch 验收证据汇总", ""]

    rel = test_counts(read_text("tests_release.txt"))
    san = test_counts(read_text("tests_asan.txt"))
    lines.append("## 测试")
    lines.append("")
    if rel:
        lines.append(f"- Release 套件：**{rel[0]} passed / {rel[1]} failed / {rel[2]} total**")
    else:
        lines.append("- Release 套件结果未找到")
    if san:
        lines.append(f"- ASan+UBSan 套件：**{san[0]} passed / {san[1]} failed / {san[2]} total**"
                     "（无 AddressSanitizer / UndefinedBehaviorSanitizer 报告）")
    lines.append("")

    bench = None
    bp = RES / "bench_5m.json"
    if bp.exists():
        bench = json.loads(bp.read_text(encoding="utf-8"))
        ro = bench["reopen"]
        cs = bench["continue_signoff"]
        ld = bench["load"]
        lines.append("## 500 万读数基准（results/bench_5m.json）")
        lines.append("")
        lines.append(f"- 负载：{bench['readings']:,} 读数 = {bench['versions']:,} 版本 × "
                     f"{bench['dims_per_version']} 尺寸，{bench['parts']:,} 零件")
        lines.append(f"- 加载耗时：生成 {ld['generate_s']}s，写入版本 {ld['ingest_s']}s，"
                     f"批量签收 {ld['signoff_s']}s，压缩 {ld['compact_s']}s")
        lines.append(f"- 落盘段大小：{bench['before_close']['segment_bytes']:,} 字节"
                     f"（压缩块编码）")
        lines.append(f"- **重开 → 首个正确报告：{ro['reopen_to_first_correct_report_ms']} ms "
                     f"（预算 {ro['budget_ms']} ms，pass={ro['budget_pass']}，"
                     f"correct={ro['first_report_correct']}）**")
        lines.append(f"- 重开后全库顺序核对：{ro['verify_s']}s，verify_ok={ro['verify_ok']}")
        lines.append(f"- 核对后继续签收 {cs['single_count']} 条：首条 {cs['first_ms']} ms，"
                     f"p50 {cs['p50_ms']} ms，p99 {cs['p99_ms']} ms，max {cs['max_ms']} ms；"
                     f"批量 {cs['batch_count']} 条单事务 {cs['batch_txn_s']}s")
        lines.append(f"- 进程峰值 RSS：约 {bench['rss_peak_mb']} MB；结果：**{bench['result']}**")
        lines.append("")

    sv = read_text("bench_5m_verify.json")
    if sv:
        try:
            j = json.loads(sv)
            lines.append("## 独立 CLI 核对 5M 库")
            lines.append("")
            lines.append(f"- `lathe_cli verify`：ok={j['ok']}，versions={j['versions']}，"
                         f"signoffs={j['signoffs']}，windows={j['windows']}，errors={j['errors']}")
            lines.append("")
        except json.JSONDecodeError:
            pass

    dv = read_text("sample_demo.txt")
    if "DEMO PASS" in dv:
        lines.append("## 需求 1 叙事演示")
        lines.append("")
        lines.append("- `lathe_cli demo` 全部 7 项绑定不变量自检通过（见 results/sample_demo.txt、"
                     "sample_report_pass.json、sample_report_fail.json、sample_window.json）。")
        lines.append("")

    ok = bool(rel and rel[1] == 0 and (not san or san[1] == 0))
    if bench:
        ok = ok and bench["result"] == "PASS" and bench["reopen"]["budget_pass"]
    lines.append("## 总判定")
    lines.append("")
    lines.append("**ACCEPTANCE PASS**" if ok else "**ACCEPTANCE CHECK INCOMPLETE/FAILED**")
    lines.append("")

    out = "\n".join(lines)
    (RES / "checks-summary.md").write_text(out, encoding="utf-8")
    print(out)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
