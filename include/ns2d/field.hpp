// field.hpp — 二维 MAC 交错网格上的场数据结构与边界条件
// 不依赖任何第三方库，仅使用 STL。
#pragma once

#include <vector>
#include <cstddef>
#include <cmath>

namespace ns2d {

// 计算网格描述：x/y 方向各 nx/ny 个单元，域尺寸 Lx × Ly。
struct Grid {
    int nx = 0;
    int ny = 0;
    double Lx = 1.0;
    double Ly = 1.0;
    bool per_x = false;  // x 方向周期边界
    bool per_y = false;  // y 方向周期边界

    double dx() const { return Lx / static_cast<double>(nx); }
    double dy() const { return Ly / static_cast<double>(ny); }
};

// 交错速度场（u 或 v），带一层虚单元。
// 物理下标 i ∈ [-1, nx]，j ∈ [-1, ny]，内部地址 (i+1) + (j+1)*stride。
class StagField {
public:
    StagField() = default;
    explicit StagField(int nx, int ny)
        : nx_(nx), ny_(ny), stride_(nx + 2),
          data_(static_cast<size_t>(nx + 2) * (ny + 2), 0.0) {}

    double& operator()(int i, int j) {
        return data_[static_cast<size_t>(i + 1) +
                     static_cast<size_t>(j + 1) * stride_];
    }
    double operator()(int i, int j) const {
        return data_[static_cast<size_t>(i + 1) +
                     static_cast<size_t>(j + 1) * stride_];
    }

    void fill(double value) { std::fill(data_.begin(), data_.end(), value); }
    int nx() const { return nx_; }
    int ny() const { return ny_; }
    int stride() const { return stride_; }
    std::vector<double>& raw() { return data_; }
    const std::vector<double>& raw() const { return data_; }

private:
    int nx_ = 0;
    int ny_ = 0;
    int stride_ = 0;
    std::vector<double> data_;
};

// 单元中心标量场（压力、散度等），无虚单元，下标 i ∈ [0,nx), j ∈ [0,ny)。
class CenterField {
public:
    CenterField() = default;
    explicit CenterField(int nx, int ny)
        : nx_(nx), ny_(ny), data_(static_cast<size_t>(nx) * ny, 0.0) {}

    double& operator()(int i, int j) {
        return data_[static_cast<size_t>(i) +
                     static_cast<size_t>(j) * nx_];
    }
    double operator()(int i, int j) const {
        return data_[static_cast<size_t>(i) +
                     static_cast<size_t>(j) * nx_];
    }

    void fill(double value) { std::fill(data_.begin(), data_.end(), value); }
    int nx() const { return nx_; }
    int ny() const { return ny_; }
    std::vector<double>& raw() { return data_; }
    const std::vector<double>& raw() const { return data_; }

private:
    int nx_ = 0;
    int ny_ = 0;
    std::vector<double> data_;
};

// 速度场边界条件参数。
struct VelocityBC {
    bool per_x = false;
    bool per_y = false;
    double u_top = 0.0;  // 顶盖切向速度（无滑移时使用）
    double u_bot = 0.0;
};

// 填充 u 场（u 定义在 x 方向面 i*dx 上）的虚单元。
inline void fillGhostU(StagField& u, const VelocityBC& bc) {
    const int nx = u.nx();
    const int ny = u.ny();
    if (bc.per_x) {
        for (int j = -1; j <= ny; ++j) {
            u(-1, j) = u(nx - 1, j);
            u(nx, j) = u(0, j);
        }
    } else {
        // 左右固壁：法向速度为零（u 正好位于壁面）
        for (int j = -1; j <= ny; ++j) {
            u(0, j) = 0.0;
            u(nx, j) = 0.0;
        }
    }
    if (bc.per_y) {
        for (int i = -1; i <= nx; ++i) {
            u(i, -1) = u(i, ny - 1);
            u(i, ny) = u(i, 0);
        }
    } else {
        // 上下固壁：u 为切向分量，虚单元按无滑移镜像（含顶盖驱动速度）
        for (int i = -1; i <= nx; ++i) {
            u(i, 0) = 2.0 * bc.u_bot - u(i, 1);
            u(i, ny) = 2.0 * bc.u_top - u(i, ny - 1);
        }
    }
}

// 填充 v 场（v 定义在 y 方向面 j*dy 上）的虚单元。
inline void fillGhostV(StagField& v, const VelocityBC& bc) {
    const int nx = v.nx();
    const int ny = v.ny();
    if (bc.per_y) {
        for (int i = -1; i <= nx; ++i) {
            v(i, -1) = v(i, ny - 1);
            v(i, ny) = v(i, 0);
        }
    } else {
        // 上下固壁：法向速度为零（v 正好位于壁面）
        for (int i = -1; i <= nx; ++i) {
            v(i, 0) = 0.0;
            v(i, ny) = 0.0;
        }
    }
    if (bc.per_x) {
        for (int j = -1; j <= ny; ++j) {
            v(-1, j) = v(nx - 1, j);
            v(nx, j) = v(0, j);
        }
    } else {
        // 左右固壁：v 为切向分量，虚单元按无滑移镜像
        for (int j = -1; j <= ny; ++j) {
            v(-1, j) = -v(0, j);
            v(nx, j) = -v(nx - 1, j);
        }
    }
}

}  // namespace ns2d
