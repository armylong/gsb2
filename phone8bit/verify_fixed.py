"""固定采样值自检与命令行验证。

覆盖:
  1. 上下限 (-32768 / 32767)、零附近 (-1/0/1)、过零序列的八位码与恢复值;
  2. 全部 65536 个输入与标准库 audioop 的逐值比对 (3.13 以下可用);
  3. 三种编码的往返幂等性 (恢复值再编码, 码不变);
  4. 码流保存/重开: 采样数、播放时长、逐索引一致;
  5. 伴随说明缺失/类型不符/哈希被改的拒绝路径;
  6. 内置弱强样音的分段误差统计。

用法:  python -m phone8bit.verify_fixed
"""

from __future__ import annotations

import os
import tempfile

import numpy as np

from . import CODEC_IDS, CODEC_NAMES, TARGET_SAMPLE_RATE
from .analysis import full_roundtrip, reencode_check, segment_stats
from .g711 import adjacent_info, decode, encode
from .signals import make_demo
from .stream import StreamError, load_stream, save_stream

# 固定探针: 满幅上下限、负/正、零附近过零、压扩分段边界附近
FIXED_PROBES = np.array([
    -32768, -32767, -4096, -1024, -257, -256, -128, -127, -2, -1,
    0, 1, 2, 127, 128, 255, 256, 257, 1024, 4096, 32766, 32767,
], dtype=np.int16)

# 一段固定的过零短序列, 供容器/索引核对使用
FIXED_SEQUENCE = np.array(
    [-32768, -12345, -256, -1, 0, 1, 256, 12345, 32767], dtype=np.int16
)


def _audioop_crosscheck() -> tuple[bool, str]:
    try:
        import audioop
    except ImportError:
        return True, "跳过: Python 3.13 已移除 audioop, 无法做标准库交叉比对"

    full = np.arange(-32768, 32768, dtype=np.int16)
    raw = full.tobytes()
    expected = {
        "alaw": np.frombuffer(audioop.lin2alaw(raw, 2), dtype=np.uint8),
        "ulaw": np.frombuffer(audioop.lin2ulaw(raw, 2), dtype=np.uint8),
    }
    for codec, ref in expected.items():
        got = encode(codec, full)
        if not np.array_equal(got, ref):
            bad = int(np.flatnonzero(got != ref)[0])
            return False, (
                f"{CODEC_NAMES[codec]} 与 audioop 在输入 {full[bad]} 处不符: "
                f"本实现 {got[bad]}, audioop {ref[bad]}"
            )
        # 解码方向同样逐值比对
        codes = np.arange(256, dtype=np.uint8)
        ref_dec = np.frombuffer(
            audioop.alaw2lin(codes.tobytes(), 2)
            if codec == "alaw"
            else audioop.ulaw2lin(codes.tobytes(), 2),
            dtype="<i2",
        )
        got_dec = decode(codec, codes)
        if not np.array_equal(got_dec, ref_dec):
            bad = int(np.flatnonzero(got_dec != ref_dec)[0])
            return False, (
                f"{CODEC_NAMES[codec]} 解码与 audioop 在码 {bad} 处不符: "
                f"本实现 {got_dec[bad]}, audioop {ref_dec[bad]}"
            )
    return True, "alaw/ulaw 全部 65536 输入与 audioop 逐值一致 (编/解码双向)"


def _probe_table() -> list[dict]:
    rows = []
    for value in FIXED_PROBES:
        row = {"value": int(value)}
        for codec in CODEC_IDS:
            code = int(encode(codec, np.array([value], dtype=np.int16))[0])
            recovered = int(decode(codec, np.array([code], dtype=np.uint8))[0])
            row[codec] = {
                "code": code,
                "recovered": recovered,
                "error": recovered - int(value),
            }
        rows.append(row)
    return rows


def _idempotency_check() -> tuple[bool, str]:
    full = np.arange(-32768, 32768, dtype=np.int16)
    for codec in CODEC_IDS:
        codes = encode(codec, full)
        recovered = decode(codec, codes)
        result = reencode_check(codec, recovered, codes)
        if not result["idempotent"]:
            ch = result["changes"][0]
            return False, (
                f"{CODEC_NAMES[codec]} 往返不幂等: 索引 {ch['index']} "
                f"码 {ch['first_code']} -> {ch['second_code']}"
            )
    return True, "三种编码在全部 65536 输入上往返幂等 (恢复值再编码码不变)"


def _boundary_check() -> tuple[bool, str]:
    # pcm8 必须精确表示零 (中平量化); ulaw 也有精确零码; alaw 为中阶型
    if int(decode("pcm8", encode("pcm8", np.array([0], dtype=np.int16)))[0]) != 0:
        return False, "pcm8 未能精确恢复零"
    if int(decode("ulaw", encode("ulaw", np.array([0], dtype=np.int16)))[0]) != 0:
        return False, "ulaw 未能精确恢复零"
    for value in (-32768, 32767):
        for codec in CODEC_IDS:
            arr = np.array([value], dtype=np.int16)
            rec = int(decode(codec, encode(codec, arr))[0])
            if not -32768 <= rec <= 32767:
                return False, f"{codec} 满幅输入 {value} 恢复值越界: {rec}"
    # 相邻码间隔在零附近应取到最小值且为正
    for codec in CODEC_IDS:
        zeroish_code = int(encode(codec, np.array([0], dtype=np.int16))[0])
        info = adjacent_info(codec, zeroish_code)
        steps = [s for s in (info["step_below"], info["step_above"]) if s is not None]
        if not steps or min(steps) <= 0:
            return False, f"{codec} 零附近相邻码间隔非法: {info}"
    return True, "上下限不越界、零值恢复正确、零附近相邻码间隔为正"


