#!/usr/bin/env python3
"""pumprisk 序列模型的独立参考实现（仅用 Python 标准库）。

它按 docs/MODEL.md 与 config/model_params.json 中写明的公式，用与 Go
实现相同的运算顺序（下标升序累加、显式 sigmoid/tanh）重新实现一遍
GRU 前向，用于“固定参数小样可独立核对”和“更换参数后两种入口同口径
核对”。它不 import 仓库里的任何 Go 代码，也不读取 Go 的输出作为输入。

用法：
  python3 -I tools/oracle.py batch --input testdata/small/batch.jsonl \
      --params config/model_params.json --output /tmp/oracle.jsonl
  python3 -I tools/oracle.py one --input testdata/small/single_record.json \
      --params config/model_params.json --output /tmp/single_oracle.json
"""
import argparse
import json
import math
import sys
from pathlib import Path


def sigmoid(x):
    return 1.0 / (1.0 + math.exp(-x))


def parse_sample(raw, index):
    """返回 (seq, pin, pout, flow, rpm, valid)。支持行数组与对象写法。"""
    if isinstance(raw, list):
        if len(raw) != 5:
            raise ValueError(f"采样行应为 5 字段, 实际 {len(raw)}")
        seq = raw[0]
        vals = raw[1:5]
        if seq is None:
            seq = index
        if any(v is None for v in vals):
            return int(seq), 0.0, 0.0, 0.0, 0.0, False
        return int(seq), float(vals[0]), float(vals[1]), float(vals[2]), float(vals[3]), True
    if isinstance(raw, dict):
        seq = raw.get("seq", index)
        valid_flag = raw.get("valid", True)
        fields = []
        for key in ("pin", "pout", "flow", "rpm"):
            v = raw.get(key)
            if v is None:
                return int(seq), 0.0, 0.0, 0.0, 0.0, False
            fields.append(float(v))
        return int(seq), fields[0], fields[1], fields[2], fields[3], bool(valid_flag)
    raise ValueError(f"无法识别的采样写法: {type(raw)!r}")


def parse_record(obj):
    samples = obj.get("samples", []) or []
    readings = []
    for i, raw in enumerate(samples):
        seq, pin, pout, flow, rpm, valid = parse_sample(raw, i)
        if valid:
            readings.append((seq, pin, pout, flow, rpm))
    return {
        "record_id": obj["record_id"],
        "pump_id": obj.get("pump_id", ""),
        "readings": readings,
    }


def load_records(path):
    text = Path(path).read_text(encoding="utf-8")
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        data = None
    if isinstance(data, dict) and "record_id" in data:
        return [parse_record(data)]
    if isinstance(data, list):
        return [parse_record(o) for o in data]
    records = []
    for lineno, line in enumerate(text.splitlines(), 1):
        line = line.strip()
        if not line:
            continue
        try:
            records.append(parse_record(json.loads(line)))
        except Exception as exc:  # noqa: BLE001
            raise ValueError(f"第 {lineno} 行解析失败: {exc}") from exc
    return records


def infer(params, readings, init_h=None):
    n = params["gru"]["hidden_size"]
    norm = params["normalization"]
    scales = (norm["pin"]["scale"], norm["pout"]["scale"],
             norm["flow"]["scale"], norm["rpm"]["scale"])
    means = (norm["pin"]["mean"], norm["pout"]["mean"],
             norm["flow"]["mean"], norm["rpm"]["mean"])
    wz, bz = params["gru"]["w_z"], params["gru"]["b_z"]
    wr, br = params["gru"]["w_r"], params["gru"]["b_r"]
    wh, bh = params["gru"]["w_h"], params["gru"]["b_h"]
    wo, bo = params["gru"]["w_o"], params["gru"]["b_o"]
    threshold = params["alert_threshold"]

    h = [0.0] * n if init_h is None else [float(v) for v in init_h]
    risks = []
    for seq, pin, pout, flow, rpm in readings:
        x = [
            (pin - means[0]) / scales[0],
            (pout - means[1]) / scales[1],
            (flow - means[2]) / scales[2],
            (rpm - means[3]) / scales[3],
        ]
        cat = x + h
        c = len(cat)

        z = [0.0] * n
        r = [0.0] * n
        for i in range(n):
            sz = bz[i]
            row = wz[i]
            for j in range(c):
                sz += row[j] * cat[j]
            z[i] = sigmoid(sz)

            sr = br[i]
            row = wr[i]
            for j in range(c):
                sr += row[j] * cat[j]
            r[i] = sigmoid(sr)

        hh = [0.0] * n
        for i in range(n):
            sh = bh[i]
            row = wh[i]
            for j in range(4):
                sh += row[j] * x[j]
            for k in range(n):
                sh += row[4 + k] * (r[k] * h[k])
            hh[i] = math.tanh(sh)

        for i in range(n):
            h[i] = (1.0 - z[i]) * h[i] + z[i] * hh[i]

        logit = bo
        for i in range(n):
            logit += wo[i] * h[i]
        prob = sigmoid(logit)
        risks.append({
            "seq": seq,
            "probability": prob,
            "alert": prob >= threshold,
        })
    return risks, h


def result_for(params, rec):
    risks, _ = infer(params, rec["readings"])
    return {
        "record_id": rec["record_id"],
        "pump_id": rec["pump_id"],
        "horizon_seconds": params["horizon_seconds"],
        "alert_threshold": params["alert_threshold"],
        "risks": risks,
    }


def main(argv=None):
    ap = argparse.ArgumentParser(description="pumprisk 独立 Python 参考实现")
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("batch", "one"):
        p = sub.add_parser(name)
        p.add_argument("--input", required=True)
        p.add_argument("--params", required=True)
        p.add_argument("--output", required=True)
    args = ap.parse_args(argv)

    params = json.loads(Path(args.params).read_text(encoding="utf-8"))
    records = load_records(args.input)
    if args.cmd == "one":
        if len(records) != 1:
            raise SystemExit(f"one 模式要求恰好 1 条记录, 实际 {len(records)}")
        out = result_for(params, records[0])
        Path(args.output).write_text(
            json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"oracle one: {out['record_id']} {len(out['risks'])} risks -> {args.output}")
    else:
        results = [result_for(params, rec) for rec in records]
        with Path(args.output).open("w", encoding="utf-8") as f:
            for res in results:
                f.write(json.dumps(res, ensure_ascii=False, separators=(",", ":")))
                f.write("\n")
        total = sum(len(r["risks"]) for r in results)
        print(f"oracle batch: {len(results)} records, {total} risks -> {args.output}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
