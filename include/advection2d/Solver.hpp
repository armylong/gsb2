// Solver.hpp —— 二维平流方程 c_t + (u c)_x + (v c)_y = 0 的守恒有限体积求解
//
// 空间：MP5 单调性保持五阶重构（均匀网格常系数；拉伸网格 Lagrange+MP）
//       光滑解（含光滑极值）保持高阶，真实尖峰不产生新极值、不出现明显负值
// 时间：SSP-RK3（Shu-Osher 三阶段，强稳定保序，时间三阶）
// 边界：周期方向幽灵单元循环；开放方向入流取给定浓度、出流零梯度，
//       近边界模板不足时自动降阶（MP3 -> donor-cell）
// 守恒：每个面通量只计算一次，边界通量逐子步簿记，离散恒等式
//       M(t+dt) - M(t) = dt * (入流 - 出流) 可直接对账。
#pragma once

#include <vector>
#include <cmath>
#include <algorithm>
#include <functional>
#include <string>
#include "Grid.hpp"
#include "Problem.hpp"
#include "Reconstruct.hpp"

namespace adv2d {

class Solver {
public:
    const Grid &g;
    const Problem &prob;
    double u, v, cfl;

    std::vector<double> c;      // 当前浓度（单元平均）
    double t = 0.0;
    // 簿记（自 t=0 起累计）：净入流 = 毛入流 - 毛出流
    double in_rate_acc = 0.0;   // 净入流质量（流入为正）
    double gross_in = 0.0;      // 穿过开放边界进入域内的毛质量
    double gross_out = 0.0;     // 穿过开放边界离开域内的毛质量（正值）
    double mass0 = 0.0;

    Solver(const Grid &grid, const Problem &problem,
           double u_, double v_, double cfl_)
        : g(grid), prob(problem), u(u_), v(v_), cfl(cfl_) {
        c.assign(g.size(), 0.0);
    }

    void initialize() {
        const auto &ax = g.ax, &ay = g.ay;
        for (int j = 0; j < ay.n; ++j)
            for (int i = 0; i < ax.n; ++i)
                c[g.idx(i, j)] = prob.initial(ax.center[i], ay.center[j]);
        mass0 = total_mass();
        in_rate_acc = gross_in = gross_out = 0.0;
        t = 0.0;
    }

    double total_mass() const {
        double m = 0.0;
        for (int j = 0; j < g.ay.n; ++j)
            for (int i = 0; i < g.ax.n; ++i)
                m += c[g.idx(i, j)] * g.volume(i, j);
        return m;
    }

    double min_value() const { return *std::min_element(c.begin(), c.end()); }
    double max_value() const { return *std::max_element(c.begin(), c.end()); }

    double stable_dt() const {
        double dt = 1e300;
        if (u != 0.0)
            dt = std::min(dt, cfl * g.ax.min_dx() / std::fabs(u));
        if (v != 0.0)
            dt = std::min(dt, cfl * g.ay.min_dx() / std::fabs(v));
        return dt;
    }

    // 面残差贡献：r_i = (f_左面 - f_右面)/V；sign=-1 面左单元，+1 面右单元
    void accumulate_face(std::vector<double> &r, int i, int j,
                         double flux, double face_length, double sign) const {
        r[g.idx(i, j)] += sign * flux * face_length / g.volume(i, j);
    }

    // ---- 模板索引：periodic 时环绕；open 时越界返回 -1（调用方降阶）----
    static int wrap_index(int k, int n, bool periodic) {
        if (periodic) return (k + n) % n;
        return (k >= 0 && k < n) ? k : -1;
    }

