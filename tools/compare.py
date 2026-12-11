#!/usr/bin/env python3
"""比较两份 pumprisk 结果文件（JSONL / 单 JSON 对象 / JSON 数组）。

核对：记录集合与顺序、每条记录的风险数与采样序号、告警位完全一致，
概率最大绝对差不超过 --tol（默认 1e-9）。

退出码 0 表示全部一致；否则打印首个不符并以 1 退出。
"""
import argparse
import json
import sys
from pathlib import Path


def load_results(path):
    text = Path(path).read_text(encoding="utf-8")
    # 先尝试把整个文件当作单个 JSON（单条结果对象或结果数组）。
    try:
        data = json.loads(text)
        if isinstance(data, dict) and "risks" in data:
            return [data]
        if isinstance(data, list):
            return [r for r in data if isinstance(r, dict) and "risks" in r]
    except json.JSONDecodeError:
        pass
    # 退化为 JSONL：每行一个结果对象。
    results = []
    for lineno, line in enumerate(text.splitlines(), 1):
        line = line.strip()
        if not line:
            continue
        obj = json.loads(line)
        if isinstance(obj, dict) and "risks" in obj:
            results.append(obj)
        elif isinstance(obj, list):
            results.extend(r for r in obj if isinstance(r, dict) and "risks" in r)
    return results


def index_results(results):
    by_id, order = {}, []
    for r in results:
        rid = r["record_id"]
        if rid in by_id:
            raise ValueError(f"结果中记录编号重复: {rid}")
        by_id[rid] = r
        order.append(rid)
    return by_id, order


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("a")
    ap.add_argument("b")
    ap.add_argument("--tol", type=float, default=1e-9)
    ap.add_argument("--check-order", action="store_true",
                    help="同时要求两份结果的记录顺序完全一致")
    args = ap.parse_args()

    ra, oa = index_results(load_results(args.a))
    rb, ob = index_results(load_results(args.b))

    errors = []
    if set(ra) != set(rb):
        only_a = sorted(set(ra) - set(rb))[:10]
        only_b = sorted(set(rb) - set(ra))[:10]
        errors.append(f"记录集合不一致: 仅A有 {only_a}; 仅B有 {only_b}")
    if args.check_order and oa != ob:
        for i, (x, y) in enumerate(zip(oa, ob)):
            if x != y:
                errors.append(f"记录顺序在位置 {i} 不同: A={x} B={y}")
                break
        if len(oa) != len(ob):
            errors.append(f"记录数不同: A={len(oa)} B={len(ob)}")

    max_diff = 0.0
    max_diff_at = None
    total_risks = 0
    alert_mismatch = 0
    for rid in sorted(set(ra) & set(rb)):
        xa, xb = ra[rid]["risks"], rb[rid]["risks"]
        if len(xa) != len(xb):
            errors.append(f"{rid}: 风险条数不同 A={len(xa)} B={len(xb)}")
            continue
        for i, (u, v) in enumerate(zip(xa, xb)):
            total_risks += 1
            if u["seq"] != v["seq"]:
                errors.append(f"{rid}[{i}]: seq 不同 A={u['seq']} B={v['seq']}")
                break
            if bool(u["alert"]) != bool(v["alert"]):
                alert_mismatch += 1
                if alert_mismatch <= 5:
                    errors.append(
                        f"{rid} seq={u['seq']}: 告警不一致 A={u['alert']}(p={u['probability']}) "
                        f"B={v['alert']}(p={v['probability']})")
            d = abs(float(u["probability"]) - float(v["probability"]))
            if d > max_diff:
                max_diff = d
                max_diff_at = (rid, u["seq"])
            if d > args.tol:
                errors.append(
                    f"{rid} seq={u['seq']}: 概率差 {d:.3e} 超过容差 {args.tol:g} "
                    f"A={u['probability']!r} B={v['probability']!r}")

    print(f"compare {args.a}  <->  {args.b}")
    print(f"  records A={len(ra)} B={len(rb)}, risks={total_risks}, "
          f"alert_mismatch={alert_mismatch}, max_abs_prob_diff={max_diff:.3e} at {max_diff_at}, tol={args.tol:g}")
    if errors:
        print("  FAIL:")
        for e in errors[:20]:
            print("   -", e)
        return 1
    print("  OK: 告警完全一致, 概率差在容差内" + ("，记录顺序一致" if args.check_order else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main())
