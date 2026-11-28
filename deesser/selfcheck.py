"""内置自检: 用同一段输入批量对照误触发、保护区与导出结果.

用法:
    python -m deesser.selfcheck                 # 控制台报告 + 导出到 ./selfcheck_out
    python -m deesser.selfcheck --out /tmp/x    # 指定输出目录
    python -m deesser.selfcheck --stereo        # 同时跑立体声版本

每一步都打印可复核的数字: 触发次数、最大压低、被放过的帧、保护区内的
最大压低、导出后的采样率/帧数/对齐偏移.
"""

from __future__ import annotations

import argparse
import os
import sys

from .audio_io import FMT_PCM, WavData
from .dsp import render
from .export import save_processed
from .materials import MATERIAL_ORDER, demo_settings_for, material_by_label, suggested_protection


def _fmt_channels(stats) -> str:
    parts = []
    for c, s in enumerate(stats["channels"]):
        tag = "L" if len(stats["channels"]) == 2 and c == 0 else ("R" if len(stats["channels"]) == 2 else "单")
        parts.append(f"{tag}:触发 {s['triggers']}, 最大 {s['max_reduction_db']:.1f}dB, 放过 {s['rejected_frames']}帧")
    return " | ".join(parts)


def _max_gr_in(result, regions) -> float:
    if not regions:
        return 0.0
    t = result.trace_times
    vals = []
    for a, b in regions:
        m = (t >= a) & (t <= b)
        if m.any():
            vals.append(float(result.trace_gr_db[m].max()))
    return max(vals) if vals else 0.0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="齿音抑制试音台 · 批量自检")
    ap.add_argument("--out", default="selfcheck_out", help="导出目录 (默认 ./selfcheck_out)")
    ap.add_argument("--stereo", action="store_true", help="同时跑立体声版本")
    args = ap.parse_args(argv)

    os.makedirs(args.out, exist_ok=True)
    failures = 0
    print("=" * 78)
    print("齿音抑制试音台 · 自检报告")
    print(f"输出目录: {os.path.abspath(args.out)}")
    print("=" * 78)

    for label in MATERIAL_ORDER:
        variants = [False, True] if args.stereo else [False]
        for stereo in variants:
            x = material_by_label(label, 48000, stereo)
            wav = WavData(
                samples=x, sample_rate=48000, source_format=FMT_PCM,
                source_bits=24, source_channels=x.shape[1],
            )
            settings = demo_settings_for(label)
            res = render(x, 48000, settings)
            regions = settings.protection or suggested_protection(label)
            protected_gr = _max_gr_in(res, regions)
            name = f"{label}{'·立体声' if stereo else ''}"
            print(f"\n[{name}]  {res.duration:.2f}s  {res.sample_rate} Hz  {res.channels} 声道")
            print(f"  设置: 频带 {settings.band_lo:.0f}-{settings.band_hi:.0f}Hz, "
                  f"门槛 {settings.threshold_db:.0f}dB, 分辨 {settings.rejection:.0f}, "
                  f"保持 {settings.hold_ms:.0f}ms, 恢复 {settings.release_ms:.0f}ms, "
                  f"方式 {'只压频带' if settings.mode == 'band' else '压整声道'}")
            print(f"  检测: {_fmt_channels(res.stats)}")
            if regions:
                print(f"  保护区: {regions} -> 区内最大压低 {protected_gr:.2f} dB")
            # 关键断言: 保护区不应被压
            if regions and protected_gr > 0.6:
                print("  [失败] 保护区内仍有明显压低")
                failures += 1
            # 导出并核对
            out = os.path.join(args.out, f"{label}{'_stereo' if stereo else ''}_deessed.wav")
            info = save_processed(out, wav, res.processed)
            ok = info["rate_ok"] and info["frames_ok"] and info["channels_ok"] and info["lag_samples"] == 0
            print(f"  导出: {os.path.basename(out)} · {info['format']} · "
                  f"{info['sample_rate']} Hz · {info['frames']} 帧 · 对齐 {info['lag_samples']} 样本")
            if not ok:
                print("  [失败] 导出校验未通过")
                failures += 1
            out_rm = os.path.join(args.out, f"{label}{'_stereo' if stereo else ''}_removed.wav")
            save_processed(out_rm, wav, res.removed)

    print("\n" + "=" * 78)
    if failures:
        print(f"自检结束: {failures} 项未通过")
        return 1
    print("自检结束: 全部通过 (保护区内无压低, 导出采样率/帧数/对齐均正确)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