    // 沿 x 方向取一个面的上游面值。face_i 为面编号（0..nx），
    // 该面左侧单元 face_i-1、右侧单元 face_i。
    double x_face_value(const std::vector<double> &field, int face_i,
                        int j, double time, bool &valid) const {
        const auto &ax = g.ax;
        int nx = ax.n;
        bool per = g.periodic_x;
        valid = true;

        if (!per && (face_i == 0 || face_i == nx)) {
            // 开放边界
            if (face_i == 0) {
                if (u >= 0.0) return prob.inflow_x(g.ay.center[j], time);  // 入流
                return field[g.idx(0, j)];                                 // 出流零梯度
            } else {
                if (u >= 0.0) return field[g.idx(nx - 1, j)];              // 出流
                return prob.inflow_x(g.ay.center[j], time);                // 入流
            }
        }

        int up = (u >= 0.0) ? face_i - 1 : face_i;  // 紧靠面的上游单元
        int dir = (u >= 0.0) ? 1 : -1;               // 索引沿流动方向的步长
        // mp5 约定 v0=up(最近), vm=up-dir, vmm=up-2dir（上游方向），
        // v1=up+dir, v2=up+2dir（跨过面）
        int ivmm = wrap_index(up - 2 * dir, nx, per);
        int ivm  = wrap_index(up - dir, nx, per);
        int iv0  = wrap_index(up, nx, per);
        int iv1  = wrap_index(up + dir, nx, per);
        int iv2  = wrap_index(up + 2 * dir, nx, per);

        bool stretched = ax.mode != "uniform";
        if (!stretched) {
            // 检查模板完整性，逐级降阶 MP5 -> MP3(三点) -> donor
            if (ivmm >= 0 && ivm >= 0 && iv1 >= 0 && iv2 >= 0) {
                return mp5_uniform(field[g.idx(ivmm, j)], field[g.idx(ivm, j)],
                                   field[g.idx(iv0, j)], field[g.idx(iv1, j)],
                                   field[g.idx(iv2, j)]);
            }
            if (ivm >= 0 && iv1 >= 0) {  // 三点单调重构
                double vm = field[g.idx(ivm, j)];
                double v0 = field[g.idx(iv0, j)];
                double v1 = field[g.idx(iv1, j)];
                double dl = (v0 - vm), dr = (v1 - v0);
                double slope = (dl * dr <= 0.0) ? 0.0
                                               : 2.0 * dl * dr / (dl + dr);
                double face = v0 + 0.5 * slope * dir;
                double ULC = std::min(std::max(v0, v1),
                                      std::min(std::max(v0, v1), v0 + 4.0 * (v0 - vm)));
                ULC = std::max(std::min(v0, v1), ULC);
                return median3(v0, ULC, face);
            }
            return field[g.idx(iv0, j)];  // donor-cell
        }

        // 非均匀：通用 Lagrange+MP；模板不足则降为 donor
        if (ivmm < 0 || ivm < 0 || iv1 < 0 || iv2 < 0)
            return field[g.idx(iv0, j)];
        int idx[5] = {ivmm, ivm, iv0, iv1, iv2};
        std::function<double(int)> val = [&](int k) { return field[g.idx(idx[k + 2], j)]; };
        // 周期环绕时用连续的虚拟坐标：越过 0/L 边界的模板点平移整数个 L，
        // 保证 5 个模板点在面附近坐标单调连续
        double L = ax.length;
        std::function<double(int)> pos = [&](int k) {
            double xc = ax.center[idx[k + 2]];
            if (g.periodic_x) {
                double fc = ax.face[face_i];
                while (xc - fc > 0.5 * L)  xc -= L;
                while (fc - xc > 0.5 * L)  xc += L;
            }
            return xc;
        };
        return mp5_general(val, pos, ax.face[face_i]);
    }

