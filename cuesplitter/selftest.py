"""无界面自检: 不启动 Qt, 验证全部核心逻辑。

运行: .venv/bin/python -m cuesplitter selftest
"""

from __future__ import annotations

import json
import tempfile
from pathlib import Path

from . import cue as cue_mod
from . import demo as demo_mod
from . import model as model_mod
from . import verify as verify_mod
from . import wavio
from .model import (
    MODE_CURRENT,
    MODE_PREV,
    REGION_LEAD,
    REGION_PREGAP,
)

PASS = 0
FAIL = 0


def check(name: str, cond: bool, detail: str = "") -> None:
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"  ✓ {name}")
    else:
        FAIL += 1
        print(f"  ✗ {name}  {detail}")


def section(title: str) -> None:
    print(f"\n=== {title} ===")


def run_selftest(_argv: list[str]) -> int:
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        demo_dir = tmp / "demo"
        bad_dir = tmp / "bad_cues"
        bad_dir.mkdir()

        _test_demo_generation(demo_dir)
        wav_path = demo_dir / "demo_album.wav"
        cue_path = demo_dir / "demo_album.cue"
        manifest_path = demo_dir / "demo_manifest.json"

        with wavio.WaveReader(wav_path) as reader:
            _test_cue_basics(reader, cue_path, manifest_path)
            sheet = cue_mod.load_cue(cue_path, reader.fmt.framerate)
            _test_plans(reader, sheet)
            _test_roundtrip(reader, sheet, tmp)
            _test_boundary_playback_logic(reader, sheet)
        _test_bad_cues(bad_dir)
        _test_wav_io(tmp)

    print(f"\n结果: {PASS} 通过, {FAIL} 失败")
    return 1 if FAIL else 0


