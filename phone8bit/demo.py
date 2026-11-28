"""不进图形界面也能快速对照三种八位量化的损失。

用法:
    .venv/bin/python -m phone8bit.demo            # 内置弱强样音
    .venv/bin/python -m phone8bit.demo xxx.wav    # 任意 WAV
"""

from __future__ import annotations

import sys

import numpy as np

from . import CODEC_IDS, CODEC_NAMES, TARGET_SAMPLE_RATE
from .analysis import segment_stats
from .g711 import decode, encode
from .signals import load_wav, make_demo


def main() -> int:
    if len(sys.argv) > 1:
        try:
            samples, src_rate, bits = load_wav(sys.argv[1])
        except Exception as exc:  # noqa: BLE001
            print(f"无法读取 {sys.argv[1]}: {exc}")
            return 2
        print(f"输入 {sys.argv[1]}: {src_rate} Hz/{bits}bit -> "
              f"{TARGET_SAMPLE_RATE} Hz, {samples.size} 采样")
    else:
        samples = make_demo()
        print(f"内置弱强样音: {samples.size} 采样 "
              f"({samples.size / TARGET_SAMPLE_RATE:.2f}s @ {TARGET_SAMPLE_RATE} Hz)")

    print(f"{'编码':<14}{'弱段平均误差':>14}{'强段平均误差':>14}"
          f"{'全段RMS':>12}{'最大误差':>10}")
    print("-" * 66)
    for codec in CODEC_IDS:
        codes = encode(codec, samples)
        recovered = decode(codec, codes)
        seg = segment_stats(samples, recovered)
        err = recovered.astype(np.int64) - samples.astype(np.int64)
        rms = float(np.sqrt((err.astype(np.float64) ** 2).mean()))
        weak = seg["weak"]["mean_abs"] if seg["weak"] else float("nan")
        strong = seg["strong"]["mean_abs"] if seg["strong"] else float("nan")
        print(f"{CODEC_NAMES[codec]:<12}{weak:>14.2f}{strong:>14.2f}"
              f"{rms:>12.2f}{int(np.abs(err).max()):>10}")

    print("\n解读: 压扩 (A律/μ律) 用强段更大的误差换取弱段小误差, "
          "弱声细节保留更好; 等间距量化误差恒定, 弱声容易整段归零。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
