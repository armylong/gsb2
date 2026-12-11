#!/usr/bin/env python3
"""
test_e2e.py — 黑盒端到端对抗测试 (stdlib only)。

用独立参考实现造档, 驱动 build/dmrctl 子进程验证五条需求:
  1. 48 种精度 + 倍数 + 原点逐项往返;
  2. 未知仪器说明跳过可读、转存原样保留;
  3. 两档连续拼接 / 任意拆分 / 尾部截断, 记录带确切来源与字节范围;
  4. 坏帧诊断 + 保留先前记录 + 进程/句柄状态隔离 (C 测试另有交错用例);
  5. 流式与内存由 tests/test_big.py 单独验证。
"""
import json
import os
import random
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import dmr_ref as ref  # noqa: E402

DMRCTL = ref.dmrctl_path()
FAILS = []
CHECKS = 0


def check(cond, msg):
    global CHECKS
    CHECKS += 1
    if not cond:
        FAILS.append(msg)
        print("  FAIL:", msg)


def run_dmr(*args, timeout=120):
    p = subprocess.run([DMRCTL, *map(str, args)],
                         capture_output=True, text=True, timeout=timeout)
    return p.returncode, p.stdout, p.stderr


def read_jsonl(path, *extra):
    rc, out, err = run_dmr("read", path, *extra)
    records = []
    diags = []
    for line in out.splitlines():
        line = line.strip()
        if line:
            records.append(json.loads(line))
    for line in err.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            continue
        if obj.get("event") == "diagnostic":
            diags.append(obj)
    return rc, records, diags, err


def expected_record_json(r):
    """把参考记录映射成 dmrctl read 的 JSON 形态做逐项比较。"""
    code, pm, pe, digits, _name = ref.PREC_BY_CODE[r["code"]]
    return {
        "seq": r["seq"],
        "timestamp_ms": r["ts"],
        "precision": {
            "code": r["code"],
            "quantum": {"mantissa": pm, "exp": pe},
            "digits": digits,
        },
        "multiplier": {"num": r["mul"][0], "den": r["mul"][1]},
        "origin": {
            "kind": r["origin"]["kind"],
            "offset": {"mantissa": r["origin"]["off"][0],
                       "exp": r["origin"]["off"][1]},
            "label": r["origin"]["label"],
        },
        "reading": {"mantissa": r["reading"][0], "exp": r["reading"][1]},
        "tag": r.get("tag", ""),
    }


def assert_record_matches(got, exp, where):
    g = got["record"]
    e = expected_record_json(exp)
    for key in ("seq", "timestamp_ms"):
        check(g[key] == e[key], f"{where}: {key} {g[key]} != {e[key]}")
    for key in ("code", "digits"):
        check(g["precision"][key] == e["precision"][key],
              f"{where}: precision.{key} {g['precision'][key]} != {e['precision'][key]}")
    check(g["precision"]["quantum"]["mantissa"] == e["precision"]["quantum"]["mantissa"]
          and g["precision"]["quantum"]["exp"] == e["precision"]["quantum"]["exp"],
          f"{where}: quantum mismatch {g['precision']['quantum']}")
    check(g["multiplier"] == e["multiplier"],
          f"{where}: multiplier {g['multiplier']} != {e['multiplier']}")
    check(g["origin"]["kind"] == e["origin"]["kind"]
          and g["origin"]["offset"]["mantissa"] == e["origin"]["offset"]["mantissa"]
          and g["origin"]["offset"]["exp"] == e["origin"]["offset"]["exp"]
          and g["origin"]["label"] == e["origin"]["label"],
          f"{where}: origin {g['origin']} != {e['origin']}")
    check(g["reading"]["mantissa"] == e["reading"]["mantissa"]
          and g["reading"]["exp"] == e["reading"]["exp"],
          f"{where}: reading {g['reading']} != {e['reading']}")
    check(g["tag"] == e["tag"], f"{where}: tag {g['tag']!r} != {e['tag']!r}")


