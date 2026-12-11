#!/usr/bin/env python3
"""把一条记录按段切开，逐段调用 `pumprisk segment`（真实子进程），
段间用 JSON 状态检查点传递，最后拼出整条记录的结果。

这模拟题目要求 4 的“同一条开机记录拆成若干段分到不同批次”：每一段
都是一次独立进程调用，只有检查点状态把它们链接起来。输出是与
`pumprisk single` 同 schema 的单个 Result JSON，可用 compare.py 核对。

用法：
  python3 -I tools/segment_chain.py --binary tmp/pumprisk \
      --record testdata/small/single_record.json \
      --params config/model_params.json --seg-size 5 \
      --output tmp/check/chain.json
"""
import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from oracle import parse_record  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--binary", required=True)
    ap.add_argument("--record", required=True)
    ap.add_argument("--params", required=True)
    ap.add_argument("--seg-size", type=int, required=True)
    ap.add_argument("--output", required=True)
    args = ap.parse_args()

    obj = json.loads(Path(args.record).read_text(encoding="utf-8"))
    rec = parse_record(obj)
    readings = rec["readings"]
    params = json.loads(Path(args.params).read_text(encoding="utf-8"))

    all_risks = []
    init_state = []
    with tempfile.TemporaryDirectory(prefix="pumprisk_seg_") as td:
        td = Path(td)
        seg_idx = 0
        for start in range(0, len(readings), args.seg_size):
            chunk = readings[start:start + args.seg_size]
            # 片段请求使用行数组写法，与正式输入一致。
            seg_req = {
                "record_id": rec["record_id"],
                "pump_id": rec["pump_id"],
                "segment_index": seg_idx,
                "init_state": init_state,
                "samples": [[seq, pin, pout, flow, rpm]
                            for seq, pin, pout, flow, rpm in chunk],
            }
            req_path = td / f"seg_{seg_idx}.json"
            out_path = td / f"seg_{seg_idx}.out.json"
            req_path.write_text(json.dumps(seg_req, ensure_ascii=False), encoding="utf-8")
            proc = subprocess.run(
                [args.binary, "segment", "--input", str(req_path),
                 "--params", args.params, "--output", str(out_path)],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            if proc.returncode != 0:
                print(proc.stderr, file=sys.stderr)
                raise SystemExit(f"segment {seg_idx} 失败")
            resp = json.loads(out_path.read_text(encoding="utf-8"))
            all_risks.extend(resp["risks"])
            init_state = resp["end_state"]
            seg_idx += 1

    result = {
        "record_id": rec["record_id"],
        "pump_id": rec["pump_id"],
        "horizon_seconds": params["horizon_seconds"],
        "alert_threshold": params["alert_threshold"],
        "risks": all_risks,
    }
    Path(args.output).write_text(
        json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"segment_chain: {rec['record_id']} {seg_idx} segments, "
          f"{len(all_risks)} risks -> {args.output}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
