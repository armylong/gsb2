// Reconstruct.hpp —— 面重构：MP5（单调性保持五阶，Suresh & Huynh 1997）
//
// 均匀网格采用经典常系数 MP5：5 个上游单元五阶重构面心，再用 MP 限制
// 约束到相邻单元平均的有界范围。光滑区（含光滑极值）保持五阶，真实
// 尖峰/间断处不产生新极值；配合 SSP-RK2、CFL<=1 保持非负。
//
// 非均匀（拉伸）网格：对同一 5 点模板做 Lagrange 五次插值得到多项式
// 面心，MP 界用相邻两单元的线性外推构造，保证单调性约束仍然成立。
#pragma once

#include <algorithm>
#include <cmath>
#include <functional>

namespace adv2d {

inline double median3(double a, double b, double c) {
    return a + std::min(std::max(b - a, 0.0), c - a);
}

inline double minmod3(double a, double b, double c) {
    if (a * b <= 0.0 || b * c <= 0.0) return 0.0;
    double s = (a > 0.0 ? 1.0 : -1.0);
    return s * std::min(std::fabs(a), std::min(std::fabs(b), std::fabs(c)));
}

// 均匀网格 MP5 面心。
// 入流方向上游 5 个单元平均，按到面的距离由近到远排列：v0 最近。
inline double mp5_uniform(double vmm, double vm, double v0,
                          double v1, double v2) {
    // 五阶多项式面心
    double f5 = (2.0 * vmm - 13.0 * vm + 47.0 * v0
                 + 27.0 * v1 - 3.0 * v2) / 60.0;
    // MP 界：UL 为线性外推值，ULC 夹在相邻单元平均之间
    double UL = v0 + 4.0 * (v0 - vm);
    double ULC = std::min(std::max(v0, v1), UL);
    ULC = std::max(std::min(v0, v1), ULC);
    if ((f5 - v0) * (f5 - ULC) <= 1e-12 * (1.0 + std::fabs(f5)))
        return f5;

    // 越过 MP 界 => 单调候选中位数
    double d0 = v1 - v0;
    double d1 = v0 - vm;
    double d2 = vm - vmm;
    double d3 = v2 - v1;
    double d4 = 4.0 * d0 - d3;
    double dml = 0.5 * (d0 + d1);
    double dmmd = 0.5 * (d1 + d2);
    double dM = 4.0 * dml - dmmd;
    double dmod = minmod3(d4, dM, dml);
    double fmono = v0 + dmod;
    return median3(v0, ULC, fmono);
}

// 通用非均匀网格 MP5。
//   value(k)/xpos(k)：k=-2..2，k=0 为紧靠面的上游单元
//   x_face：面坐标
inline double mp5_general(std::function<double(int)> value,
                          std::function<double(int)> xpos,
                          double x_face) {
    double v[5], x[5];
    for (int k = -2; k <= 2; ++k) {
        v[k + 2] = value(k);
        x[k + 2] = xpos(k);
    }
    // 五次 Lagrange 插值到面心（5 点 => 4 次多项式，O(h^5) 精度）
    double f5 = 0.0;
    for (int m = 0; m < 5; ++m) {
        double Lm = 1.0;
        for (int q = 0; q < 5; ++q)
            if (q != m) Lm *= (x_face - x[q]) / (x[m] - x[q]);
        f5 += v[m] * Lm;
    }
    double vm = v[1], v0 = v[2], v1 = v[3];
    double dmm = x[2] - x[1];   // vm -> v0
    double dp  = x[3] - x[2];   // v0 -> v1
    double UL = v0 + 4.0 * (v0 - vm) * dp / (dmm + dp);
    double ULC = std::min(std::max(v0, v1), UL);
    ULC = std::max(std::min(v0, v1), ULC);
    if ((f5 - v0) * (f5 - ULC) <= 1e-12 * (1.0 + std::fabs(f5)))
        return f5;

    // 非均匀下退回带 minmod 的线性重构（保单调、稳健；仅在激活点使用）
    double dl = (v0 - vm) / dmm;
    double dr = (v1 - v0) / dp;
    double slope = (dl * dr <= 0.0) ? 0.0 : 2.0 * dl * dr / (dl + dr);
    double fmono = v0 + slope * dp;
    return median3(v0, ULC, fmono);
}

}  // namespace adv2d