def _stream_roundtrip() -> tuple[bool, str]:
    with tempfile.TemporaryDirectory() as tmp:
        for codec in CODEC_IDS:
            codes = encode(codec, FIXED_SEQUENCE)
            path = os.path.join(tmp, f"seq_{codec}.q8s")
            save_stream(path, codec, codes, TARGET_SAMPLE_RATE,
                        source="verify_fixed.FIXED_SEQUENCE")
            loaded, meta, warnings = load_stream(path)
            if warnings:
                return False, f"{codec}: 重开不应出现警告: {warnings}"
            if meta["sample_count"] != FIXED_SEQUENCE.size:
                return False, f"{codec}: 重开采样数不符"
            if not np.array_equal(loaded, codes):
                return False, f"{codec}: 重开码流逐索引不一致"
            expected_duration = FIXED_SEQUENCE.size / TARGET_SAMPLE_RATE
            if meta["sample_count"] / meta["sample_rate"] != expected_duration:
                return False, f"{codec}: 播放时长核对失败"
            # 恢复出的声音逐索引与直接解码一致
            if not np.array_equal(decode(codec, loaded), decode(codec, codes)):
                return False, f"{codec}: 重开后解码结果与首次不一致"
    return True, (
        f"码流保存/重开一致: {FIXED_SEQUENCE.size} 采样, "
        f"时长 {FIXED_SEQUENCE.size / TARGET_SAMPLE_RATE * 1000:.1f} ms, 逐索引核对通过"
    )


def _sidecar_guard() -> tuple[bool, str]:
    import json
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "guard.q8s")
        codes = encode("ulaw", FIXED_SEQUENCE)
        save_stream(path, "ulaw", codes, TARGET_SAMPLE_RATE)

        # 1) 说明缺失 -> 警告而不是静默
        os.remove(path + ".json")
        _, _, warnings = load_stream(path)
        if not warnings:
            return False, "说明缺失时应当给出警告"

        # 2) 类型不符 -> 阻断
        save_stream(path, "ulaw", codes, TARGET_SAMPLE_RATE)
        with open(path + ".json", "r", encoding="utf-8") as f:
            meta = json.load(f)
        meta["codec"] = "alaw"
        with open(path + ".json", "w", encoding="utf-8") as f:
            json.dump(meta, f)
        try:
            load_stream(path)
        except StreamError:
            pass
        else:
            return False, "说明类型不符时应当拒绝打开"

        # 3) 哈希被改 -> 阻断
        save_stream(path, "ulaw", codes, TARGET_SAMPLE_RATE)
        with open(path + ".json", "r", encoding="utf-8") as f:
            meta = json.load(f)
        meta["payload_sha256"] = "0" * 64
        with open(path + ".json", "w", encoding="utf-8") as f:
            json.dump(meta, f)
        try:
            load_stream(path)
        except StreamError:
            pass
        else:
            return False, "哈希不符时应当拒绝打开"
    return True, "说明缺失给警告; 类型不符/哈希被改均阻断, 不会按错误编码播出"


def _demo_stats() -> tuple[bool, str]:
    demo = make_demo()
    if demo.size != int(round(1.6 * TARGET_SAMPLE_RATE)):
        return False, "样音采样数与 1.6 s @ 8 kHz 不符"
    for codec in CODEC_IDS:
        result = full_roundtrip(codec, demo)
        seg = result["segments"]
        if seg["weak"] is None or seg["strong"] is None:
            return False, f"{codec}: 弱/强分段缺失"
        # 压扩编码弱段平均绝对误差应显著小于等间距量化
        if codec in ("alaw", "ulaw"):
            if seg["weak"]["mean_abs"] >= segment_stats(
                demo, decode("pcm8", encode("pcm8", demo))
            )["weak"]["mean_abs"]:
                return False, f"{codec}: 弱段误差未体现压扩优势"
    return True, "弱强样音分段统计可算, 压扩编码弱段误差小于等间距对照"


def run_all_checks() -> list[dict]:
    """返回每项自检的名称/通过与否/明细, 供 CLI 与界面自检页共用。"""
    checks = [
        ("audioop 全量交叉比对", _audioop_crosscheck),
        ("往返幂等性", _idempotency_check),
        ("上下限/过零/零附近", _boundary_check),
        ("码流保存重开与索引", _stream_roundtrip),
        ("伴随说明防护", _sidecar_guard),
        ("弱强样音分段统计", _demo_stats),
    ]
    results = []
    for name, fn in checks:
        try:
            ok, detail = fn()
        except Exception as exc:  # 自检本身抛错也算失败
            ok, detail = False, f"自检异常: {type(exc).__name__}: {exc}"
        results.append({"name": name, "ok": ok, "detail": detail})
    return results


def main() -> int:
    print("固定探针值 (原值 -> 各编码 码/恢复值/误差):")
    for row in _probe_table():
        parts = [f"v={row['value']:>6}"]
        for codec in CODEC_IDS:
            cell = row[codec]
            parts.append(
                f"{codec}:{cell['code']:>3}->{cell['recovered']:>6}"
                f"(e={cell['error']:>5})"
            )
        print("  " + "  ".join(parts))
    print()

    results = run_all_checks()
    width = max(len(r["name"]) for r in results)
    all_ok = True
    for r in results:
        mark = "PASS" if r["ok"] else "FAIL"
        print(f"[{mark}] {r['name'].ljust(width)}  {r['detail']}")
        all_ok &= r["ok"]
    print()
    print("全部通过" if all_ok else "存在失败项")
    return 0 if all_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
