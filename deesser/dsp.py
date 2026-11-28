"""齿音检测与增益压制的核心 DSP.

处理链:
  1. 短时傅里叶分析, 分别得到目标高频带能量与全频能量
  2. 由目标带电平、触发门槛、全频/高频差共同决定触发强度
  3. 保持 (hold) + 快启动/慢恢复的非对称平滑, 生成增益衰减曲线
  4. 保护区把衰减曲线拉回 0
  5. 只压目标频带用零相位 FIR 互补分频, 压整个声道直接乘增益
所有滤波均为零相位 (filtfilt / 前向-反向), 输出与输入逐样本对齐, 不引入延迟.
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace

import numpy as np
from scipy.signal import filtfilt, firwin, lfilter

EPS = 1e-12
MODE_BAND = "band"
MODE_FULL = "full"


@dataclass
class Settings:
    band_lo: float = 4500.0
    band_hi: float = 9500.0
    threshold_db: float = -42.0
    rejection: float = 55.0  # 0..100, 越大越严格地区分全频事件
    max_reduction_db: float = 12.0
    attack_ms: float = 2.5
    release_ms: float = 160.0
    hold_ms: float = 140.0
    mode: str = MODE_BAND
    linked: bool = True
    protection: list[tuple[float, float]] = field(default_factory=list)

    def sanitized(self, sample_rate: int, duration: float) -> "Settings":
        lo = float(np.clip(self.band_lo, 500.0, sample_rate * 0.45))
        hi = float(np.clip(self.band_hi, lo + 200.0, sample_rate * 0.49))
        regions = []
        for a, b in self.protection:
            a, b = sorted((float(a), float(b)))
            a = max(0.0, min(a, duration))
            b = max(0.0, min(b, duration))
            if b - a > 1e-4:
                regions.append((a, b))
        regions.sort()
        merged: list[tuple[float, float]] = []
        for a, b in regions:
            if merged and a <= merged[-1][1] + 1e-6:
                merged[-1] = (merged[-1][0], max(merged[-1][1], b))
            else:
                merged.append((a, b))
        return replace(
            self,
            band_lo=lo,
            band_hi=hi,
            threshold_db=float(np.clip(self.threshold_db, -80.0, -3.0)),
            rejection=float(np.clip(self.rejection, 0.0, 100.0)),
            max_reduction_db=float(np.clip(self.max_reduction_db, 0.0, 30.0)),
            attack_ms=float(np.clip(self.attack_ms, 0.2, 50.0)),
            release_ms=float(np.clip(self.release_ms, 5.0, 800.0)),
            hold_ms=float(np.clip(self.hold_ms, 0.0, 400.0)),
            mode=MODE_FULL if self.mode == MODE_FULL else MODE_BAND,
            protection=merged,
        )


@dataclass
class Result:
    sample_rate: int
    original: np.ndarray  # (N, C)
    processed: np.ndarray
    removed: np.ndarray
    settings: Settings
    times: np.ndarray  # 分析帧中心时间 (秒)
    hf_db: np.ndarray  # (F, C)
    full_db: np.ndarray
    rel_db: np.ndarray
    tilt_db: np.ndarray  # (F, C) 高频与低频的谱密度差, 用于区分宽频事件
    gr_db: np.ndarray  # (F, C) 应用后的压低量, 正数 dB
    triggered: np.ndarray  # (F, C) 实际触发
    rejected: np.ndarray  # (F, C) 高频够响但被判为全频事件而放过
    trace_times: np.ndarray
    trace_gr_db: np.ndarray  # (S, C)
    stats: dict

    @property
    def duration(self) -> float:
        return self.original.shape[0] / float(self.sample_rate)

    @property
    def channels(self) -> int:
        return self.original.shape[1]

    def gr_at(self, t: float, channel: int = 0) -> float:
        if self.trace_times.size == 0:
            return 0.0
        return float(np.interp(t, self.trace_times, self.trace_gr_db[:, channel]))

    def hf_at(self, t: float, channel: int = 0) -> float:
        if self.times.size == 0:
            return -120.0
        return float(np.interp(t, self.times, self.hf_db[:, channel]))

    def full_at(self, t: float, channel: int = 0) -> float:
        if self.times.size == 0:
            return -120.0
        return float(np.interp(t, self.times, self.full_db[:, channel]))


def _analysis_params(sample_rate: int) -> tuple[int, int, np.ndarray]:
    n_fft = 1024 if sample_rate <= 56000 else 2048
    hop = max(64, n_fft // 4)
    win = np.hanning(n_fft + 1)[:-1]  # 周期 Hann
    return n_fft, hop, win


def _frame_power(x: np.ndarray, n_fft: int, hop: int, win: np.ndarray) -> np.ndarray:
    """返回 (F, B) 的功率谱; 帧中心与样本 i*hop 对齐 (零相位补边)."""
    n = x.shape[0]
    pad = n_fft // 2
    if n < 2:
        x = np.pad(x, (0, 2 - n))
    padded = np.pad(x, (pad, pad + n_fft), mode="reflect" if n > pad else "constant")
    frames = np.lib.stride_tricks.sliding_window_view(padded, n_fft)[::hop]
    spec = np.fft.rfft(frames * win[None, :], axis=1)
    return (spec.real ** 2 + spec.imag ** 2).astype(np.float64)


def _stft_levels(x: np.ndarray, sample_rate: int, band_lo: float, band_hi: float) -> tuple:
    """返回帧时间, 目标带电平, 全频电平, 高频与低频的谱密度差, hop.

    谱密度差 = 目标带每 Hz 平均功率 - 300~1500Hz 每 Hz 平均功率.
    齿音、镲片的能量几乎都在高频, 该值在 0 附近; 宽频击打在高频和低频上
    摊得一样厚, 该值是一大块负数. 只看总电平差无法区分这两者.
    """
    n_fft, hop, win = _analysis_params(sample_rate)
    power = _frame_power(x, n_fft, hop, win)
    freqs = np.fft.rfftfreq(n_fft, 1.0 / sample_rate)
    band = (freqs >= band_lo) & (freqs <= band_hi)
    full = (freqs >= 90.0) & (freqs <= min(sample_rate * 0.45, max(band_hi, 16000.0)))
    low = (freqs >= 300.0) & (freqs <= 1500.0) & (freqs < band_lo)
    if not low.any():
        low = (freqs >= 90.0) & (freqs < band_lo)
    norm = (win.sum() / 2.0) ** 2
    hf = 10.0 * np.log10(np.maximum(power[:, band].sum(axis=1), EPS) / norm)
    total = 10.0 * np.log10(np.maximum(power[:, full].sum(axis=1), EPS) / norm)
    hf_density = 10.0 * np.log10(
        np.maximum(power[:, band].mean(axis=1), EPS) / norm
    )
    low_density = 10.0 * np.log10(
        np.maximum(power[:, low].mean(axis=1), EPS) / norm
    )
    tilt = hf_density - low_density
    times = np.arange(power.shape[0], dtype=np.float64) * hop / sample_rate
    return times, hf, total, tilt, hop


def _rel_floor(rejection: float) -> float:
    """高频与低频的谱密度差门槛.

    实测参考 (高频带 4.5~9.5kHz):
      纯齿音 / 镲片       约  +100 dB
      白噪声般的宽频击打   约   0 dB
      纯低频鼓           约  -70 dB
    rejection=0 时几乎不过滤, 100 时只放过高频明显占主导的瞬间.
    """
    start, end = -12.0, 55.0
    return start + (end - start) * (rejection / 100.0)


def _frame_reduction(
    hf: np.ndarray,
    tilt: np.ndarray,
    hold_frames: int,
    settings: Settings,
    protected: np.ndarray | None = None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """帧级: 返回 (保持后的压低量 dB, 触发帧, 被当作宽频放过的帧)."""
    floor = _rel_floor(settings.rejection)
    gate = 1.0 / (1.0 + np.exp(-np.clip((tilt - floor) / 3.0, -30, 30)))
    over = hf - settings.threshold_db
    drive = np.clip(over / 6.0, 0.0, 1.0)
    raw = settings.max_reduction_db * drive * gate
    if protected is not None:
        raw = np.where(protected, 0.0, raw)

    # 真正算一次"齿音"的帧: 高频过门槛, 且高频明显主导
    event = (over > 0.0) & (gate >= 0.5) & (raw > 0.25)
    if protected is not None:
        event = event & ~protected
    held_active = _hold_any(event, hold_frames)
    target = hold_peak_curve(raw, hold_frames)
    rejected = (over > 0.0) & (gate < 0.5) & ~held_active
    if protected is not None:
        rejected = rejected & ~protected
    return target, event, rejected


def _hold_any(on: np.ndarray, hold_frames: int) -> np.ndarray:
    """过去 hold 窗口内是否出现过触发 (含当前帧)."""
    if hold_frames <= 1 or on.size == 0:
        return np.asarray(on, dtype=bool).copy()
    cum = np.cumsum(on.astype(np.int64))
    idx = np.arange(on.size)
    lo = np.maximum(0, idx - hold_frames)
    prev = np.where(lo > 0, cum[lo - 1], 0)
    return (cum - prev) > 0


def hold_peak_curve(target: np.ndarray, hold_frames: int) -> np.ndarray:
    """帧级保持: 过去 hold 窗口内的最大值, 连续两次嘶声之间不会回弹."""
    if hold_frames <= 1 or target.size == 0:
        return target
    held = target.copy()
    for j in range(1, hold_frames):
        np.maximum(held[j:], target[:-j], out=held[j:])
    return held


def smooth_samples(target: np.ndarray, sample_rate: int, attack_ms: float, release_ms: float) -> np.ndarray:
    """样点级非对称平滑: 快启动 + 慢恢复.

    保持时间由帧级 hold 曲线负责, 这里只做时间常数平滑. 恢复段为指数衰减,
    在包络图上平缓下滑, 不会出现台阶.
    """
    a_att = float(np.exp(-1.0 / max(1.0, attack_ms * 0.001 * sample_rate)))
    a_rel = float(np.exp(-1.0 / max(1.0, release_ms * 0.001 * sample_rate)))
    attack = lfilter([1.0 - a_att], [1.0, -a_att], target, axis=0)
    release = lfilter([1.0 - a_rel], [1.0, -a_rel], target, axis=0)
    return np.maximum(attack, release)



def _interp_to_samples(frame_vals: np.ndarray, times: np.ndarray, n: int, sample_rate: int) -> np.ndarray:
    if frame_vals.shape[0] == 1:
        return np.repeat(frame_vals, n, axis=0)
    t = np.arange(n, dtype=np.float64) / sample_rate
    out = np.empty((n, frame_vals.shape[1]), dtype=np.float64)
    for c in range(frame_vals.shape[1]):
        out[:, c] = np.interp(t, times, frame_vals[:, c])
    return out


def _protection_mask(n: int, sample_rate: int, regions: list[tuple[float, float]]) -> np.ndarray:
    """样点级保护系数: 区间内为 0, 区间外为 1, 过渡放在区间外各 10ms."""
    mask = np.ones(n, dtype=np.float64)
    if not regions:
        return mask
    ramp = max(1, int(0.010 * sample_rate))
    t = np.arange(n, dtype=np.float64) / sample_rate
    for a, b in regions:
        # 淡入从 a-ramp 开始, 到 a 时已完全进入保护区; 淡出到 b+ramp 结束
        fade = np.clip((t - (a - ramp / sample_rate)) / (ramp / sample_rate), 0.0, 1.0)
        fade *= np.clip(((b + ramp / sample_rate) - t) / (ramp / sample_rate), 0.0, 1.0)
        fade = 0.5 - 0.5 * np.cos(np.pi * fade)  # 平滑的 0..1
        mask = np.minimum(mask, 1.0 - fade)
    return mask


def _frame_protection_mask(times: np.ndarray, regions: list[tuple[float, float]], pad: float) -> np.ndarray:
    """帧级保护区标记: True 表示该帧在保护区内 (不压制)."""
    mask = np.zeros(times.shape[0], dtype=bool)
    for a, b in regions:
        mask |= (times >= a - pad) & (times <= b + pad)
    return mask


def _band_split(x: np.ndarray, sample_rate: int, cutoff: float) -> tuple[np.ndarray, np.ndarray]:
    """零相位互补分频: low + high == x."""
    cutoff = float(np.clip(cutoff, 200.0, sample_rate * 0.45))
    taps = int(min(6001, max(257, 2 * int(sample_rate * 0.02) + 1)))
    taps |= 1
    fir = firwin(taps, cutoff, window=("kaiser", 8.0), fs=sample_rate)
    n = x.shape[0]
    padlen = min(3 * taps, max(0, n - 1))
    if padlen < 1 or n < 16:
        # 极短音频: 退化为简单一阶分频, 仍保持零相位
        alpha = float(np.exp(-2 * np.pi * cutoff / sample_rate))
        low = lfilter([1 - alpha], [1, -alpha], x, axis=0)
        low = lfilter([1 - alpha], [1, -alpha], low[::-1], axis=0)[::-1]
        return low, x - low
    low = filtfilt(fir, [1.0], x, axis=0, padlen=padlen)
    return low, x - low


def _trace(sample_gr: np.ndarray, sample_rate: int, channels: int) -> tuple[np.ndarray, np.ndarray]:
    step = max(1, int(sample_rate * 0.002))  # 2 ms
    idx = np.arange(0, sample_gr.shape[0], step)
    return idx / float(sample_rate), sample_gr[idx]


def auto_threshold(hf_db: np.ndarray) -> float:
    vals = hf_db[np.isfinite(hf_db)]
    if vals.size == 0:
        return -42.0
    med = float(np.percentile(vals, 50))
    hi = float(np.percentile(vals, 99.5))
    thr = med + 0.55 * max(hi - med, 3.0)
    return float(np.clip(thr, -72.0, -12.0))


def render(samples: np.ndarray, sample_rate: int, settings: Settings) -> Result:
    """完整渲染. samples: (N,) 或 (N, C), float, C<=2."""
    x = np.asarray(samples, dtype=np.float64)
    if x.ndim == 1:
        x = x[:, None]
    if x.ndim != 2 or x.shape[1] not in (1, 2):
        raise ValueError("只支持单声道或立体声")
    n, channels = x.shape
    duration = n / float(sample_rate)
    s = settings.sanitized(sample_rate, duration)

    times = None
    hf_parts = []
    full_parts = []
    tilt_parts = []
    hop = 1
    for c in range(channels):
        t, hf, total, tilt, hop = _stft_levels(x[:, c], sample_rate, s.band_lo, s.band_hi)
        if times is None:
            times = t
        hf_parts.append(hf)
        full_parts.append(total)
        tilt_parts.append(tilt)
    hf_db = np.stack(hf_parts, axis=1)
    full_db = np.stack(full_parts, axis=1)
    tilt_db = np.stack(tilt_parts, axis=1)
    rel_db = hf_db - full_db

    reject_mask = _frame_protection_mask(
        times, s.protection, pad=0.5 * _analysis_params(sample_rate)[0] / sample_rate + hop / sample_rate
    )
    # 样点级也走一遍保护衰减, 避免平滑滤波器把边界外 (保护区外) 的压低量
    # 渗进保护区开头几个毫秒
    prot_mask = _protection_mask(n, sample_rate, s.protection)

    hold_frames = int(round(s.hold_ms * 0.001 * sample_rate / max(1, hop)))
    targets = []
    trig_parts = []
    rej_parts = []
    for c in range(channels):
        tgt, trig, rej = _frame_reduction(
            hf_db[:, c], tilt_db[:, c], hold_frames, s, protected=reject_mask
        )
        # 保持放在帧级: 连续两次嘶声之间不会回弹; 保护区内不参与保持
        tgt = hold_peak_curve(tgt, hold_frames)
        tgt = np.where(reject_mask, 0.0, tgt)
        targets.append(tgt)
        trig_parts.append(trig)
        rej_parts.append(rej)
    target = np.stack(targets, axis=1)
    triggered = np.stack(trig_parts, axis=1)
    rejected = np.stack(rej_parts, axis=1)

    # 帧级 -> 样点级. 保持放在帧级 (由 hold_frames 控制), 再做非对称平滑.
    # 全程零相位, 曲线与原波形在时间上逐点对应.
    gr = _interp_to_samples(target, times, n, sample_rate)
    gr = smooth_samples(gr, sample_rate, s.attack_ms, s.release_ms)
    gr = np.clip(gr, 0.0, s.max_reduction_db)
    gr *= prot_mask[:, None]

    # 立体声联动: 两侧使用同一个压低量, 声像不漂移; 取两侧较大值,
    # 这样一侧先触发时另一侧同步跟随, 而不是互相拖住.
    if channels == 2 and s.linked:
        common = np.maximum(gr[:, 0], gr[:, 1])
        gr = np.stack([common, common], axis=1)

    gain = 10.0 ** (-gr / 20.0)
    if s.mode == MODE_BAND:
        processed = np.empty_like(x)
        for c in range(channels):
            low, high = _band_split(x[:, c], sample_rate, s.band_lo)
            processed[:, c] = low + gain[:, c] * high
    else:
        processed = gain * x
    removed = x - processed

    # 分析曲线上的实际压低量 (供绘图与读数)
    frame_gr = np.empty_like(target)
    for c in range(channels):
        frame_gr[:, c] = np.interp(times, np.arange(n) / sample_rate, gr[:, c])

    trace_t, trace_gr = _trace(gr, sample_rate, channels)

    stats = _stats(triggered, rejected, gr, times, sample_rate, s, channels, duration)
    return Result(
        sample_rate=sample_rate,
        original=x,
        processed=processed,
        removed=removed,
        settings=s,
        times=times,
        hf_db=hf_db,
        full_db=full_db,
        rel_db=rel_db,
        tilt_db=tilt_db,
        gr_db=frame_gr,
        triggered=triggered,
        rejected=rejected,
        trace_times=trace_t,
        trace_gr_db=trace_gr,
        stats=stats,
    )


# ---------------------------------------------------------------- 精修区间的分析 / 渲染


def analyze_region(
    samples: np.ndarray,
    sample_rate: int,
    settings: Settings,
    t0: float,
    t1: float,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """对 [t0, t1] 重新跑一遍检测+压制, 返回:
    (细分网格时间, 该区间内的压低量, 该区间内的触发标记, 完整重算长度).
    视图与试听都用这份结果, 保证"放大看到的就是听到的".
    """
    x = np.asarray(samples, dtype=np.float64)
    if x.ndim == 1:
        x = x[:, None]
    n_total = x.shape[0]
    sr = sample_rate
    t0 = float(np.clip(t0, 0.0, n_total / sr))
    t1 = float(np.clip(t1, t0, n_total / sr))
    # 前后各留出 120ms, 让滤波器和恢复曲线有足够的上下文
    pad = 0.12
    a = max(0.0, t0 - pad)
    b = min(n_total / sr, t1 + pad)
    i0 = int(round(a * sr))
    i1 = int(round(b * sr))
    seg = x[i0:i1]
    if seg.shape[0] < 64:
        seg = x[max(0, i0 - 64): min(n_total, i1 + 64)]
        i0 = max(0, i0 - 64)
    res = render(seg, sr, settings)
    offset = i0 / float(sr)
    return res.trace_times + offset, res.trace_gr_db, res.triggered, res.times + offset, res.rejected


def _stats(triggered, rejected, gr, times, sample_rate, s, channels, duration) -> dict:
    per = []
    hop = times[1] - times[0] if times.size > 1 else 1.0 / sample_rate
    for c in range(channels):
        mask = triggered[:, c]
        count = 0
        prev = False
        for v in mask:
            if v and not prev:
                count += 1
            prev = bool(v)
        per.append(
            {
                "triggers": count,
                "max_reduction_db": float(gr[:, c].max()) if gr.size else 0.0,
                "active_seconds": float(mask.sum() * hop),
                "rejected_frames": int(rejected[:, c].sum()),
            }
        )
    protected = sum(b - a for a, b in s.protection)
    return {
        "channels": per,
        "protected_seconds": float(protected),
        "duration": float(duration),
    }
