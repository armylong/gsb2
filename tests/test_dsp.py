"""核心 DSP 行为测试: 检测、保持、保护区、联动、导出对齐."""

from __future__ import annotations

import os

import numpy as np
import pytest

from deesser.audio_io import FMT_FLOAT, FMT_PCM, WavData, load_wav, write_wav
from deesser.dsp import MODE_BAND, MODE_FULL, Settings, analyze_region, auto_threshold, render
from deesser.export import alignment_lag, save_processed
from deesser.materials import MATERIAL_ORDER, demo_settings_for, material_by_label

SR = 48000


def _sib(t: np.ndarray, t0: float, dur: float, amp: float = 0.5, seed: int = 1) -> np.ndarray:
    n = t.size
    rng = np.random.default_rng(seed)
    m = (t >= t0) & (t < t0 + dur)
    b = rng.normal(size=n) * m
    F = np.fft.rfft(b)
    f = np.fft.rfftfreq(n, 1 / SR)
    F[(f < 5500) | (f > 9000)] = 0
    return amp * np.fft.irfft(F, n)


def _hit(t: np.ndarray, t0: float, dur: float = 0.035, amp: float = 0.55, seed: int = 2) -> np.ndarray:
    n = t.size
    rng = np.random.default_rng(seed)
    m = (t >= t0) & (t < t0 + dur)
    return amp * rng.normal(size=n) * m


def _sig(duration=2.0):
    n = int(duration * SR)
    t = np.arange(n) / SR
    return t, np.zeros(n)


# ---------------------------------------------------------------- 检测与压制


def test_sibilance_triggers_and_is_reduced():
    t, x = _sig()
    x = x + _sib(t, 0.5, 0.08)
    r = render(x, SR, Settings())
    assert r.stats["channels"][0]["triggers"] == 1
    assert r.gr_at(0.54) > 6.0
    assert r.gr_at(0.2) < 0.01


def test_broadband_hit_is_rejected():
    t, x = _sig()
    x = x + _hit(t, 0.6)
    r = render(x, SR, Settings(threshold_db=-40, rejection=100))
    assert r.stats["channels"][0]["triggers"] == 0
    assert r.stats["channels"][0]["rejected_frames"] > 0
    assert r.trace_gr_db.max() < 0.5


def test_rejection_sweep_is_monotonic():
    """分辨强度越高, 宽频击打的压低量应越小, 齿音则基本不受影响."""
    t, x = _sig()
    x = x + _sib(t, 0.4, 0.08) + _hit(t, 1.2)
    sib = []
    hit = []
    for rej in (0, 50, 75, 100):
        r = render(x, SR, Settings(threshold_db=-45, rejection=rej))
        sib.append(r.gr_db[(r.times > 0.39) & (r.times < 0.5), 0].max())
        hit.append(r.gr_db[(r.times > 1.19) & (r.times < 1.3), 0].max())
    assert all(b <= a + 1e-6 for a, b in zip(hit, hit[1:]))
    assert min(sib) > 5.0
    assert hit[-1] < 1.0


def test_protection_zeroes_reduction_inside():
    x = material_by_label("亮音", SR, False)
    s = demo_settings_for("亮音")
    assert s.protection == [(0.55, 1.55)]
    r = render(x, SR, s)
    m = (r.trace_times >= 0.56) & (r.trace_times <= 1.54)
    assert r.trace_gr_db[m].max() < 0.05
    # 相同的亮音不设保护区时会被压
    s2 = Settings(rejection=s.rejection, threshold_db=s.threshold_db)
    r2 = render(x, SR, s2)
    assert r2.trace_gr_db.max() > 6.0


def test_protection_removal_restores_reduction():
    x = material_by_label("亮音", SR, False)
    s = demo_settings_for("亮音")
    r = render(x, SR, s)
    assert r.trace_gr_db.max() < 0.05
    s3 = Settings(rejection=s.rejection, threshold_db=s.threshold_db, protection=[])
    r3 = render(x, SR, s3)
    assert r3.trace_gr_db.max() > 6.0


