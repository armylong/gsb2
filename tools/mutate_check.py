#!/usr/bin/env python3
"""因果冻结的端到端核对（题目要求 2 的第二种现象）：

复制固定小样，只篡改 R-CAUSAL-DEMO 中 seq>=7 的后半段读数，其余记录
与前 7 个采样不动；分别用同一个 pumprisk 二进制跑原始/篡改两份批量，
断言：
  - R-CAUSAL-DEMO 中 seq<7 的风险概率与告警逐位不变；
  - seq>=7 的风险至少有一个发生变化（证明模型确实吃到了后续读数）；
  - 其他记录的结果完全不变。

用法： python3 -I tools/mutate_check.py --binary tmp/pumprisk \
          --input testdata/small/batch.jsonl --params config/model_params.json \
          --workdir tmp/verify
"""
import argparse
import json
import subprocess
import sys
from pathlib import Path

TARGET = "R-CAUSAL-DEMO"
SPLIT_SEQ = 7


def run_batch(binary, params, input_path, output_path):
    proc = subprocess.run(
        [binary, "batch", "--input", str(input_path), "--params", params,
         "--concurrency", "1", "--segment-samples", "4096",
         "--output", str(output_path)],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if proc.returncode != 0:
        print(proc.stderr, file=sys.stderr)
        raise SystemExit(f"批量推断失败: {input_path}")


def load_jsonl(path):
    out = {}
    order = []
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line:
            r = json.loads(line)
            out[r["record_id"]] = r
            order.append(r["record_id"])
    return out, order


def mutate_record(rec):
    """把目标记录 seq>=SPLIT_SEQ 的四个读数改成剧烈掉压值。"""
    for s in rec["samples"]:
        if isinstance(s, list) and s[0] is not None and int(s[0]) >= SPLIT_SEQ:
            s[1], s[2], s[3], s[4] = 0.2000, 0.5500, 70.0, 1300.0
        elif isinstance(s, dict) and int(s.get("seq", -1)) >= SPLIT_SEQ:
            s.update(pin=0.20, pout=0.55, flow=70.0, rpm=1300.0)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--binary", required=True)
    ap.add_argument("--input", required=True)
    ap.add_argument("--params", required=True)
    ap.add_argument("--workdir", required=True)
    args = ap.parse_args()

    wd = Path(args.workdir)
    wd.mkdir(parents=True, exist_ok=True)
    mutated_path = wd / "batch_mutated_tail.jsonl"

    records = [json.loads(line) for line in
               Path(args.input).read_text(encoding="utf-8").splitlines() if line.strip()]
    target_found = False
    for rec in records:
        if rec["record_id"] == TARGET:
            target_found = True
            mutate_record(rec)
    if not target_found:
        raise SystemExit(f"小样中找不到 {TARGET}")
    mutated_path.write_text(
        "\n".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) for r in records) + "\n",
        encoding="utf-8")

    orig_out = wd / "mut_orig.jsonl"
    mut_out = wd / "mut_changed.jsonl"
    run_batch(args.binary, args.params, args.input, orig_out)
    run_batch(args.binary, args.params, mutated_path, mut_out)

    orig, order_o = load_jsonl(orig_out)
    mut, order_m = load_jsonl(mut_out)
    if order_o != order_m:
        raise SystemExit("篡改后记录顺序发生变化")

    problems = []
    # 其他记录必须完全不变。
    for rid in order_o:
        if rid == TARGET:
            continue
        if json.dumps(orig[rid], sort_keys=True) != json.dumps(mut[rid], sort_keys=True):
            problems.append(f"非目标记录 {rid} 的结果被连带改变（状态串记录？）")

    a = {x["seq"]: x for x in orig[TARGET]["risks"]}
    b = {x["seq"]: x for x in mut[TARGET]["risks"]}
    early_changed = 0
    late_changed = 0
    for seq in sorted(a):
        if a[seq]["probability"] != b[seq]["probability"] or a[seq]["alert"] != b[seq]["alert"]:
            if seq < SPLIT_SEQ:
                early_changed += 1
            else:
                late_changed += 1
    if early_changed:
        problems.append(f"前部 seq<{SPLIT_SEQ} 有 {early_changed} 个已算风险被改动（违反因果冻结）")
    if late_changed == 0:
        problems.append("篡改尾部读数后，尾部风险没有任何变化（模型可能未使用读数）")

    print(f"mutate_check {TARGET}: 前部 seq<{SPLIT_SEQ} 变化数={early_changed} "
          f"(必须 0), 尾部 seq>={SPLIT_SEQ} 变化数={late_changed} (必须 >0); "
          f"其余 {len(order_o)-1} 条记录结果逐字节语义不变")
    if problems:
        for p in problems:
            print("FAIL:", p, file=sys.stderr)
        return 1
    print("MUTATE_OK: 后面读数变化不影响前面已经算出的风险，且不串到其他记录")
    return 0


if __name__ == "__main__":
    sys.exit(main())