def test_multi_precision(tmp):
    print("[e2e] 1. 48 档精度/倍数/原点逐项往返 + 字节范围")
    recs = [ref.make_record(i, p, tag="高精度复核点" if i % 7 == 0 else "")
            for i, p in enumerate(ref.PRECISIONS)]
    info = {"batch_id": "BATCH-MULTI", "batch_name": "几十种精度混合批次",
            "instrument_id": "LR-MULTI", "created_ms": 1700000000000}
    data = ref.build_archive_bytes(info, [("rec", r) for r in recs])
    path = tmp / "multi.dmr"
    path.write_bytes(data)

    rc, records, diags, err = read_jsonl(path)
    check(rc == 0, f"read rc={rc} stderr={err[-500:]}")
    check(len(diags) == 0, f"unexpected diagnostics: {diags}")
    check(len(records) == 48, f"got {len(records)} records")

    frames = ref.parse_frames(data)
    rec_frames = [f for f in frames if f.get("type") == ref.T_RECORD]
    check(len(rec_frames) == 48, f"ref parsed {len(rec_frames)} record frames")

    for i, (got, exp, fr) in enumerate(zip(records, recs, rec_frames)):
        assert_record_matches(got, exp, f"multi[{i}] code={exp['code']}")
        prov = got
        check(prov["source"].endswith("multi.dmr"), f"source label {prov['source']}")
        check(prov["segment"] == 0, f"segment {prov['segment']}")
        check(prov["offset"] == fr["offset"],
              f"offset {prov['offset']} != frame {fr['offset']}")
        check(prov["length"] == fr["length"],
              f"length {prov['length']} != {fr['length']}")
        check(prov["payload_length"] == len(fr["payload"]), "payload length")
        sl = data[prov["offset"]:prov["offset"] + prov["length"]]
        check(sl == ref.build_frame(ref.T_RECORD, fr["payload"]),
              f"range slice does not equal wire frame at {i}")
        check(fr["crc_ok"], f"ref crc bad frame {i}")

    rc, out, err = run_dmr("scan", path)
    check(rc == 0, f"scan rc={rc} {err}")
    summary = json.loads(out)
    check(summary["records"] == 48 and summary["diagnostics"] == 0,
          f"scan summary {summary}")

    rc, out, err = run_dmr("inspect", path)
    check(rc == 0 and "BATCH-MULTI" in out and "48" in out,
          f"inspect rc={rc}")


def test_unknown_and_convert(tmp):
    print("[e2e] 2. 未知仪器说明跳过 + 完整转存保留")
    r1 = ref.make_record(0, ref.PREC_BY_CODE[14])
    r2 = ref.make_record(1, ref.PREC_BY_CODE[24])
    r3 = ref.make_record(2, ref.PREC_BY_CODE[29], tag="未知说明后的记录")
    r4 = ref.make_record(3, ref.PREC_BY_CODE[42])
    unknown_note = ("UNKNOWN-INSTRUMENT-NOTE|vendor=Acme|mode=quantum-v2|"
                    "新版仪器说明, 旧组件跳过但转存必须保留").encode("utf-8")
    binary_blob = b"\x01\x02\x03UNKNOWN-BLOB\xFF\xFE\x00"
    future_inst = {"schema": 99, "kind": 7, "instrument_id": "FUTURE-9",
                   "model": "Future Instrument"}
    desc = "future-format description payload".encode()
    info = {"batch_id": "BATCH-NOTES", "batch_name": "含未知说明",
            "instrument_id": "LR-1", "created_ms": 1700000000000}
    items = [
        ("raw", 0x007E, 0, unknown_note),
        ("inst", {"schema": 1, "kind": 1, "instrument_id": "LR-1",
                  "model": "LaserRange 1"}, "中文仪器说明块".encode("utf-8")),
        ("rec", r1),
        ("raw", 0x0100, 0, binary_blob),
        ("rec", r2),
        ("rec", r3),
        ("inst", future_inst, desc),
        ("rec", r4),
    ]
    data = ref.build_archive_bytes(info, items)
    src = tmp / "notes.dmr"
    src.write_bytes(data)

    rc, records, diags, err = read_jsonl(src)
    check(rc == 0, f"read notes rc={rc} {err[-400:]}")
    check(len(records) == 4, f"notes records {len(records)}")
    for got, exp in zip(records, [r1, r2, r3, r4]):
        assert_record_matches(got, exp, "notes")

    out_path = tmp / "notes_out.dmr"
    rc, out, err = run_dmr("convert", src, out_path)
    check(rc == 0, f"convert rc={rc} {out} {err}")
    conv_stats = json.loads(out)
    check(conv_stats["records_written"] == 4, str(conv_stats))
    check(conv_stats["raw_frames_copied"] == 6, str(conv_stats))  # 2 raw + 2 inst + header + end
    check(conv_stats["diagnostics"] == 0, str(conv_stats))

    out_data = out_path.read_bytes()
    in_frames = ref.parse_frames(data)
    out_frames = ref.parse_frames(out_data)
    check(len(in_frames) == len(out_frames),
          f"frame count {len(in_frames)} vs {len(out_frames)}")
    # 逐帧比较线上字节: 规范编码下转存应与原档逐字节一致 (含未知说明)
    check(out_data == data, "convert output not byte-identical to input")
    for a, b in zip(in_frames, out_frames):
        check(a.get("type") == b.get("type") and a["payload"] == b["payload"],
              f"frame mismatch {a.get('type')}")
    types = [f.get("type") for f in out_frames]
    check(0x007E in types and 0x0100 in types and ref.T_INSTRUMENT in types,
          f"unknown types missing: {[hex(t) for t in types]}")
    unk = [f for f in out_frames if f.get("type") == 0x007E][0]
    check(unk["payload"] == unknown_note, "unknown note payload preserved")
    blob = [f for f in out_frames if f.get("type") == 0x0100][0]
    check(blob["payload"] == binary_blob, "binary unknown blob preserved")

    # 转存档再读一轮, 记录仍一致
    rc, records2, diags2, _ = read_jsonl(out_path)
    check(rc == 0 and len(records2) == 4 and not diags2,
          f"reread converted rc={rc} diags={diags2}")
    for got, exp in zip(records2, [r1, r2, r3, r4]):
        assert_record_matches(got, exp, "notes-reread")


