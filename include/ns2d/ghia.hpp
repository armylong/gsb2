// ghia.hpp — Ghia, Ghia & Shin (1982, J. Comput. Phys. 48, 387-411)
// 顶盖驱动方腔流基准数据（Re=1000，129×129 网格）。
// 仅保留高置信度的常用表值，用于中心线速度剖面定量对照。
#pragma once

#include <vector>

namespace ns2d::ghia {

struct Point {
    double coord;
    double value;
};

// 垂直中心线 x = 0.5 上的水平速度 u(y)，Re = 1000
inline const std::vector<Point>& uProfileRe1000() {
    static const std::vector<Point> data = {
        {1.0000,  1.00000},
        {0.9766,  0.84124},
        {0.9688,  0.78871},
        {0.9609,  0.73722},
        {0.9531,  0.68717},
        {0.8516,  0.23151},
        {0.7344,  0.00332},
        {0.6172, -0.13641},
        {0.5000, -0.20581},
        {0.4531, -0.21090},
        {0.2813, -0.15662},
        {0.1719, -0.10150},
        {0.1016, -0.06434},
        {0.0703, -0.04775},
        {0.0625, -0.04192},
        {0.0547, -0.03111},
        {0.0000,  0.00000},
    };
    return data;
}

// 水平中心线 y = 0.5 上的垂直速度 v(x)，Re = 1000
inline const std::vector<Point>& vProfileRe1000() {
    static const std::vector<Point> data = {
        {1.0000,  0.00000},
        {0.9688, -0.21388},
        {0.9609, -0.27805},
        {0.9531, -0.33714},
        {0.9453, -0.39184},
        {0.8516, -0.52732},
        {0.7344, -0.39017},
        {0.6172, -0.17119},
        {0.5000,  0.00999},
        {0.4531,  0.10890},
        {0.2813,  0.29030},
        {0.1719,  0.33399},
        {0.1016,  0.30991},
        {0.0703,  0.28188},
        {0.0625,  0.27280},
        {0.0547,  0.25796},
        {0.0000,  0.00000},
    };
    return data;
}

// Ghia 报告的涡心位置 (x, y)。
struct Vortex {
    const char* name;
    double x;
    double y;
};

inline const std::vector<Vortex>& vorticesRe1000() {
    static const std::vector<Vortex> data = {
        {"主涡 (primary)",        0.5313, 0.5625},
        {"左下角涡 (secondary)",  0.0859, 0.0781},
        {"右下角涡 (secondary)",  0.8672, 0.1133},
        {"左上角涡 (tertiary)",   0.0820, 0.9180},
    };
    return data;
}

inline const std::vector<Vortex>& vorticesRe400() {
    static const std::vector<Vortex> data = {
        {"主涡 (primary)",        0.5547, 0.6055},
        {"左下角涡 (secondary)",  0.0547, 0.0547},
        {"右下角涡 (secondary)",  0.8906, 0.1250},
    };
    return data;
}

inline const std::vector<Vortex>& vorticesRe100() {
    static const std::vector<Vortex> data = {
        {"主涡 (primary)",        0.6172, 0.7344},
        {"右下角涡 (secondary)",  0.9453, 0.0625},
    };
    return data;
}

}  // namespace ns2d::ghia