def test_hold_bridges_two_sibilances():
    t, x = _sig()
    x = x + _sib(t, 0.4, 0.07) + _sib(t, 0.62, 0.07, seed=5)
    r_short = render(x, SR, Settings(hold_ms=0, release_ms=200))
    r_long = render(x, SR, Settings(hold_ms=300, release_ms=200))
    gap = np.arange(0.50, 0.61, 0.002)
    between_short = min(r_short.gr_at(float(g)) for g in gap)
    between_long = min(r_long.gr_at(float(g)) for g in gap)
    assert between_long > between_short + 1.0
    assert between_long > 5.0


def test_release_is_monotonic_after_event():
    """恢复段应平滑下滑, 中途不应出现回升."""
    t, x = _sig()
    x = x + _sib(t, 0.5, 0.08)
    r = render(x, SR, Settings(release_ms=300, hold_ms=80))
    tt = np.arange(0.62, 1.2, 0.005)
    vals = np.array([r.gr_at(float(v)) for v in tt])
    assert np.all(np.diff(vals) <= 0.15)


def test_full_mode_reduces_low_band_too():
    t, x = _sig()
    x = x + _sib(t, 0.5, 0.09) + 0.08 * np.sin(2 * np.pi * 200 * t)
    r_band = render(x, SR, Settings(mode=MODE_BAND))
    # r_full 用的相同输入
    r_full = render(x, SR, Settings(mode=MODE_FULL))
    a = int(0.505 * SR)
    b = a + 7200
    # 频带模式只扣除高频; 整声道模式会连 200Hz 一起扣. 用 200Hz 附近的频段能量比较.
    def low_energy(sig):
        seg = sig[a:b, 0]
        spec = np.abs(np.fft.rfft(seg, 8192))
        f = np.fft.rfftfreq(8192, 1 / SR)
        return float(spec[(f > 120) & (f < 320)].sum())

    assert low_energy(r_full.removed) > low_energy(r_band.removed) * 3


def test_linked_stereo_keeps_balance():
    """一侧先触发时, 联动应让两侧压低同步; 关闭联动则各自独立."""
    n = int(2.0 * SR)
    t = np.arange(n) / SR
    left = _sib(t, 0.5, 0.08, seed=3)
    right = _sib(t, 0.505, 0.08, amp=0.01, seed=4)  # 低于触发门槛的一侧
    x = np.stack([left, right], axis=1)
    # 先确认未联动时右侧确实没有触发
    chk = render(x, SR, Settings(linked=False))
    assert chk.gr_at(0.54, 1) < 0.5, f"右侧意外触发 {chk.gr_at(0.54, 1)}"

    x = np.stack([left, right], axis=1)

    r_link = render(x, SR, Settings(linked=True))
    gr_l = r_link.gr_at(0.54, 0)
    gr_r = r_link.gr_at(0.54, 1)
    assert abs(gr_l - gr_r) < 0.05
    assert gr_r > 5.0  # 跟随另一侧

    r_free = render(x, SR, Settings(linked=False))
    assert abs(r_free.gr_at(0.54, 0) - r_free.gr_at(0.54, 1)) > 3.0


def test_stereo_channel_readout_differs_when_unlinked():
    x = material_by_label("短齿音", SR, True)
    r = render(x, SR, Settings(linked=False))
    assert r.channels == 2
    assert r.hf_db.shape[1] == 2
    assert r.gr_db.shape[1] == 2
    assert not np.allclose(r.hf_db[:, 0], r.hf_db[:, 1])


# ---------------------------------------------------------------- 渲染对齐


def test_render_is_sample_aligned():
    x = material_by_label("混合", SR, True)
    r = render(x, SR, Settings())
    assert r.processed.shape == x.shape
    assert alignment_lag(x, r.processed) == 0
    assert alignment_lag(x, r.removed) == 0


