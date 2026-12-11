// fft.hpp — 仅依赖标准库的 radix-2 复数 FFT 与频谱峰值提取
//
// 设计目的：频率分析代码完全自包含，不依赖任何第三方库，
// 验证脚本 (tools/verify.py) 再用独立的解析公式与 DFT 扫描交叉核对。
#pragma once

#include <cmath>
#include <complex>
#include <cstddef>
#include <vector>
#include <algorithm>

namespace memb {

using Complex = std::complex<double>;

// 迭代版 radix-2 Cooley–Tukey FFT（原地）。
// inverse=false: 前向变换；inverse=true: 归一化逆变换。
// n 必须是 2 的幂。
inline void fftRadix2(std::vector<Complex>& a, bool inverse) {
    const std::size_t n = a.size();
    if (n <= 1) return;

    // 位反转置换
    for (std::size_t i = 1, j = 0; i < n; ++i) {
        std::size_t bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) std::swap(a[i], a[j]);
    }

    for (std::size_t len = 2; len <= n; len <<= 1) {
        const double ang = 2.0 * M_PI / static_cast<double>(len) *
                           (inverse ? 1.0 : -1.0);
        const Complex wlen(std::cos(ang), std::sin(ang));
        for (std::size_t i = 0; i < n; i += len) {
            Complex w(1.0, 0.0);
            for (std::size_t k = 0; k < len / 2; ++k) {
                const Complex u = a[i + k];
                const Complex v = a[i + k + len / 2] * w;
                a[i + k] = u + v;
                a[i + k + len / 2] = u - v;
                w *= wlen;
            }
        }
    }
    if (inverse) {
        for (auto& z : a) z /= static_cast<double>(n);
    }
}

// 单个频谱峰值（含抛物线插值修正）
struct Peak {
    double frequency = 0.0; // Hz
    double power = 0.0;     // 插值后的对数功率量级
    std::size_t bin = 0;    // 原始 FFT bin
};

// 从实值时序信号提取频谱峰值。
//   signal   : 等间隔采样信号
//   dtSample : 采样间隔（秒）
//   fMin/fMax: 搜索频段（Hz）
//   maxPeaks : 最多返回的峰值数（按功率降序）
//
// 处理：去均值 -> Hann 窗 -> 补零到 2 的幂 -> FFT -> 找局部极大 ->
//       对 log 功率做三点抛物线插值（亚 bin 精度）。
inline std::vector<Peak> findSpectrumPeaks(const std::vector<double>& signal,
                                          double dtSample,
                                          double fMin,
                                          double fMax,
                                          std::size_t maxPeaks) {
    if (signal.size() < 8) return {};

    const std::size_t nData = signal.size();

    // 去均值，消除直流分量对低频峰的干扰
    double mean = 0.0;
    for (double v : signal) mean += v;
    mean /= static_cast<double>(nData);

    // 补零长度取 >= 2*nData 的最小 2 的幂（插值网格更细，便于峰值定位）
    std::size_t nFft = 1;
    while (nFft < 2 * nData) nFft <<= 1;

    std::vector<Complex> buf(nFft, Complex(0.0, 0.0));
    const double twoPi = 2.0 * M_PI;
    for (std::size_t i = 0; i < nData; ++i) {
        const double w = 0.5 * (1.0 - std::cos(twoPi * static_cast<double>(i) /
                                                static_cast<double>(nData - 1)));
        buf[i] = Complex((signal[i] - mean) * w, 0.0);
    }
    fftRadix2(buf, false);

    const double df = 1.0 / (static_cast<double>(nFft) * dtSample);
    const std::size_t iMin = std::max<std::size_t>(1, static_cast<std::size_t>(fMin / df));
    const std::size_t iMax = std::min(nFft / 2 - 1,
                                      static_cast<std::size_t>(fMax / df));

    std::vector<Peak> peaks;
    for (std::size_t i = iMin; i + 1 <= iMax; ++i) {
        const double p0 = std::norm(buf[i - 1]);
        const double p1 = std::norm(buf[i]);
        const double p2 = std::norm(buf[i + 1]);
        if (p1 > p0 && p1 >= p2 && p1 > 0.0) {
            // 对 log10 功率做抛物线插值：
            // 顶点偏移 delta = 0.5*(l0-l2)/(l0-2*l1+l2)
            const double l0 = std::log10(p0);
            const double l1 = std::log10(p1);
            const double l2 = std::log10(p2);
            double denom = (l0 - 2.0 * l1 + l2);
            double delta = 0.0;
            if (std::fabs(denom) > 1e-15) {
                delta = 0.5 * (l0 - l2) / denom;
                if (delta > 1.0) delta = 1.0;
                if (delta < -1.0) delta = -1.0;
            }
            Peak pk;
            pk.bin = i;
            pk.frequency = (static_cast<double>(i) + delta) * df;
            pk.power = l1;
            peaks.push_back(pk);
        }
    }
    std::sort(peaks.begin(), peaks.end(),
              [](const Peak& a, const Peak& b) { return a.power > b.power; });
    if (peaks.size() > maxPeaks) peaks.resize(maxPeaks);
    return peaks;
}

} // namespace memb
