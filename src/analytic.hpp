// analytic.hpp — 均匀矩形薄膜的解析特征频率（独立参考）
//
// 方程 rho u_tt = T div grad u，波速 c = sqrt(T/rho)。
// 可分离变量 X(x)Y(y)，单方向上：
//   固定-固定: X = sin(k x),          k = (m+1) pi / L
//   固定-自由: 等价于 k = (m + 1/2) pi / L
//   自由-自由: X = cos(k x),          k = m pi / L（含 m=0 刚体模态）
// 二维频率 f = c/2pi * sqrt(kx^2 + ky^2)。
//
// 本头文件自包含（仅依赖 <cmath>、<cstddef>），便于独立核对与复用。
#pragma once

#include <cmath>
#include <cstddef>

namespace memb {

constexpr double ANALYTIC_PI = 3.14159265358979323846;

enum class BCT { Fixed, Free };

// 单方向波数。modeIndex 从 0 起。
inline double wavenumber1D(BCT a, BCT b, std::size_t modeIndex, double length) {
    const double m = static_cast<double>(modeIndex);
    if (a == BCT::Fixed && b == BCT::Fixed) {
        return (m + 1.0) * ANALYTIC_PI / length;
    }
    if (a == BCT::Free && b == BCT::Free) {
        return m * ANALYTIC_PI / length; // m=0 即刚体平动
    }
    // 混合（固定-自由 / 自由-固定）
    return (m + 0.5) * ANALYTIC_PI / length;
}

// 二维解析频率 (Hz)。四条边的边界条件：left,right,bottom,top
inline double analyticFrequency(BCT left, BCT right, BCT bottom, BCT top,
                                double lx, double ly,
                                double waveSpeed,
                                std::size_t mx, std::size_t my) {
    const double kx = wavenumber1D(left, right, mx, lx);
    const double ky = wavenumber1D(bottom, top, my, ly);
    return waveSpeed / (2.0 * ANALYTIC_PI) *
           std::sqrt(kx * kx + ky * ky);
}

} // namespace memb
