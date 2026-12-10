// cases.hpp — 标准验证工况：Taylor–Green 涡衰减（解析解）与顶盖驱动方腔。
#pragma once

#include "solver.hpp"
#include <functional>
#include <limits>

namespace ns2d {

// ---------------------------------------------------------------------------
// Taylor–Green 涡衰减：双周期域 [0, 2π]²，存在解析解
//   u = -cos(x) sin(y) exp(-2νt)
//   v =  sin(x) cos(y) exp(-2νt)
//   p = -1/4 (cos(2x)+cos(2y)) exp(-4νt)
// ---------------------------------------------------------------------------
struct TaylorGreen {
    static constexpr double PI = 3.14159265358979323846;
    static constexpr double L = 2.0 * PI;

    static double uExact(double x, double y, double t, double nu) {
        return -std::cos(x) * std::sin(y) * std::exp(-2.0 * nu * t);
    }
    static double vExact(double x, double y, double t, double nu) {
        return std::sin(x) * std::cos(y) * std::exp(-2.0 * nu * t);
    }
    static double pExact(double x, double y, double t, double nu) {
        return -0.25 * (std::cos(2.0 * x) + std::cos(2.0 * y)) *
               std::exp(-4.0 * nu * t);
    }

    static SolverConfig config(int n, double nu = 1.0, double T = 0.5) {
        SolverConfig c;
        c.nx = c.ny = n;
        c.Lx = c.Ly = L;
        c.nu = nu;
        c.T = T;
        c.cfl = 0.4;
        c.bc.per_x = c.bc.per_y = true;
        return c;
    }

    static void setInitial(FluidSolver& s) {
        const auto& g = s.grid();
        for (int j = 0; j < g.ny; ++j) {
            double yc = (j + 0.5) * g.dy();
            for (int i = 0; i < g.nx; ++i) {
                double xc = (i + 0.5) * g.dx();
                // u 面坐标 (i*dx, (j+1/2)dy)
                s.uMut()(i, j) = uExact(i * g.dx(), yc, 0.0, s.config().nu);
                // v 面坐标 ((i+1/2)dx, j*dy)
                s.vMut()(i, j) = vExact(xc, j * g.dy(), 0.0, s.config().nu);
            }
        }
    }

    struct Errors {
        double l2_u = 0.0;
        double l2_v = 0.0;
        double l2_p = 0.0;
        double linf_u = 0.0;
    };

    static Errors computeErrors(const FluidSolver& s, double t) {
        const auto& g = s.grid();
        const double nu = s.config().nu;
        Errors e;
        double su = 0.0, sv = 0.0, sp = 0.0;
        int nu_pts = 0, nv_pts = 0;
        // u：i = 0..nx（含周期封口面），j = 0..ny-1
        for (int j = 0; j < g.ny; ++j) {
            double y = (j + 0.5) * g.dy();
            for (int i = 0; i <= g.nx; ++i) {
                double x = i * g.dx();
                double err;
                if (i == g.nx)  // 周期封口：等于 i=0 面
                    err = s.u()(0, j) - uExact(x, y, t, nu);
                else
                    err = s.u()(i, j) - uExact(x, y, t, nu);
                su += err * err;
                ++nu_pts;
                e.linf_u = std::max(e.linf_u, std::fabs(err));
            }
        }
        // v：i = 0..nx-1，j = 0..ny
        for (int j = 0; j <= g.ny; ++j) {
            double y = j * g.dy();
            for (int i = 0; i < g.nx; ++i) {
                double x = (i + 0.5) * g.dx();
                double err;
                if (j == g.ny)
                    err = s.v()(i, 0) - vExact(x, y, t, nu);
                else
                    err = s.v()(i, j) - vExact(x, y, t, nu);
                sv += err * err;
                ++nv_pts;
            }
        }
        // p：单元中心。周期问题压力只定义到一个任意常数，比较前先扣除全场均值。
        double pmean_num = 0.0, pmean_ex = 0.0;
        for (int j = 0; j < g.ny; ++j)
            for (int i = 0; i < g.nx; ++i) {
                double x = (i + 0.5) * g.dx();
                double y = (j + 0.5) * g.dy();
                pmean_num += s.p()(i, j);
                pmean_ex += pExact(x, y, t, nu);
            }
        int nc = g.nx * g.ny;
        pmean_num /= nc;
        pmean_ex /= nc;
        for (int j = 0; j < g.ny; ++j) {
            double y = (j + 0.5) * g.dy();
            for (int i = 0; i < g.nx; ++i) {
                double x = (i + 0.5) * g.dx();
                double err = (s.p()(i, j) - pmean_num) -
                             (pExact(x, y, t, nu) - pmean_ex);
                sp += err * err;
            }
        }
        e.l2_u = std::sqrt(su / nu_pts);
        e.l2_v = std::sqrt(sv / nv_pts);
        e.l2_p = std::sqrt(sp / (g.nx * g.ny));
        return e;
    }
};

// ---------------------------------------------------------------------------
// 顶盖驱动方腔：[0,1]²，四壁无滑移，顶盖 u=1。
// ---------------------------------------------------------------------------
struct LidCavity {
    static SolverConfig config(int n, double re, double mg_tol = 1e-10) {
        SolverConfig c;
        c.nx = c.ny = n;
        c.nu = 1.0 / re;
        c.bc.per_x = c.bc.per_y = false;
        c.bc.u_top = 1.0;
        c.cfl = 0.4;
        c.mg_tol = mg_tol;
        return c;
    }

