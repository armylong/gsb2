#!/usr/bin/env python3
"""生成任务 49444 的固定核对小样（确定性，无外部依赖）。

产物：
  testdata/small/batch.jsonl       混合批量小样（8 条开机记录）
  testdata/small/single_record.json 其中 R-PAIR-DECLINE 的单条记录

小样刻意埋入题目要求的可核对现象：
  1. R-PAIR-STABLE 的 seq=24 与 R-PAIR-DECLINE 的 seq=14 四项读数
     完全相同（SNAP），但前者历史长期平稳、后者刚经历连续掉压，
     因而序列模型给出的风险必须不同；
  2. R-CAUSAL-DEMO 用于“改后面读数、前面风险不变”的因果核对；
  3. 空记录、单采样记录、null/序号跳变的停采位置；
  4. 同一泵号 P-07 在 4 条不同记录里反复出现；长记录 R-MIX-LONG
     后面紧跟同泵 3 采样短记录 R-MIX-SHORT，用于暴露状态串记录/
     尾部多算风险的问题。

用法： python3 -I tools/make_small_sample.py [repo_root]
"""
import json
import sys
from pathlib import Path

SNAP = (0.3600, 0.7800, 108.0, 1420.0)
SNAP2 = (0.3450, 0.7600, 104.0, 1410.0)


def wobble(i: int, amp: float, phase: int = 0) -> float:
    # 确定性的小幅波动，不引入随机不确定性。
    return round(amp * (((i * 37 + phase * 13) % 11) - 5) / 5.0, 4)


def row(seq, pin, pout, flow, rpm):
    return [seq, round(pin, 4), round(pout, 4), round(flow, 2), round(rpm, 1)]


def stable_rows(n, pin0=0.450, pout0=0.860, flow0=120.0, rpm0=1450.0):
    rows = []
    for i in range(n):
        rows.append(row(
            i,
            pin0 + wobble(i, 0.004, 1),
            pout0 + wobble(i, 0.006, 2),
            flow0 + wobble(i, 1.2, 3),
            rpm0 + wobble(i, 6.0, 4),
        ))
    return rows


def pair_stable():
    rows = stable_rows(24)  # seq 0..23 长期平稳
    rows.append(row(24, *SNAP))
    rows.append(row(25, *SNAP2))
    rows.append(row(26, 0.338, 0.752, 102.0, 1406.0))
    rows.append(row(27, 0.330, 0.745, 100.0, 1402.0))
    return {
        "record_id": "R-PAIR-STABLE",
        "pump_id": "P-07",
        "samples": rows,
    }


def pair_decline():
    rows = stable_rows(6, pin0=0.452, pout0=0.862, flow0=120.5, rpm0=1451.0)  # 0..5
    # 6..13 连续掉压，把四项读数逐步带到 SNAP 之前
    path = [
        (0.448, 0.858, 119.0, 1448.0),   # 6
        (0.438, 0.846, 117.0, 1444.0),   # 7
        (0.425, 0.832, 115.0, 1439.0),   # 8
        (0.412, 0.818, 113.0, 1435.0),   # 9
        (0.400, 0.806, 111.0, 1431.0),   # 10
        (0.392, 0.798, 110.0, 1428.0),   # 11
        (0.386, 0.792, 112.0, 1430.0),   # 12 轻微反复
        (0.382, 0.788, 110.0, 1426.0),   # 13
    ]
    for i, vals in enumerate(path, start=6):
        rows.append(row(i, *vals))
    rows.append(row(14, *SNAP))       # 与 R-PAIR-STABLE seq24 完全相同
    tail = [
        SNAP2,                                  # 15 与 STABLE seq25 完全相同
        (0.320, 0.720, 96.0, 1395.0),           # 16
        (0.300, 0.690, 91.0, 1385.0),           # 17
        (0.285, 0.670, 88.0, 1375.0),           # 18
        (0.270, 0.650, 85.0, 1365.0),           # 19
    ]
    for j, vals in enumerate(tail, start=15):
        rows.append(row(j, *vals))
    return {
        "record_id": "R-PAIR-DECLINE",
        "pump_id": "P-07",
        "samples": rows,
    }


