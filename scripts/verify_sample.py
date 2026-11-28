#!/usr/bin/env python3
"""一键验证: 生成样片 -> 检测 -> 全确认 -> 导出 -> 重开核对。

用法:
    python scripts/verify_sample.py [工作目录]
    python -I scripts/verify_sample.py /path/to/empty_workdir   # 隔离模式处理外部目录

所有检查打印 PASS/FAIL, 任一失败则进程以非零码退出。
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from badpixel.detect import analyze_video
from badpixel.export import export_video
from badpixel.model import DefectTable
from badpixel.repair import repair_frame
from badpixel.sample import decode_frame_index, generate_sample
from badpixel.video import probe, read_frame

TRUE_HOT = {(0, 10), (319, 30), (319, 31), (160, 40)}
TRUE_DARK = {(318, 120)}
TRUE_ALL = TRUE_HOT | TRUE_DARK
SWEEP_BAND = {(x, 180) for x in range(40, 281)}
OBJECT_PIXELS = {(x, y) for y in (59, 60, 61) for x in (59, 60, 61)}
OBJECT_PIXELS |= {(x, y) for y in range(68, 72) for x in range(198, 202)}

results: list[tuple[str, bool, str]] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    results.append((name, ok, detail))
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f"  ({detail})" if detail else ""))


def main(workdir: Path) -> int:
    workdir.mkdir(parents=True, exist_ok=True)
    src = workdir / "sample.mp4"
    fixed = workdir / "sample_fixed.mkv"  # 无损, 逐像素核对

    generate_sample(src)
    meta = probe(src)

    # 1. 检测: 真值全中、零误报
    defects, objects, highlights, _, indices = analyze_video(str(src))
    coords = {d.key for d in defects}
    check("all_true_defects_found", TRUE_ALL <= coords, f"缺失={sorted(TRUE_ALL - coords)}")
    check("no_defect_on_moving_highlight", not (SWEEP_BAND & coords))
    check("no_defect_on_stationary_objects", not (OBJECT_PIXELS & coords))
    check("highlight_event_recorded", bool(highlights) and highlights[0]["frame_end"] > 0)
    check("stationary_objects_recorded", len(objects) >= 2)

    # 2. seek 精确性
    seek_ok = all(decode_frame_index(read_frame(src, i)) == i for i in (0, 1, 11, 36, 71))
    check("seek_exact", seek_ok)

    # 3. 全确认后导出 (保留一个 rejected 验证否决点不被擦)
    table = DefectTable(str(src), meta.width, meta.height, meta.frame_count, meta.fps,
                        objects=objects, highlights=highlights)
    for i, d in enumerate(defects):
        d.status = "rejected" if i == 0 else "confirmed"
        table.add(d)
    rejected = {d.key for d in table.points_by_status(("rejected",))}
    export_video(table, fixed)

    # 4. 时间轴与音轨
    out_meta = probe(fixed)
    check("frame_count_preserved", out_meta.frame_count == meta.frame_count,
          f"{out_meta.frame_count} vs {meta.frame_count}")
    check("fps_preserved", abs(out_meta.fps - meta.fps) < 0.01)
    check("audio_preserved", out_meta.has_audio and out_meta.audio_codec == "aac")

    # 5. 预览与导出坐标一致 + 否决点不动
    coord_ok = rej_ok = True
    target_coords = [(d.x, d.y) for d in table.target_points()]
    for idx in (0, 40, 71):
        src_frame = read_frame(src, idx)
        preview, _ = repair_frame(src_frame, table)
        exported = read_frame(fixed, idx)
        for (x, y) in target_coords:
            if not np.array_equal(preview[y, x], exported[y, x]):
                coord_ok = False
        for (x, y) in rejected:
            if not np.array_equal(exported[y, x], src_frame[y, x]):
                rej_ok = False
    check("preview_export_coords", coord_ok)
    check("rejected_points_untouched", rej_ok)

    # 6. 误擦检查: 反光带 + 固定物件在无损导出前后逐像素不变
    no_erase = True
    for idx in (0, 20, 40, 60, 71):
        before = read_frame(src, idx)
        after = read_frame(fixed, idx)
        for (x, y) in SWEEP_BAND | OBJECT_PIXELS:
            if np.abs(before[y, x].astype(int) - after[y, x].astype(int)).max() > 0:
                no_erase = False
                break
    check("no_false_erase", no_erase)

    # 7. 相邻双坏点不互相捐赠: 修复值应接近背景 (~60-130), 不会是 255
    f40 = read_frame(fixed, 40)
    pair_vals = [int(f40[y, x].mean()) for (x, y) in ((319, 30), (319, 31))]
    check("adjacent_defects_no_cross_donation", all(v < 200 for v in pair_vals),
          f"修复后灰度={pair_vals}")

    # 8. 音轨末端未被切割: PCM 样本数比较
    import subprocess
    def pcm(path: Path) -> np.ndarray:
        p = subprocess.run(
            ["ffmpeg", "-v", "error", "-i", str(path), "-f", "s16le",
             "-ac", "1", "-ar", "44100", "-"],
            capture_output=True, check=True,
        )
        return np.frombuffer(p.stdout, dtype=np.int16)
    a, b = pcm(src), pcm(fixed)
    audio_ok = (
        abs(len(a) - len(b)) < 44100 * 0.05
        and np.sqrt(np.mean(b.astype(float) ** 2))
        > 0.05 * np.sqrt(np.mean(a.astype(float) ** 2))
    )
    check("audio_tail_not_cut", audio_ok, f"样本 {len(a)} -> {len(b)}")

    failed = [n for n, ok, _ in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} 项通过"
          + (f"; 失败: {failed}" if failed else "; 全部通过"))
    print(f"样片: {src}\n修复: {fixed}")
    return 1 if failed else 0


if __name__ == "__main__":
    wd = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / "workdir"
    raise SystemExit(main(wd))
