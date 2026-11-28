"""内置试音素材: 同一段输入里放齿音/保护目标、亮音和宽频击打, 便于对照.

所有素材为固定随机种子, 每次生成完全一致; 立体声版本只在右声道加入
提前 45ms 的齿音, 用来观察联动与两侧读数.
"""

from __future__ import annotations

import numpy as np

SAMPLES: dict[str, dict] = {
    "短齿音": {
        "key": "sib_short",
        "desc": "两段 75ms 的短齿音, 间隔 120ms; 用来验证保持时间能否跨过间隙.",
        "hint": "两段齿音之间压低不应回弹",
    },
    "长齿音": {
        "key": "sib_long",
        "desc": "一段 420ms 的拖长嘶声, 尾部逐渐减弱; 用来观察恢复曲线的形状.",
        "hint": "恢复段应平滑下滑, 不应有台阶",
    },
    "密集齿音": {
        "key": "sib_dense",
        "desc": "0.6s 内连续 5 次短齿音, 模拟一句话里的多个擦音.",
        "hint": "多次触发之间压低量应保持连续",
    },
    "亮音": {
        "key": "bright_tone",
        "desc": "一段 7.2kHz 的稳定亮音, 本来就要保留; 适合标成保护区.",
        "hint": "标为保护区后压低应为 0",
    },
    "宽频击打": {
        "key": "broadband_hit",
        "desc": "三下宽频瞬态 (带一点高频噪声), 不是齿音; 调整分辨强度应能放过它.",
        "hint": "调高分辨强度, 读数应显示被辨别放行",
    },
    "混合": {
        "key": "mixed",
        "desc": "齿音 + 亮音 + 宽频击打 + 一段保留的高频铺底, 一段素材覆盖全部对照.",
        "hint": "同一段输入里同时看误触发、保护区和导出",
    },
}

MATERIAL_ORDER = list(SAMPLES.keys())


def _band_noise(rng, n, sample_rate, lo, hi, mask=None):
    b = rng.normal(size=n)
    if mask is not None:
        b = b * mask
    spec = np.fft.rfft(b)
    freqs = np.fft.rfftfreq(n, 1.0 / sample_rate)
    spec[(freqs < lo) | (freqs > hi)] = 0.0
    return np.fft.irfft(spec, n)


def _envelope(n, sample_rate, t0, dur, shape="hann"):
    t = np.arange(n) / sample_rate
    m = (t >= t0) & (t < t0 + dur)
    if shape == "hann":
        env = np.sin(np.pi * np.clip((t - t0) / max(dur, 1e-9), 0, 1)) ** 2
    elif shape == "plateau":
        # 10ms 余弦淡入淡出, 中段保持 1
        att = np.clip((t - t0) / 0.01, 0, 1)
        rel = np.clip((t0 + dur - t) / 0.01, 0, 1)
        env = 0.5 - 0.5 * np.cos(np.pi * att)
        env *= 0.5 - 0.5 * np.cos(np.pi * rel)
        env *= m
    elif shape == "decay":
        env = np.exp(-np.clip(t - t0, 0, None) / max(dur / 3.0, 1e-9))
        env *= m
    else:
        env = np.ones(n)
    return m, env


def _sibilance(rng, n, sample_rate, t0, dur, amp=0.45, lo=5200, hi=9800):
    m, env = _envelope(n, sample_rate, t0, dur)
    noise = _band_noise(rng, n, sample_rate, lo, hi)
    return amp * noise * env * m