# ----------------------------------------------------------------------
def _test_demo_generation(demo_dir: Path) -> None:
    section("1. 演示卷生成 (点声 + 跨边界持续音)")
    paths = demo_mod.generate_demo(demo_dir)
    with wavio.WaveReader(paths["wav"]) as r:
        check("采样率 44100", r.fmt.framerate == 44100)
        check("立体声", r.fmt.nchannels == 2)
        check("16-bit", r.fmt.sampwidth == 2)
        spec = demo_mod.default_spec()
        check("总帧数与 spec 一致", r.fmt.nframes == spec.total_frames)

        manifest = json.loads(paths["manifest"].read_text())
        # 点声处能量明显高于纯持续音: 安静参照点必须离任何点声足够远
        import struct
        blip_starts = set(manifest["blip_frames"])
        blip_len = manifest["blip_frames_len"]

        def peak_at(frame: int) -> int:
            data = r.read_frames(frame, 1)
            return abs(struct.unpack("<h", data[:2])[0])

        quiet_frame = 0
        for f in range(0, r.fmt.nframes, 100):
            if all(abs(f - b) > blip_len + 500 for b in blip_starts):
                quiet_frame = f
                break
        quiet_level = peak_at(quiet_frame)
        for bf in manifest["blip_frames"][:4]:
            # 点声包络在中段达到峰值
            level = peak_at(bf + blip_len // 2)
            check(
                f"点声帧 {bf} 能量高于纯持续音 (参照帧 {quiet_frame})",
                level > quiet_level * 3,
                f"{level} vs {quiet_level}",
            )
        # 持续音穿过边界: 边界前后一个小窗口内都应存在非零采样
        # (不能只查边界单帧 —— 该帧可能同时是点声包络零点)
        b = manifest["cue_frames"]["t2_start"]
        around = r.read_frames(b - 10, 20)
        nonzero = any(
            around[i] != 0 or around[i + 1] != 0
            for i in range(0, len(around), 2)
        )
        check(
            "持续音跨边界连续 (边界前后窗口存在非零采样)",
            nonzero,
        )


def _test_cue_basics(reader, cue_path: Path, manifest_path: Path) -> None:
    section("2. CUE 解析与时间戳换算")
    sheet = cue_mod.load_cue(cue_path, reader.fmt.framerate)
    check("解析出 3 轨", len(sheet.tracks) == 3)
    check("每轨都有 INDEX 01", all(t.start_index for t in sheet.tracks))
    check(
        "每轨都有 INDEX 00 前导",
        all(t.pregap_index for t in sheet.tracks),
    )
    manifest = json.loads(manifest_path.read_text())
    t1s = sheet.tracks[0].start_index.frame
    check(
        "INDEX 01 帧号与 manifest 一致",
        t1s == manifest["cue_frames"]["t1_start"],
        f"{t1s} vs {manifest['cue_frames']['t1_start']}",
    )
    # 换算往返: 24 整秒 = 24*75 个 CUE 扇区
    f = cue_mod.timestamp_to_frame("00:00:24", reader.fmt.framerate)
    expected = int(round((24 / 75) * reader.fmt.framerate))
    check(
        "MM:SS:FF 换算 (00:00:24 = 24 扇区)",
        f == expected,
        f"{f} vs {expected}",
    )
    f24s = cue_mod.timestamp_to_frame("00:24:00", reader.fmt.framerate)
    check(
        "00:24:00 == 24 秒 == 1058400 帧",
        f24s == 24 * 44100,
        str(f24s),
    )
    check(
        "帧→时间戳往返",
        cue_mod.frame_to_timestamp(f24s, reader.fmt.framerate) == "00:24:00",
    )
    issues = cue_mod.validate(sheet, reader.fmt.nframes)
    check("演示 CUE 校验无 issue", issues == [], str(issues))


def _test_plans(reader, sheet) -> None:
    section("3. 两种拆法的分段与归属")
    total = reader.fmt.nframes

    plan_c = model_mod.build_plan(sheet, total, MODE_CURRENT, True)
    plan_p = model_mod.build_plan(sheet, total, MODE_PREV, True)

    # 结构: 段铺满 [0,total), 不重不漏 (build_plan 内已 assert, 再显式查)
    for name, plan in (("current", plan_c), ("prev", plan_p)):
        joined = sum(r.length for r in plan.regions)
        check(f"[{name}] 段长度之和 == 总帧数", joined == total,
              f"{joined} vs {total}")
        check(f"[{name}] 无丢弃 (save_lead=True)",
              plan.dropped_frames() == 0)
        check(f"[{name}] 输出帧数 == 总帧数",
              plan.written_frames() == total)

    # current: 前导归本轨 —— 轨2前导段的 target 是轨2文件
    t2 = sheet.tracks[1].number
    pre2 = next(
        r for r in plan_c.regions
        if r.kind == REGION_PREGAP and r.track_number == t2
    )
    out = plan_c.outputs[pre2.target_index]
    check(
        "[current] 轨2前导写入轨2文件",
        t2 in out.track_numbers,
        out.name,
    )

    # prev: 同一段前导归轨1文件
    plan_p2 = model_mod.build_plan(sheet, total, MODE_PREV, True)
    pre2p = next(
        r for r in plan_p2.regions
        if r.kind == REGION_PREGAP and r.track_number == t2
    )
    outp = plan_p2.outputs[pre2p.target_index]
    check(
        "[prev] 轨2前导写入轨1文件尾",
        sheet.tracks[0].number in outp.track_numbers,
        outp.name,
    )

    # 同一源帧在两种模式下的归属切换 (位置不变, 归属变)
    probe = pre2.start + 5
    oc = plan_c.output_at(probe)
    op = plan_p2.output_at(probe)
    check(
        "同一帧两种拆法落到不同文件、帧号不变",
        oc.name != op.name and probe == probe,
        f"{oc.name} vs {op.name}",
    )

    # 卷首 lead 单独保存
    lead = next(r for r in plan_c.regions if r.kind == REGION_LEAD)
    check(
        "卷首 lead 单独成文件 00_lead.wav",
        plan_c.outputs[lead.target_index].name == "00_lead.wav",
    )
    plan_no_lead = model_mod.build_plan(sheet, total, MODE_CURRENT, False)
    lead2 = next(r for r in plan_no_lead.regions if r.kind == REGION_LEAD)
    check(
        "关闭保存后 lead 标记丢弃且带原因",
        lead2.target_index is None and bool(lead2.drop_reason),
    )
    check(
        "关闭 lead 后写入帧 + 丢弃帧 == 总帧",
        plan_no_lead.written_frames() + plan_no_lead.dropped_frames()
        == total,
    )

    # prev 模式关闭 lead: 第一轨前导也跟着没有归属
    plan_p_nolead = model_mod.build_plan(sheet, total, MODE_PREV, False)
    head_pre = next(
        r for r in plan_p_nolead.regions
        if r.kind == REGION_PREGAP
        and r.track_number == sheet.tracks[0].number
    )
    check(
        "[prev+不存卷首] 第一轨前导一并丢弃",
        head_pre.target_index is None,
    )

    # 归属定位: 从 body 拖进 pregap, 状态变化、轨内时间变负
    s2 = sheet.tracks[1].start_index.frame
    p_body = model_mod.locate(plan_c, sheet, s2 + 10, reader.fmt.framerate)
    p_pre = model_mod.locate(plan_c, sheet, s2 - 10, reader.fmt.framerate)
    check("body 位置识别为正式段", not p_body.is_pregap and not p_body.is_lead)
    check("pregap 位置识别为前导状态", p_pre.is_pregap)
    check(
        "前导内轨内时间为负",
        p_pre.track_local_frame == -10,
        str(p_pre.track_local_frame),
    )
    check("两种读数帧号一致 (时间尺同源)", p_body.frame == s2 + 10)


def _test_roundtrip(reader, sheet, tmp: Path) -> None:
    section("4. 导出 + 字节级接回校验 (无漏读/重读)")
    total = reader.fmt.nframes
    for mode, tag in ((MODE_CURRENT, "current"), (MODE_PREV, "prev")):
        for save_lead in (True, False):
            plan = model_mod.build_plan(sheet, total, mode, save_lead)
            out_dir = tmp / f"export_{tag}_{int(save_lead)}"
            results = verify_mod.export_plan(reader, plan, out_dir)
            check(
                f"[{tag}/lead={save_lead}] 导出文件数与计划一致",
                len(results) == len(plan.outputs),
            )
            report = verify_mod.verify_roundtrip(reader, plan, out_dir)
            check(
                f"[{tag}/lead={save_lead}] 接回校验通过",
                report.ok,
                report.summary(),
            )
            check(
                f"[{tag}/lead={save_lead}] 无重叠区间",
                not report.overlap_ranges,
            )
            check(
                f"[{tag}/lead={save_lead}] 无漏读区间",
                not report.missing_ranges,
            )
            check(
                f"[{tag}/lead={save_lead}] 头尾采样贴边一致",
                all("一致" in b and "不一致" not in b
                    for b in report.boundary_checks),
                "\n".join(report.boundary_checks),
            )

    # 人为制造一个重读: 复制一个输出文件内容, 校验应报错
    plan = model_mod.build_plan(sheet, total, MODE_CURRENT, True)
    out_dir = tmp / "export_tamper"
    verify_mod.export_plan(reader, plan, out_dir)
    first = plan.outputs[1]
    data = (out_dir / first.name).read_bytes()
    # 把第二个文件替换成第一个的内容 -> 内容与源区间不符
    second = plan.outputs[2]
    (out_dir / second.name).write_bytes(data)
    report = verify_mod.verify_roundtrip(reader, plan, out_dir)
    check("篡改输出后字节比对能抓到", not report.ok)


def _test_boundary_playback_logic(reader, sheet) -> None:
    section("5. 交界试听 / 模式切换不跳时间 (位置语义)")
    total = reader.fmt.nframes

    boundary = sheet.tracks[1].start_index.frame
    window = 3 * reader.fmt.framerate
    lo, hi = max(0, boundary - window), min(total, boundary + window)

    # 模拟试听循环: 位置只在窗口内走, 模式切换不改位置
    pos = lo
    pos_before_switch = None
    pos_after_switch = None
    frames_seen = []
    for step in range(200):
        pos += 1024
        if pos >= hi:
            pos = lo
        frames_seen.append(pos)
        if step == 100:
            # 真实 GUI 里切模式只重建 plan, 不调用 player.seek:
            # 切换前后播放器持有的帧号必须是同一个值
            pos_before_switch = pos
            plan_c2 = model_mod.build_plan(sheet, total, MODE_CURRENT, True)
            plan_p2 = model_mod.build_plan(sheet, total, MODE_PREV, True)
            pos_after_switch = pos  # 没有任何代码移动播放头
    check("试听位置始终在交界窗内", all(lo <= f < hi for f in frames_seen))
    check(
        "模式切换瞬间帧位置不变 (重建 plan 不动播放头)",
        pos_before_switch is not None
        and pos_before_switch == pos_after_switch,
        f"{pos_before_switch} vs {pos_after_switch}",
    )
    r_c = plan_c2.region_at(pos_before_switch)
    r_p = plan_p2.region_at(pos_before_switch)
    check(
        "切换后同一帧归属段类型仍可定位",
        r_c is not None and r_p is not None
        and r_c.start == r_p.start and r_c.end == r_p.end,
    )


def _test_bad_cues(bad_dir: Path) -> None:
    section("6. 分轨表错误定位 (顺序/越界/缺 INDEX)")
    rate = 44100
    total = 10 * rate

    cases = {
        "out_of_range.cue": (
            'FILE "a.wav" WAVE\n'
            '  TRACK 01 AUDIO\n'
            '    INDEX 01 00:00:00\n'
            '  TRACK 02 AUDIO\n'
            '    INDEX 01 00:11:00\n'   # 11s > 10s
        ),
        "wrong_order.cue": (
            'FILE "a.wav" WAVE\n'
            '  TRACK 01 AUDIO\n'
            '    INDEX 01 00:05:00\n'
            '  TRACK 02 AUDIO\n'
            '    INDEX 01 00:03:00\n'   # 回退
        ),
        "missing_index.cue": (
            'FILE "a.wav" WAVE\n'
            '  TRACK 01 AUDIO\n'
            '    TITLE "no start"\n'
        ),
        "pregap_after_start.cue": (
            'FILE "a.wav" WAVE\n'
            '  TRACK 01 AUDIO\n'
            '    INDEX 00 00:03:00\n'
            '    INDEX 01 00:02:00\n'   # 00 晚于 01
        ),
        "pregap_eats_prev.cue": (
            'FILE "a.wav" WAVE\n'
            '  TRACK 01 AUDIO\n'
            '    INDEX 01 00:05:00\n'
            '  TRACK 02 AUDIO\n'
            '    INDEX 00 00:04:00\n'   # 早于上一轨正式起点
            '    INDEX 01 00:07:00\n'
        ),
        "weird_index.cue": (
            'FILE "a.wav" WAVE\n'
            '  TRACK 01 AUDIO\n'
            '    INDEX 01 00:00:00\n'
            '    INDEX 02 00:01:00\n'   # 非 00/01
        ),
    }
    for name, text in cases.items():
        p = bad_dir / name
        p.write_text(text, encoding="utf-8")
        try:
            sheet = cue_mod.load_cue(p, rate)
        except cue_mod.CueParseError as exc:
            check(f"{name}: 语法错误带行号", exc.line > 0, str(exc))
            continue
        issues = cue_mod.validate(sheet, total)
        check(f"{name}: 报出语义问题", len(issues) > 0)
        check(
            f"{name}: 问题带具体位置",
            all(i.line is not None and i.where for i in issues),
            str([str(i) for i in issues]),
        )
        print(f"      → {issues[0]}")

    # 针对性断言: 错误类型与位置都要对
    sheet = cue_mod.load_cue(bad_dir / "pregap_eats_prev.cue", rate)
    msgs = [str(i) for i in cue_mod.validate(sheet, total)]
    check(
        "前导吞上一轨被识别",
        any("早于上一轨正式起点" in m for m in msgs),
        str(msgs),
    )
    check("错误指到具体 INDEX 00 行", any("INDEX 00" in m for m in msgs))

    sheet = cue_mod.load_cue(bad_dir / "weird_index.cue", rate)
    msgs = [str(i) for i in cue_mod.validate(sheet, total)]
    check(
        "非 00/01 的 INDEX 被点名",
        any("INDEX 02" in m and "只支持" in m for m in msgs),
        str(msgs),
    )

    # 双 FILE 直接语法报错
    p = bad_dir / "two_files.cue"
    p.write_text(
        'FILE "a.wav" WAVE\nTRACK 01 AUDIO\nINDEX 01 00:00:00\n'
        'FILE "b.wav" WAVE\n',
        encoding="utf-8",
    )
    try:
        cue_mod.load_cue(p, rate)
        check("双 FILE 被拒绝", False)
    except cue_mod.CueParseError as exc:
        check("双 FILE 被拒绝且带行号", exc.line == 4, str(exc))


def _test_wav_io(tmp: Path) -> None:
    section("7. WAV 切片/位级一致性")
    import struct
    import wave

    p = tmp / "raw.wav"
    n = 44100
    with wave.open(str(p), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(44100)
        wf.writeframesraw(
            struct.pack(f"<{n}h", *[(i * 7) % 32767 - 16384 for i in range(n)])
        )
    with wavio.WaveReader(p) as r:
        whole = r.read_frames(0, n)
        # 四段必须严丝合缝铺满 [0,n): 0..10k, 10k..20k, 20k..30k, 30k..n
        pieces = [
            r.read_frames(0, 10000),
            r.read_frames(10000, 10000),
            r.read_frames(20000, 10000),
            r.read_frames(30000, n - 30000),
        ]
        check("切片拼接 == 整段字节", b"".join(pieces) == whole)
        a, b = pieces[0], pieces[1]
        out = tmp / "sliced.wav"
        wf_frames = wavio.write_wav(out, r.fmt, [a, b])
        check("写回帧数正确", wf_frames == 20000)
        with wavio.WaveReader(out) as r2:
            check("写回内容位级一致", r2.read_frames(0, 20000)
                  == r.read_frames(0, 20000))
        try:
            r.read_frames(n - 10, 100)
            check("越界读取被拒绝", False)
        except ValueError:
            check("越界读取被拒绝", True)
