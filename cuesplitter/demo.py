"""生成演示卷: 已知点声 + 跨边界持续音。

信号设计 (44.1kHz / 16-bit / 立体声):

* 全程铺一条安静的 220Hz 正弦持续音, 它穿过每一条 INDEX 00/01 边界,
  拆开后若有漏读/重读, 接回处会出现相位台阶或样本重复 —— verify 用它
  做严格的字节级接回检查。
* 在 *已知帧* 上打 10ms 的 880Hz 点声 (左右声道同相), 其中若干点正好
  落在边界帧上。点声位置写进 manifest, 供测试核对。
* 所有 CUE 时间点都取 588 帧 (= 0.75fps 下 1 个 CUE 扇区) 的整数倍,
  保证 CUE 时间戳与采样帧一一对应、无换算舍入。
"""

from __future__ import annotations

import json
import math
import struct
import wave
from dataclasses import dataclass
from pathlib import Path

SR = 44100
CUE_FRAME = 588  # 44100 / 75
BLIP_HZ = 880.0
SUSTAIN_HZ = 220.0
BLIP_FRAMES = 441       # 10 ms
SUSTAIN_GAIN = 0.08     # 持续音很轻, 点声明显
BLIP_GAIN = 0.55


@dataclass(frozen=True)
class DemoSpec:
    total_frames: int
    cue_frames: dict[str, int]      # 命名的 CUE 点
    blip_frames: tuple[int, ...]    # 点声起始帧 (含边界点)


def default_spec() -> DemoSpec:
    """三轨演示卷, 每处边界两侧都有可核对的标记。

    总长 4 分钟, 保证 2~3 秒的交界试听窗在中间边界处两侧都收得住,
    不会整卷都落在窗内。所有时间点取整秒 (整秒帧 = sec*44100,
    天然是 588 的 75 倍, 与 CUE 扇区网格精确对齐)。
    """
    def at(second: int) -> int:
        frame = second * SR
        assert frame % CUE_FRAME == 0
        return frame

    cf = {
        "t1_pregap": at(6),     # 00:00:06
        "t1_start": at(12),     # 00:00:12
        "t2_pregap": at(120),   # 00:02:00
        "t2_start": at(126),    # 00:02:06
        "t3_pregap": at(186),   # 00:03:06
        "t3_start": at(192),    # 00:03:12
    }
    total = at(240)             # 00:04:00
    blips = (
        at(2),                          # 卷首 lead 内
        cf["t1_pregap"],                # 正好打在前导起点
        cf["t1_start"],                 # 边界帧
        cf["t1_start"] + 300,           # 边界内侧 300 帧
        cf["t2_pregap"] - 300,          # 前导外侧 300 帧
        cf["t2_start"],                 # 边界帧
        (cf["t2_start"] + cf["t3_pregap"]) // 2,  # 轨2主体中部
        cf["t3_pregap"],
        cf["t3_start"] - 1,             # 紧贴边界前一帧
        cf["t3_start"],                 # 边界帧
        total - 500,                    # 卷尾附近
    )
    return DemoSpec(total_frames=total, cue_frames=cf, blip_frames=blips)


def _frame_to_cue_ts(frame: int) -> str:
    assert frame % CUE_FRAME == 0, "演示点未对齐 588 帧网格"
    sectors = frame // CUE_FRAME
    minutes, rest = divmod(sectors, 60 * 75)
    seconds, frac = divmod(rest, 75)
    return f"{minutes:02d}:{seconds:02d}:{frac:02d}"


def build_cue_text(spec: DemoSpec, wav_name: str) -> str:
    c = spec.cue_frames
    lines = [
        'TITLE "CueSplitter Demo Album"',
        'PERFORMER "Demo"',
        f'FILE "{wav_name}" WAVE',
        '  TRACK 01 AUDIO',
        '    TITLE "First Song"',
        f'    INDEX 00 {_frame_to_cue_ts(c["t1_pregap"])}',
        f'    INDEX 01 {_frame_to_cue_ts(c["t1_start"])}',
        '  TRACK 02 AUDIO',
        '    TITLE "Second Song"',
        f'    INDEX 00 {_frame_to_cue_ts(c["t2_pregap"])}',
        f'    INDEX 01 {_frame_to_cue_ts(c["t2_start"])}',
        '  TRACK 03 AUDIO',
        '    TITLE "Third Song"',
        f'    INDEX 00 {_frame_to_cue_ts(c["t3_pregap"])}',
        f'    INDEX 01 {_frame_to_cue_ts(c["t3_start"])}',
        "",
    ]
    return "\n".join(lines)


def _blip_window(n: int) -> float:
    """点声包络: 汉宁窗, 避免点声自己产生爆音干扰边界判断。"""
    if n >= BLIP_FRAMES:
        return 0.0
    return 0.5 - 0.5 * math.cos(2 * math.pi * n / BLIP_FRAMES)


def render_pcm16(spec: DemoSpec) -> bytes:
    """渲染整卷 PCM16 交错立体声字节。"""
    n = spec.total_frames
    # 预计算每个帧的点声增益 (绝大多数帧为 0)
    blip_gain = [0.0] * n
    for start in spec.blip_frames:
        for k in range(BLIP_FRAMES):
            f = start + k
            if 0 <= f < n:
                # 同帧若有重叠点声取较大者 (演示里不会重叠)
                g = BLIP_GAIN * _blip_window(k)
                blip_gain[f] = max(blip_gain[f], g)

    omega_s = 2 * math.pi * SUSTAIN_HZ / SR
    omega_b = 2 * math.pi * BLIP_HZ / SR
    out = bytearray(n * 4)
    # 分块打包, 避免百万次 struct.pack 调用
    block = 4096
    for base in range(0, n, block):
        vals: list[int] = []
        for f in range(base, min(base + block, n)):
            sustain = SUSTAIN_GAIN * math.sin(omega_s * f)
            blip = blip_gain[f] * math.sin(omega_b * (f - _nearest_blip(f, spec)))
            v = max(-1.0, min(1.0, sustain + blip))
            sample = int(round(v * 32767))
            vals.extend((sample, sample))
        struct.pack_into(f"<{len(vals)}h", out, base * 4, *vals)
    return bytes(out)


def _nearest_blip(frame: int, spec: DemoSpec) -> int:
    """找该帧所属点声的起点 (相位连续用)。"""
    best = spec.blip_frames[0]
    for start in spec.blip_frames:
        if start <= frame < start + BLIP_FRAMES:
            return start
        if abs(frame - start) < abs(frame - best):
            best = start
    return best


def generate_demo(out_dir: str | Path) -> dict[str, Path]:
    """在 ``out_dir`` 生成 wav + cue + manifest, 返回路径字典。"""
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    spec = default_spec()
    wav_path = out / "demo_album.wav"
    cue_path = out / "demo_album.cue"
    manifest_path = out / "demo_manifest.json"

    pcm = render_pcm16(spec)
    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframesraw(pcm)

    cue_path.write_text(
        build_cue_text(spec, wav_path.name), encoding="utf-8"
    )
    manifest = {
        "sample_rate": SR,
        "channels": 2,
        "sampwidth": 2,
        "total_frames": spec.total_frames,
        "cue_frames": spec.cue_frames,
        "blip_frames": list(spec.blip_frames),
        "blip_frames_len": BLIP_FRAMES,
        "sustain_hz": SUSTAIN_HZ,
        "blip_hz": BLIP_HZ,
    }
    manifest_path.write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    return {"wav": wav_path, "cue": cue_path, "manifest": manifest_path}