def causal_demo():
    rows = stable_rows(7, pin0=0.448, pout0=0.858, flow0=119.5, rpm0=1449.0)  # 0..6
    tail = [
        (0.440, 0.850, 119.0, 1448.0),  # 7
        (0.420, 0.830, 117.0, 1442.0),  # 8
        (0.400, 0.810, 114.0, 1435.0),  # 9
        (0.380, 0.790, 111.0, 1428.0),  # 10
        (0.350, 0.760, 106.0, 1418.0),  # 11
        (0.320, 0.720, 99.0, 1405.0),   # 12
        (0.300, 0.690, 93.0, 1390.0),   # 13
    ]
    for i, vals in enumerate(tail, start=7):
        rows.append(row(i, *vals))
    return {
        "record_id": "R-CAUSAL-DEMO",
        "pump_id": "P-11",
        "samples": rows,
    }


def gaps_record():
    return {
        "record_id": "R-GAPS-01",
        "pump_id": "P-12",
        "samples": [
            row(0, 0.450, 0.860, 120.0, 1450.0),
            row(1, 0.440, 0.850, 119.0, 1448.0),
            [4, None, None, None, None],                 # 停采位置：无真实采样
            row(5, 0.430, 0.840, 118.0, 1445.0),
            row(10, 0.420, 0.830, 117.0, 1440.0),       # 序号 5->10 跳变
            [12, 0.410, None, 116.0, 1438.0],           # 缺一项读数 => 非有效
            row(13, 0.400, 0.820, 115.0, 1435.0),
        ],
    }


def mix_long():
    rows = stable_rows(60, pin0=0.445, pout0=0.855, flow0=119.0, rpm0=1448.0)
    # 最后 20 个采样缓慢走弱，制造一段“整班里的苗头”
    for k in range(20):
        i = 60 + k
        t = k / 19.0
        rows.append(row(
            i,
            0.445 - 0.10 * t + wobble(i, 0.003, 5),
            0.855 - 0.13 * t + wobble(i, 0.004, 6),
            119.0 - 22.0 * t + wobble(i, 1.0, 7),
            1448.0 - 70.0 * t + wobble(i, 5.0, 8),
        ))
    return {"record_id": "R-MIX-LONG", "pump_id": "P-07", "samples": rows}


def mix_short():
    return {
        "record_id": "R-MIX-SHORT",
        "pump_id": "P-07",
        "samples": [
            row(0, 0.310, 0.700, 94.0, 1388.0),
            row(1, 0.290, 0.680, 90.0, 1378.0),
            row(2, 0.270, 0.650, 85.0, 1365.0),
        ],
    }


def main():
    root = Path(sys.argv[1]) if len(sys.argv) > 1 else Path.cwd()
    out_dir = root / "testdata" / "small"
    out_dir.mkdir(parents=True, exist_ok=True)

    decline = pair_decline()
    records = [
        pair_stable(),
        decline,
        causal_demo(),
        {"record_id": "R-EMPTY-01", "pump_id": "P-09", "samples": []},
        {"record_id": "R-ONE-01", "pump_id": "P-09",
         "samples": [row(0, 0.441, 0.852, 120.5, 1449.0)]},
        gaps_record(),
        mix_long(),
        mix_short(),
    ]

    batch_path = out_dir / "batch.jsonl"
    with batch_path.open("w", encoding="utf-8") as f:
        for rec in records:
            f.write(json.dumps(rec, ensure_ascii=False, separators=(",", ":")))
            f.write("\n")

    single_path = out_dir / "single_record.json"
    single_path.write_text(
        json.dumps(decline, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    valid = sum(
        sum(1 for s in rec["samples"] if all(v is not None for v in s[1:5]))
        for rec in records
    )
    print(f"wrote {batch_path} ({len(records)} records, {valid} valid samples)")
    print(f"wrote {single_path}")


if __name__ == "__main__":
    main()