    static void setInitial(FluidSolver&) { /* 静止流场，全零 */ }

    // 流函数 ψ（顶点网格，ψ(0,j)=0 起沿 y 积分 v），满足 u=∂ψ/∂y, v=-∂ψ/∂x。
    struct StreamField {
        int nx = 0, ny = 0;
        std::vector<double> psi;
        double& at(int i, int j) {
            return psi[static_cast<size_t>(i) +
                       static_cast<size_t>(j) * (nx + 1)];
        }
        double at(int i, int j) const {
            return psi[static_cast<size_t>(i) +
                       static_cast<size_t>(j) * (nx + 1)];
        }
    };

    static StreamField streamFunction(const FluidSolver& s) {
        const auto& g = s.grid();
        StreamField sf;
        sf.nx = g.nx;
        sf.ny = g.ny;
        sf.psi.assign(static_cast<size_t>(g.nx + 1) * (g.ny + 1), 0.0);
        for (int i = 0; i <= g.nx; ++i) {
            sf.at(i, 0) = 0.0;
            for (int j = 0; j < g.ny; ++j) {
                // 顶点 (i*dx, j*dy) 处的 v：两侧 v 面平均
                double v_here;
                if (i == 0)
                    v_here = s.v()(0, j);          // 壁面 v=0
                else if (i == g.nx)
                    v_here = s.v()(g.nx - 1, j);
                else
                    v_here = 0.5 * (s.v()(i - 1, j) + s.v()(i, j));
                sf.at(i, j + 1) = sf.at(i, j) - g.dy() * v_here;
            }
        }
        return sf;
    }

    struct Extrema {
        double psi_max = 0.0, psi_min = 0.0;
        double x_max = 0.0, y_max = 0.0;
        double x_min = 0.0, y_min = 0.0;
    };

