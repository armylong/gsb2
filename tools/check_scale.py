#!/usr/bin/env python3
"""规模结果结构核对：流式比对输入 JSONL 与输出 JSONL。

验证：
  - 输出记录数 == 输入记录数，且 record_id 顺序完全一致；
  - 每条输出的风险数 == 输入有效采样数；
  - 输出 seq 序列与输入有效采样 seq 序列逐一相同且严格递增；
  - 风险总数等于 --expected-valid（默认 3_000_000）。

用法： python3 -I tools/check_scale.py --input tmp/scale/batch.jsonl \
           --output tmp/scale/out_c8.jsonl [--expected-valid 3000000]
"""
import argparse
import json
import sys


def valid_seqs_of_record(obj):
    seqs = []
    for i, s in enumerate(obj.get("samples", []) or []):
        if isinstance(s, list):
            seq = s[0]
            vals = s[1:5]
            ok = seq is not None and all(v is not None for v in vals)
            seq_val = int(seq) if seq is not None else i
        elif isinstance(s, dict):
            seq_val = int(s.get("seq", i))
            ok = all(s.get(k) is not None for k in ("pin", "pout", "flow", "rpm")) and s.get("valid", True)
        else:
            continue
        if ok:
            seqs.append(seq_val)
    return seqs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--output", required=True)
    ap.add_argument("--expected-valid", type=int, default=3_000_000)
    args = ap.parse_args()

    in_f = open(args.input, encoding="utf-8")
    out_f = open(args.output, encoding="utf-8")

    n_in = n_out = total_risks = 0
    expected_total = 0
    problems = []
    out_iter = iter(out_f)

    for lineno, line in enumerate(in_f, 1):
        line = line.strip()
        if not line:
            continue
        n_in += 1
        rec = json.loads(line)
        want_seqs = valid_seqs_of_record(rec)
        expected_total += len(want_seqs)

        out_line = next(out_iter, None)
        if out_line is None:
            problems.append(f"输入第 {n_in} 条记录 {rec.get('record_id')} 缺少输出")
            break
        n_out += 1
        res = json.loads(out_line)
        if res["record_id"] != rec["record_id"]:
            problems.append(f"位置 {n_in}: 记录编号顺序错乱 输入={rec['record_id']} 输出={res['record_id']}")
            if len(problems) > 10:
                break
        got_seqs = [r["seq"] for r in res["risks"]]
        total_risks += len(got_seqs)
        if len(got_seqs) != len(want_seqs):
            problems.append(f"{rec['record_id']}: 风险数 {len(got_seqs)} != 有效采样 {len(want_seqs)}")
        elif got_seqs != want_seqs:
            for k, (a, b) in enumerate(zip(got_seqs, want_seqs)):
                if a != b:
                    problems.append(f"{rec['record_id']}: 第 {k} 个 seq 输出={a} 期望={b}")
                    break
        if got_seqs and any(got_seqs[i] >= got_seqs[i + 1] for i in range(len(got_seqs) - 1)):
            problems.append(f"{rec['record_id']}: 输出 seq 非严格递增")
        if len(problems) > 10:
            break

    extra = list(out_f)
    if extra and extra[0].strip():
        problems.append(f"输出比输入多 {len([l for l in extra if l.strip()])} 行")

    print(f"check_scale: input_records={n_in} output_records={n_out} "
          f"expected_valid={expected_total} output_risks={total_risks}")
    if expected_total != args.expected_valid:
        problems.append(f"输入有效采样总数 {expected_total} != 声明 {args.expected_valid}")
    if total_risks != args.expected_valid:
        problems.append(f"输出风险总数 {total_risks} != 声明 {args.expected_valid}")
    if problems:
        print("FAIL:")
        for p in problems[:20]:
            print(" -", p)
        return 1
    print("OK: 记录顺序、编号归属、每采样 seq 对齐与总数全部正确")
    return 0


if __name__ == "__main__":
    sys.exit(main())