def _make(key: str, sample_rate: int, stereo: bool, duration: float = 3.0) -> np.ndarray:
    n = int(round(duration * sample_rate))
    rng = np.random.default_rng(20240517)
    t = np.arange(n) / sample_rate
    left = np.zeros(n)
    right = np.zeros(n)

    # 一个很轻的低频铺底, 让全频读数有意义, 同时不掩盖高频
    bed = 0.012 * np.sin(2 * np.pi * 110.0 * t) + 0.006 * np.sin(2 * np.pi * 220.0 * t)
    fade = np.clip(t / 0.05, 0, 1) * np.clip((duration - t) / 0.05, 0, 1)
    left += bed * fade
    right += bed * fade

    def put(sig, channel="both", delay_right=0.0):
        nonlocal left, right
        if channel in ("both", "L"):
            left += sig
        if channel in ("both", "R"):
            if delay_right > 0:
                d = int(round(delay_right * sample_rate))
                shifted = np.zeros_like(sig)
                shifted[d:] = sig[:-d] if d < n else 0
                right += shifted
            else:
                right += sig

    if key == "sib_short":
        put(_sibilance(rng, n, sample_rate, 0.55, 0.075, 0.48))
        put(_sibilance(rng, n, sample_rate, 0.745, 0.075, 0.40))
    elif key == "sib_long":
        sig = _sibilance(rng, n, sample_rate, 0.65, 0.42, 0.50)
        # 尾部自然减弱
        decay = np.clip(1.0 - (t - 0.65) / 0.75, 0.15, 1.0)
        put(sig * (t < 1.1) * decay + sig * (t >= 1.1))
    elif key == "sib_dense":
        rng2 = np.random.default_rng(7788)
        for i, t0 in enumerate([0.55, 0.645, 0.745, 0.855, 0.965]):
            put(_sibilance(rng2, n, sample_rate, t0, 0.07, 0.46 - i * 0.02))
    elif key == "bright_tone":
        m, _ = _envelope(n, sample_rate, 0.55, 1.0)
        tone = 0.16 * np.sin(2 * np.pi * 7200.0 * t) * m
        tone += 0.05 * np.sin(2 * np.pi * 9600.0 * t) * m
        put(tone)
    elif key == "broadband_hit":
        for t0, amp in [(0.55, 0.55), (1.25, 0.5), (1.95, 0.6)]:
            m, env = _envelope(n, sample_rate, t0, 0.035, shape="decay")
            hit = rng.normal(size=n) * env * m * amp
            # 补一点高频能量, 让它确实会惊动高频检测
            hit += 0.18 * _band_noise(rng, n, sample_rate, 4500, 11000) * env * m
            put(hit)
    elif key == "mixed":
        # 齿音
        put(_sibilance(rng, n, sample_rate, 0.5, 0.07, 0.48))
        put(_sibilance(rng, n, sample_rate, 0.7, 0.07, 0.42))
        # 本来要保留的高频铺底 (0.95 ~ 1.55s), 适合做保护区:
        # 高频连续但幅度低, 不超过默认触发门槛
        m, env = _envelope(n, sample_rate, 0.95, 0.6, shape="plateau")
        pad = (0.045 * _band_noise(rng, n, sample_rate, 6000, 10000)) * env * m
        put(pad)
        # 宽频击打
        for t0 in (1.8, 2.35):
            mm, envh = _envelope(n, sample_rate, t0, 0.035, shape="decay")
            hit = (rng.normal(size=n) * envh * mm * 0.55)
            hit += 0.18 * _band_noise(rng, n, sample_rate, 4500, 11000) * envh * mm
            put(hit)
    else:
        raise KeyError(key)

    if stereo:
        # 右声道齿音稍早: 制造"一侧先触发"的场景
        rng_r = np.random.default_rng(99001)
        right *= 1.0
        if key in ("sib_short", "sib_dense", "mixed"):
            early = _sibilance(rng_r, n, sample_rate, 0.505, 0.06, 0.34)
            right += early
        out = np.stack([left, right], axis=1)
        peak = float(np.max(np.abs(out)))
        if peak > 0.92:
            out *= 0.92 / peak
        return out

    out = left[:, None]
    peak = float(np.max(np.abs(out)))
    if peak > 0.92:
        out *= 0.92 / peak
    return out


def material(key: str, sample_rate: int = 48000, stereo: bool = False, duration: float = 3.0) -> np.ndarray:
    return _make(key, sample_rate, stereo, duration)


def material_by_label(label: str, sample_rate: int = 48000, stereo: bool = False) -> np.ndarray:
    info = SAMPLES[label]
    return material(info["key"], sample_rate, stereo)


def suggested_protection(label: str) -> list[tuple[float, float]]:
    if label == "亮音":
        return [(0.55, 1.55)]
    if label == "混合":
        return [(0.95, 1.55)]
    return []


def demo_settings_for(label: str):
    """每种素材给一组能直接看出差别的参数."""
    from .dsp import Settings

    base = Settings()
    if label == "宽频击打":
        return Settings(rejection=100.0, threshold_db=-40.0)
    if label == "亮音":
        return Settings(rejection=70.0, threshold_db=-44.0, protection=[(0.55, 1.55)])
    if label == "混合":
        return Settings(rejection=100.0, threshold_db=-34.0, protection=[(0.95, 1.55)])
    if label == "长齿音":
        return Settings(threshold_db=-46.0, hold_ms=120.0, release_ms=260.0, max_reduction_db=14.0)
    return base