def build_merged(tmp):
    low = [ref.make_record(i, ref.PREC_BY_CODE[c])
           for i, c in enumerate([14, 14, 19, 14, 10, 14])]
    high_codes = [24, 29, 34, 24, 30, 38, 29, 42]
    high = [ref.make_record(i, ref.PREC_BY_CODE[c],
                            tag="高精度" if i == 2 else "")
            for i, c in enumerate(high_codes)]
    a = ref.build_archive_bytes(
        {"batch_id": "BATCH-HIST-LOW", "batch_name": "历史低精度",
         "instrument_id": "LR-1000", "created_ms": 1570000000000},
        [("rec", r) for r in low])
    b = ref.build_archive_bytes(
        {"batch_id": "BATCH-NEW-HIGH", "batch_name": "新高精度",
         "instrument_id": "LR-2000", "created_ms": 1700000000000},
        [("raw", 0x007E, 0, b"new instrument note")]
        + [("rec", r) for r in high])
    merged = a + b
    p = tmp / "merged.dmr"
    p.write_bytes(merged)
    return p, a, b, low, high


def test_concat_provenance(tmp):
    print("[e2e] 3a. 两份档连续输入: 分段来源与绝对字节范围")
    p, a, b, low, high = build_merged(tmp)
    rc, records, diags, err = read_jsonl(p)
    check(rc == 0, f"merged read rc={rc} {err[-400:]}")
    check(len(records) == 14, f"merged records {len(records)}")
    check(not diags, f"diags {diags}")

    fa = [f for f in ref.parse_frames(a) if f.get("type") == ref.T_RECORD]
    fb = [f for f in ref.parse_frames(b) if f.get("type") == ref.T_RECORD]
    check(len(fa) == 6 and len(fb) == 8, "ref frame counts")

    for i, got in enumerate(records):
        if i < 6:
            exp = low[i]
            want_off = fa[i]["offset"]
            want_seg, want_batch = 0, "BATCH-HIST-LOW"
        else:
            j = i - 6
            exp = high[j]
            want_off = len(a) + fb[j]["offset"]
            want_seg, want_batch = 1, "BATCH-NEW-HIGH"
        assert_record_matches(got, exp, f"merged[{i}]")
        check(got["segment"] == want_seg, f"seg {got['segment']} != {want_seg}")
        check(got["batch_id"] == want_batch,
              f"batch {got['batch_id']} != {want_batch}")
        check(got["offset"] == want_off,
              f"off {got['offset']} != {want_off}")
        check(got["length"] == (fa[i]["length"] if i < 6 else fb[i - 6]["length"]),
              "range length")
        # 故障回归核心: 后一段高精度量子逐记录保持
        qexp = got["record"]["precision"]["quantum"]["exp"]
        if i >= 6:
            check(qexp <= -5, f"high record degraded to exp={qexp}")
        else:
            check(qexp >= -4, f"low record unexpected exp={qexp}")

    rc, out, err = run_dmr("inspect", p)
    check(rc == 0 and "BATCH-HIST-LOW" in out and "BATCH-NEW-HIGH" in out,
          "inspect shows both segments")