    // 主涡中心：在腔体中心主循环区 [0.25,0.8]² 内找单元中心速度模最小点。
    // 比流函数极值更稳健（流函数沿壁积分会被顶盖射流与角涡污染）。
    static Extrema findExtrema(const FluidSolver& s) {
        const auto& g = s.grid();
        StreamField sf = streamFunction(s);
        Extrema ex;
        ex.psi_max = -std::numeric_limits<double>::infinity();
        ex.psi_min = std::numeric_limits<double>::infinity();
        double best_speed2 = std::numeric_limits<double>::infinity();
        int i0 = static_cast<int>(0.25 * g.nx), i1 = static_cast<int>(0.80 * g.nx);
        int j0 = static_cast<int>(0.25 * g.ny), j1 = static_cast<int>(0.80 * g.ny);
        for (int j = j0; j < j1 && j + 1 < g.ny; ++j) {
            for (int i = i0; i < i1 && i + 1 < g.nx; ++i) {
                double uc = 0.25 * (s.u()(i, j) + s.u()(i + 1, j) +
                                    s.u()(i, j + 1) + s.u()(i + 1, j + 1));
                double vc = 0.25 * (s.v()(i, j) + s.v()(i + 1, j) +
                                    s.v()(i, j + 1) + s.v()(i + 1, j + 1));
                double sp2 = uc * uc + vc * vc;
                if (sp2 < best_speed2) {
                    best_speed2 = sp2;
                    ex.x_max = (i + 0.5) * g.dx();
                    ex.y_max = (j + 0.5) * g.dy();
                }
            }
        }
        // 在主涡位置记录流函数值（顶点网格上就近取值）。
        int vi = std::clamp(static_cast<int>(std::round(ex.x_max / g.dx())),
                            1, g.nx - 1);
        int vj = std::clamp(static_cast<int>(std::round(ex.y_max / g.dy())),
                            1, g.ny - 1);
        ex.psi_max = sf.at(vi, vj);
        return ex;
    }

    // 在指定区域内寻找局部极值（用于角涡定位）。
    struct LocalVortex {
        double x, y, psi;
    };

    static LocalVortex findLocalExtremum(const FluidSolver& s,
                                         double x0, double x1,
                                         double y0, double y1,
                                         bool find_min = true) {
        const auto& g = s.grid();
        StreamField sf = streamFunction(s);
        LocalVortex out{0.0, 0.0, find_min
                            ? std::numeric_limits<double>::infinity()
                            : -std::numeric_limits<double>::infinity()};
        for (int j = 0; j <= g.ny; ++j) {
            double y = j * g.dy();
            if (y < y0 || y > y1) continue;
            for (int i = 0; i <= g.nx; ++i) {
                double x = i * g.dx();
                if (x < x0 || x > x1) continue;
                double val = sf.at(i, j);
                bool better = find_min ? val < out.psi : val > out.psi;
                if (better) {
                    out.psi = val;
                    out.x = x;
                    out.y = y;
                }
            }
        }
        return out;
    }

    // 垂直中心线 x=0.5 上 u(y) 的采样。u 面 (i,j) 位于 (i*h, (j+1/2)h)，
    // 取 i=nx/2（x=0.5），按 y 反解 j 并在相邻 u 面间线性插值。
    static double sampleUatXmid(const FluidSolver& s, double yq) {
        const auto& g = s.grid();
        int i = g.nx / 2;  // i*dx = 0.5
        double f = yq / g.dy() - 0.5;  // 连续 j 坐标
        int j0 = static_cast<int>(std::floor(f));
        double t = f - j0;
        j0 = std::clamp(j0, 0, g.ny - 2);
        t = std::clamp(t, 0.0, 1.0);
        return (1.0 - t) * s.u()(i, j0) + t * s.u()(i, j0 + 1);
    }

    // 水平中心线 y=0.5 上 v(x) 的采样。v 面 (i,j) 位于 ((i+1/2)h, j*h)，
    // 取 j=ny/2（y=0.5），按 x 反解 i 并线性插值。
    static double sampleVatYmid(const FluidSolver& s, double xq) {
        const auto& g = s.grid();
        int j = g.ny / 2;  // j*dy = 0.5
        double f = xq / g.dx() - 0.5;
        int i0 = static_cast<int>(std::floor(f));
        double t = f - i0;
        i0 = std::clamp(i0, 0, g.nx - 2);
        t = std::clamp(t, 0.0, 1.0);
        return (1.0 - t) * s.v()(i0, j) + t * s.v()(i0 + 1, j);
    }
};

}  // namespace ns2d