    // 沿 y 方向面值，结构与 x 方向对称
    double y_face_value(const std::vector<double> &field, int face_j,
                        int i, double time) const {
        const auto &ay = g.ay;
        int ny = ay.n;
        bool per = g.periodic_y;

        if (!per && (face_j == 0 || face_j == ny)) {
            if (face_j == 0) {
                if (v >= 0.0) return prob.inflow_y(g.ax.center[i], time);
                return field[g.idx(i, 0)];
            } else {
                if (v >= 0.0) return field[g.idx(i, ny - 1)];
                return prob.inflow_y(g.ax.center[i], time);
            }
        }

        int up = (v >= 0.0) ? face_j - 1 : face_j;
        int dir = (v >= 0.0) ? 1 : -1;
        int ivmm = wrap_index(up - 2 * dir, ny, per);
        int ivm  = wrap_index(up - dir, ny, per);
        int iv0  = wrap_index(up, ny, per);
        int iv1  = wrap_index(up + dir, ny, per);
        int iv2  = wrap_index(up + 2 * dir, ny, per);

        bool stretched = ay.mode != "uniform";
        if (!stretched) {
            if (ivmm >= 0 && ivm >= 0 && iv1 >= 0 && iv2 >= 0) {
                return mp5_uniform(field[g.idx(i, ivmm)], field[g.idx(i, ivm)],
                                   field[g.idx(i, iv0)], field[g.idx(i, iv1)],
                                   field[g.idx(i, iv2)]);
            }
            if (ivm >= 0 && iv1 >= 0) {
                double vm = field[g.idx(i, ivm)];
                double v0 = field[g.idx(i, iv0)];
                double v1 = field[g.idx(i, iv1)];
                double dl = (v0 - vm), dr = (v1 - v0);
                double slope = (dl * dr <= 0.0) ? 0.0
                                               : 2.0 * dl * dr / (dl + dr);
                double face = v0 + 0.5 * slope * dir;
                double ULC = std::min(std::max(v0, v1),
                                      std::min(std::max(v0, v1), v0 + 4.0 * (v0 - vm)));
                ULC = std::max(std::min(v0, v1), ULC);
                return median3(v0, ULC, face);
            }
            return field[g.idx(i, iv0)];
        }
        if (ivmm < 0 || ivm < 0 || iv1 < 0 || iv2 < 0)
            return field[g.idx(i, iv0)];
        int idx[5] = {ivmm, ivm, iv0, iv1, iv2};
        std::function<double(int)> val = [&](int k) { return field[g.idx(i, idx[k + 2])]; };
        double L = ay.length;
        std::function<double(int)> pos = [&](int k) {
            double yc = ay.center[idx[k + 2]];
            if (g.periodic_y) {
                double fc = ay.face[face_j];
                while (yc - fc > 0.5 * L)  yc -= L;
                while (fc - yc > 0.5 * L)  yc += L;
            }
            return yc;
        };
        return mp5_general(val, pos, ay.face[face_j]);
    }

    // rhs = (f_左面 - f_右面)/V，并簿记本子步开放边界：
    //   net_rate  净入流率（向内为正）
    //   gin_rate  毛入流率（仅计进入域内的通量，非负）
    //   gout_rate 毛出流率（仅计离开域内的通量，非负）
    void rhs(const std::vector<double> &field, double time,
             std::vector<double> &r, double &net_rate,
             double &gin_rate, double &gout_rate) const {
        const auto &ax = g.ax, &ay = g.ay;
        const int nx = ax.n, ny = ay.n;
        r.assign(g.size(), 0.0);
        net_rate = gin_rate = gout_rate = 0.0;
        // 单条开放边上的通量分类：q>0 表示该通量把质量送入域内
        auto book = [&](double q, double length) {
            if (q > 0.0) gin_rate += q * length;
            else         gout_rate += -q * length;
        };

        // ---------------- x 方向 ----------------
        // 周期方向 i=0 与 i=nx 为同一环绕面，只在 i=nx 计算一次
        int i_begin = g.periodic_x ? 1 : 0;
        for (int i = i_begin; i <= nx; ++i) {
            bool open_face = (!g.periodic_x) && (i == 0 || i == nx);
            for (int j = 0; j < ny; ++j) {
                bool valid;
                double cv = x_face_value(field, i, j, time, valid);
                double f = u * cv;
                int iL = i - 1, iR = i;
                if (g.periodic_x) { iL = (iL + nx) % nx; iR = iR % nx; }
                if (g.periodic_x || !open_face) {
                    accumulate_face(r, iL, j, f, ay.dx[j], -1.0);
                    accumulate_face(r, iR, j, f, ay.dx[j], +1.0);
                } else if (i == 0) {
                    // 左边界：单元 0 在面右侧 => +1；向内通量 q=f
                    accumulate_face(r, 0, j, f, ay.dx[j], +1.0);
                    net_rate += f * ay.dx[j];
                    book(f, ay.dx[j]);
                } else {
                    // 右边界：单元 nx-1 在面左侧 => -1；向内通量 q=-f
                    accumulate_face(r, nx - 1, j, f, ay.dx[j], -1.0);
                    net_rate -= f * ay.dx[j];
                    book(-f, ay.dx[j]);
                }
            }
        }

        // ---------------- y 方向 ----------------
        int j_begin = g.periodic_y ? 1 : 0;
        for (int j = j_begin; j <= ny; ++j) {
            bool open_face = (!g.periodic_y) && (j == 0 || j == ny);
            for (int i = 0; i < nx; ++i) {
                double cv = y_face_value(field, j, i, time);
                double f = v * cv;
                int jL = j - 1, jR = j;
                if (g.periodic_y) { jL = (jL + ny) % ny; jR = jR % ny; }
                if (g.periodic_y || !open_face) {
                    accumulate_face(r, i, jL, f, ax.dx[i], -1.0);
                    accumulate_face(r, i, jR, f, ax.dx[i], +1.0);
                } else if (j == 0) {
                    accumulate_face(r, i, 0, f, ax.dx[i], +1.0);
                    net_rate += f * ax.dx[i];
                    book(f, ax.dx[i]);
                } else {
                    accumulate_face(r, i, ny - 1, f, ax.dx[i], -1.0);
                    net_rate -= f * ax.dx[i];
                    book(-f, ax.dx[i]);
                }
            }
        }
    }

