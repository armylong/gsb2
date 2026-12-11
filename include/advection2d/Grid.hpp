// Grid.hpp —— 二维笛卡尔张量积网格，支持每轴独立的光滑非均匀拉伸（局部细化）
//
// 一维坐标映射（等距参考坐标 xi_j=(j+0.5)/N, j=0..N-1）：
//   uniform : x = L*xi
//   center  : x = L*[xi + K/(2*pi)*sin(2*pi*xi)]   （导数在边界最大 => 边界疏、中心密）
//   edge    : x = L*[xi - K/(2*pi)*sin(2*pi*xi)]   （导数在边界最小 => 边界密、中心疏）
// 映射严格单调要求 0 <= K < 1。
#pragma once

#include <vector>
#include <cmath>
#include <string>

namespace adv2d {

#ifndef ADV2D_PI
#define ADV2D_PI 3.14159265358979323846
#endif

struct Axis {
    int n = 0;                       // 单元数
    double length = 0.0;             // 轴长 L
    std::string mode = "uniform";    // uniform / center / edge
    double K = 0.0;                  // 拉伸强度 [0,1)
    std::vector<double> face;        // 面坐标，长度 n+1
    std::vector<double> center;      // 单元中心，长度 n
    std::vector<double> dx;          // 单元宽度，长度 n

    void build(int n_in, double L, const std::string &mode_in, double K_in) {
        n = n_in;
        length = L;
        mode = mode_in;
        K = K_in;
        if (!(K >= 0.0 && K < 1.0))
            throw std::runtime_error("网格拉伸强度 K 必须满足 0 <= K < 1");
        face.resize(n + 1);
        center.resize(n);
        dx.resize(n);
        const double two_pi = 2.0 * ADV2D_PI;
        auto map_xi = [&](double xi) {
            double s = std::sin(two_pi * xi);
            if (mode == "uniform") return length * xi;
            if (mode == "center")  return length * (xi + K * s / two_pi);
            if (mode == "edge")    return length * (xi - K * s / two_pi);
            throw std::runtime_error("未知网格模式: " + mode +
                                     "（可选 uniform/center/edge）");
        };
        for (int i = 0; i <= n; ++i)
            face[i] = map_xi(static_cast<double>(i) / n);
        for (int j = 0; j < n; ++j) {
            center[j] = 0.5 * (face[j] + face[j + 1]);
            dx[j] = face[j + 1] - face[j];
        }
    }

    double min_dx() const {
        double m = dx[0];
        for (double d : dx) m = std::min(m, d);
        return m;
    }
    double max_dx() const {
        double m = dx[0];
        for (double d : dx) m = std::max(m, d);
        return m;
    }
};

struct Grid {
    Axis ax, ay;
    bool periodic_x = true;
    bool periodic_y = true;

    void build(int nx, double Lx, const std::string &mx, double kx,
               int ny, double Ly, const std::string &my, double ky,
               bool px, bool py) {
        ax.build(nx, Lx, mx, kx);
        ay.build(ny, Ly, my, ky);
        periodic_x = px;
        periodic_y = py;
    }

    int idx(int i, int j) const { return j * ax.n + i; }
    double volume(int i, int j) const { return ax.dx[i] * ay.dx[j]; }
    int size() const { return ax.n * ay.n; }
};

}  // namespace adv2d