def test_splits_and_truncation(tmp):
    print("[e2e] 3b/4. 任意拆分与尾部截断: 范围归属 + 诊断 + 保留前缀")
    p, a, b, low, high = build_merged(tmp)
    data = p.read_bytes()
    frames = ref.parse_frames(data)
    rec_frames = [f for f in frames if f.get("type") == ref.T_RECORD]
    # 全局每条记录对应的期望 (seq 在各自批次内重复, 用全局序号)
    expected = low + high

    rng = random.Random(50216)
    boundaries = [f["offset"] for f in frames if f.get("kind") == "frame"]
    ends = [f["offset"] + f["length"] for f in frames if f.get("kind") == "frame"]
    cuts = set(ends)  # 所有帧边界 (尾部截断到帧尾 = 干净)
    for _ in range(24):
        cuts.add(rng.randrange(1, len(data)))
    cuts.update([0, 1, 2, 3, len(data) - 1, len(data)])
    cuts = sorted(c for c in cuts if 0 <= c <= len(data))

    n_boundary_cuts = 0
    for cut in cuts:
        p1 = tmp / f"part1_{cut}.dmr"
        p2 = tmp / f"part2_{cut}.dmr"
        p1.write_bytes(data[:cut])
        p2.write_bytes(data[cut:])

        rc1, recs1, diag1, _ = read_jsonl(p1)
        rc2, recs2, diag2, _ = read_jsonl(p2)

        # 前缀: 帧尾 <= cut 的记录必须全部、按序返回且字段一致
        want1 = [i for i, f in enumerate(rec_frames)
                 if f["offset"] + f["length"] <= cut]
        check(len(recs1) == len(want1),
              f"prefix cut={cut}: {len(recs1)} records, want {len(want1)}")
        for k, gi in enumerate(want1):
            got = recs1[k]
            assert_record_matches(got, expected[gi], f"prefix cut={cut} rec{gi}")
            check(got["offset"] == rec_frames[gi]["offset"],
                  f"prefix local offset cut={cut}")
            check(got["offset"] + got["length"] <= cut, "prefix range inside")
        # 后缀: 帧头 >= cut 的完整帧返回, 偏移换算回全局
        want2 = [i for i, f in enumerate(rec_frames) if f["offset"] >= cut]
        check(len(recs2) == len(want2),
              f"suffix cut={cut}: {len(recs2)} records, want {len(want2)}")
        for k, gi in enumerate(want2):
            got = recs2[k]
            assert_record_matches(got, expected[gi], f"suffix cut={cut} rec{gi}")
            check(cut + got["offset"] == rec_frames[gi]["offset"],
                  f"suffix offset mapping cut={cut}: {cut}+{got['offset']}")
            check(got["offset"] + got["length"] <= len(data) - cut,
                  "suffix range inside piece")

        is_boundary = cut in ends or cut == 0 or cut == len(data)
        if is_boundary:
            n_boundary_cuts += 1
            check(rc1 == 0 and not diag1,
                  f"boundary prefix cut={cut} rc={rc1} diags={[d['code_name'] for d in diag1]}")
        else:
            # 切在帧中间: 至少一侧给出诊断, 且诊断可定位
            check(len(diag1) + len(diag2) >= 1,
                  f"non-boundary cut={cut} produced no diagnostic")
            for d in diag1 + diag2:
                check("offset" in d and d["code"] in (3, 4, 6, 5, 7),
                      f"bad diagnostic shape {d}")
            check(rc1 == 3 or rc2 == 3, f"exit codes should signal diag cut={cut}")
    check(n_boundary_cuts >= len(ends), "boundary cuts exercised")