    // 一步 SSP-RK3（Shu-Osher）：三阶段强稳定保持，CFL<=1 保正、时间三阶
    double advance(double dt) {
        std::vector<double> r1, r2, r3, c1, c2;
        double n1, n2, n3, gi1, gi2, gi3, go1, go2, go3;

        rhs(c, t, r1, n1, gi1, go1);
        c1.resize(c.size());
        for (size_t k = 0; k < c.size(); ++k)
            c1[k] = c[k] + dt * r1[k];

        rhs(c1, t + dt, r2, n2, gi2, go2);
        c2.resize(c.size());
        for (size_t k = 0; k < c.size(); ++k)
            c2[k] = 0.75 * c[k] + 0.25 * (c1[k] + dt * r2[k]);

        rhs(c2, t + 0.5 * dt, r3, n3, gi3, go3);
        for (size_t k = 0; k < c.size(); ++k)
            c[k] = (c[k] + 2.0 * (c2[k] + dt * r3[k])) / 3.0;

        // 三阶段凸组合权重 (1/6, 1/6, 2/3)，簿记量为通量线性泛函，按同权累计
        double w = dt / 6.0;
        in_rate_acc += w * (n1 + n2 + 4.0 * n3);
        gross_in     += w * (gi1 + gi2 + 4.0 * gi3);
        gross_out    += w * (go1 + go2 + 4.0 * go3);
        t += dt;
        return dt;
    }

    int run_to(double t_end, double fixed_dt) {
        int steps = 0;
        double dtmax = fixed_dt > 0.0 ? fixed_dt : stable_dt();
        while (t < t_end - 1e-12) {
            double dt = std::min(dtmax, t_end - t);
            advance(dt);
            ++steps;
        }
        return steps;
    }

    // 体积加权 L1/L2/Linf；单元内 3x3 Gauss 求精确单元平均
    void error_norms(double &l1, double &l2, double &linf) const {
        static const double gp[3] = {-0.7745966692414834, 0.0,
                                      0.7745966692414834};
        static const double gw[3] = {0.5555555555555556, 0.8888888888888889,
                                     0.5555555555555556};
        double e1 = 0.0, e2 = 0.0, einf = 0.0, vol = 0.0;
        for (int j = 0; j < g.ay.n; ++j) {
            for (int i = 0; i < g.ax.n; ++i) {
                double V = g.volume(i, j);
                double qex = 0.0;
                for (int qy = 0; qy < 3; ++qy) {
                    double y = g.ay.center[j] + gp[qy] * 0.5 * g.ay.dx[j];
                    for (int qx = 0; qx < 3; ++qx) {
                        double x = g.ax.center[i] + gp[qx] * 0.5 * g.ax.dx[i];
                        qex += gw[qx] * gw[qy] * prob.exact(x, y, t);
                    }
                }
                qex *= 0.25;
                double e = std::fabs(c[g.idx(i, j)] - qex);
                e1 += e * V;
                e2 += e * e * V;
                einf = std::max(einf, e);
                vol += V;
            }
        }
        l1 = e1 / vol;
        l2 = std::sqrt(e2 / vol);
        linf = einf;
    }

    double mass_in_xstrip(double xlo, double xhi) const {
        double m = 0.0;
        for (int j = 0; j < g.ay.n; ++j)
            for (int i = 0; i < g.ax.n; ++i)
                if (g.ax.center[i] >= xlo && g.ax.center[i] <= xhi)
                    m += c[g.idx(i, j)] * g.volume(i, j);
        return m;
    }
};

}  // namespace adv2d