def test_analyze_region_matches_full_render():
    x = material_by_label("短齿音", SR, False)
    full = render(x, SR, Settings())
    t, gr, trig, times, rej = analyze_region(x, SR, Settings(), 0.5, 0.8)
    for probe in (0.56, 0.6, 0.7):
        a = float(np.interp(probe, t, gr[:, 0]))
        b = full.gr_at(probe)
        assert abs(a - b) < 0.8


# ---------------------------------------------------------------- 导出


@pytest.mark.parametrize("bits", [16, 24, 32])
def test_export_preserves_rate_frames_bits(tmp_path, bits):
    sr = 44100
    x = material_by_label("短齿音", sr, True)
    wav = WavData(samples=x, sample_rate=sr, source_format=FMT_PCM, source_bits=bits, source_channels=2)
    r = render(x, sr, Settings())
    p = str(tmp_path / "out.wav")
    info = save_processed(p, wav, r.processed)
    assert info["rate_ok"] and info["frames_ok"] and info["channels_ok"]
    assert info["lag_samples"] == 0
    out = load_wav(p)
    assert out.sample_rate == sr
    assert out.frames == x.shape[0]
    assert out.source_bits == bits


def test_export_float_source(tmp_path):
    sr = 48000
    x = material_by_label("混合", sr, False).astype(np.float32)
    wav = WavData(samples=x.astype(np.float64), sample_rate=sr, source_format=FMT_FLOAT, source_bits=32, source_channels=1)
    r = render(x, sr, Settings())
    p = str(tmp_path / "f.wav")
    info = save_processed(p, wav, r.processed)
    assert info["rate_ok"] and info["frames_ok"]
    assert info["lag_samples"] == 0
    out = load_wav(p)
    assert out.source_format == FMT_FLOAT
    assert out.source_bits == 32


def test_wav_roundtrip_odd_frame_count(tmp_path):
    """奇数帧长 (会导致 data 块非 2 字节对齐) 也要能原样读回."""
    sr = 44100
    n = 10001
    x = (0.2 * np.sin(2 * np.pi * 440 * np.arange(n) / sr))[:, None]
    p = str(tmp_path / "odd.wav")
    write_wav(p, x, sr, FMT_PCM, 8)
    out = load_wav(p)
    assert out.frames == n
    assert out.sample_rate == sr


# ---------------------------------------------------------------- 内置素材


@pytest.mark.parametrize("label", MATERIAL_ORDER)
def test_materials_have_expected_behaviour(label):
    x = material_by_label(label, SR, False)
    r = render(x, SR, demo_settings_for(label))
    assert r.duration > 2.5
    assert np.isfinite(r.processed).all()
    if label in ("短齿音", "密集齿音"):
        assert r.stats["channels"][0]["triggers"] >= 2
    if label == "宽频击打":
        assert r.stats["channels"][0]["triggers"] == 0
        assert r.stats["channels"][0]["rejected_frames"] > 0
    if label == "亮音":
        assert r.trace_gr_db.max() < 0.05


def test_materials_deterministic():
    a = material_by_label("混合", SR, True)
    b = material_by_label("混合", SR, True)
    assert np.array_equal(a, b)


def test_auto_threshold_reasonable():
    x = material_by_label("短齿音", SR, False)
    r = render(x, SR, Settings())
    thr = auto_threshold(r.hf_db)
    assert -75.0 <= thr <= -12.0


def test_sanitize_settings_clamps():
    s = Settings(band_lo=10, band_hi=99999, threshold_db=-200, release_ms=1, protection=[(0.5, 0.2)])
    out = s.sanitized(48000, 3.0)
    assert out.band_lo >= 500
    assert out.band_hi < 24000
    assert out.threshold_db >= -80
    assert out.release_ms >= 5
    assert out.protection == [(0.2, 0.5)]