def test_corruption_fuzz(tmp):
    print("[e2e] 4b. CRC 坏帧隔离 + 随机畸形流不崩溃")
    recs = [ref.make_record(i, ref.PREC_BY_CODE[[14, 19, 24, 29, 34, 42][i]])
            for i in range(6)]
    data = ref.build_archive_bytes(
        {"batch_id": "CORRUPT", "created_ms": 1},
        [("rec", r) for r in recs])
    frames = ref.parse_frames(data)
    rec_frames = [f for f in frames if f.get("type") == ref.T_RECORD]
    bad_off = rec_frames[2]["offset"] + 12 + 5
    corrupted = bytearray(data)
    corrupted[bad_off] ^= 0xFF
    p = tmp / "corrupt.dmr"
    p.write_bytes(bytes(corrupted))
    rc, records, diags, err = read_jsonl(p)
    check(rc == 3, f"corrupt rc={rc} stderr={err[-300:]}")
    check(len(records) == 5, f"recovered records {len(records)}")
    seqs = {r["record"]["seq"] for r in records}
    check(seqs == {1, 2, 4, 5, 6}, f"surviving seqs {sorted(seqs)}")
    check(len(diags) == 1 and diags[0]["code"] == 6
          and diags[0]["offset"] == rec_frames[2]["offset"],
          f"crc diag {diags}")

    # 随机畸形: 截断/翻转/插入垃圾, 进程绝不能被信号杀死
    rng = random.Random(99)
    crash = []
    for it in range(80):
        buf = bytearray(data)
        mode = it % 4
        if mode == 0:
            buf = buf[: rng.randrange(0, len(buf) + 1)]
        elif mode == 1:
            for _ in range(rng.randrange(1, 5)):
                buf[rng.randrange(len(buf))] ^= rng.randrange(256)
        elif mode == 2:
            pos = rng.randrange(len(buf) + 1)
            buf[pos:pos] = bytes(rng.randrange(256) for _ in range(rng.randrange(1, 32)))
        else:
            start = rng.randrange(len(buf))
            end = rng.randrange(start, len(buf) + 1)
            del buf[start:end]
        fp = tmp / f"fuzz_{it}.dmr"
        fp.write_bytes(bytes(buf))
        for sub in ("read", "scan"):
            try:
                r = subprocess.run([DMRCTL, sub, str(fp)],
                                   capture_output=True, timeout=30)
                if r.returncode < 0:
                    crash.append((it, sub, r.returncode))
            except subprocess.TimeoutExpired:
                crash.append((it, sub, "timeout"))
    check(not crash, f"crashes/hangs on fuzz: {crash[:5]}")


def test_demo_cli(tmp):
    print("[e2e] 5. demo/help/convert 端到端冒烟")
    d = tmp / "demo"
    rc, out, err = run_dmr("demo", d)
    check(rc == 0, f"demo rc={rc} {err}")
    for name in ("batch_history.dmr", "batch_new_high.dmr",
                 "merged_two_batches.dmr", "unknown_notes.dmr"):
        check((d / name).exists() and (d / name).stat().st_size > 0,
              f"demo file {name}")
    rc, out, err = run_dmr("inspect", d / "merged_two_batches.dmr")
    check(rc == 0 and "BATCH-NEW-HIGH" in out, "demo merged inspect")
    rc, out, err = run_dmr("convert", d / "unknown_notes.dmr", d / "o.dmr")
    check(rc == 0, f"demo convert {err}")
    rc, out, err = run_dmr("help")
    check(rc == 0 and "dmrctl" in out, "help")
    rc, _, _ = run_dmr("no-such-command")
    check(rc == 1, "unknown command exits 1")


def main():
    if not Path(DMRCTL).exists():
        print(f"dmrctl not found at {DMRCTL}; run make first")
        return 2
    tmp = Path(tempfile.mkdtemp(prefix="dmr-e2e-"))
    print("workdir:", tmp)
    tests = [
        test_multi_precision,
        test_unknown_and_convert,
        test_concat_provenance,
        test_splits_and_truncation,
        test_corruption_fuzz,
        test_demo_cli,
    ]
    for t in tests:
        try:
            t(tmp)
        except Exception as e:
            import traceback
            traceback.print_exc()
            FAILS.append(f"{t.__name__}: exception {e!r}")
    print(f"== e2e: {CHECKS} checks, {len(FAILS)} failures ==")
    for f in FAILS:
        print(" -", f)
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())
