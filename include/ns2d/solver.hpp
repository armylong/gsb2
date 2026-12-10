// solver.hpp — 二维不可压缩 Navier–Stokes 求解器（MAC 交错网格）
//
// 空间离散：二阶中心差分，对流项采用保守形式 d(uu)/dx + d(uv)/dy。
// 时间推进：增量式压力修正投影法（fractional step）+ Adams–Bashforth 2 阶。
//   1) 预估：u* = u^n + dt*(3/2 H^n - 1/2 H^{n-1}) - dt*∇p^{n-1}
//   2) 压力泊松：∇²φ = ∇·u* / dt
//   3) 修正：u^{n+1} = u* - dt ∇φ，p^n = p^{n-1} + φ
// 该方案对速度与压力均为时间二阶精度（Van Kan 增量投影格式）。
#pragma once

#include "field.hpp"
#include "multigrid.hpp"
#include <memory>
#include <string>
#include <algorithm>
#include <cmath>
#include <cstdio>

namespace ns2d {

struct SolverConfig {
    int nx = 64;
    int ny = 64;
    double Lx = 1.0;
    double Ly = 1.0;
    double nu = 1.0;          // 运动粘度
    double rho = 1.0;         // 密度（压力泊松中 rho=1，保留接口）
    double T = 1.0;           // 总物理时间
    double cfl = 0.4;         // 对流 CFL 数
    double diff_limit = 0.12; // 显式扩散稳定系数：dt <= diff_limit*dx²/nu
                              // （二维 MAC 显式扩散理论上限 1/4，取保守值）
    double mg_tol = 1e-10;    // 压力求解相对残差容差
    int mg_max_cycles = 60;
    VelocityBC bc;
};

struct StepStats {
    int step = 0;
    double time = 0.0;
    double dt = 0.0;
    double div_max = 0.0;
    double div_rms = 0.0;
    double du_max = 0.0;
    int mg_iters = 0;
    double mg_res = 0.0;
};

class FluidSolver {
public:
    explicit FluidSolver(const SolverConfig& cfg)
        : cfg_(cfg), grid_({cfg.nx, cfg.ny, cfg.Lx, cfg.Ly,
                            cfg.bc.per_x, cfg.bc.per_y}) {
        u_ = std::make_unique<StagField>(cfg.nx, cfg.ny);
        v_ = std::make_unique<StagField>(cfg.nx, cfg.ny);
        ustar_ = std::make_unique<StagField>(cfg.nx, cfg.ny);
        vstar_ = std::make_unique<StagField>(cfg.nx, cfg.ny);
        hu_ = std::make_unique<StagField>(cfg.nx, cfg.ny);
        hv_ = std::make_unique<StagField>(cfg.nx, cfg.ny);
        hu_old_ = std::make_unique<StagField>(cfg.nx, cfg.ny);
        hv_old_ = std::make_unique<StagField>(cfg.nx, cfg.ny);
        p_ = std::make_unique<CenterField>(cfg.nx, cfg.ny);
        div_ = std::make_unique<CenterField>(cfg.nx, cfg.ny);
        rhs_ = std::make_unique<CenterField>(cfg.nx, cfg.ny);
        mg_ = std::make_unique<PoissonMG>(
            cfg.nx, cfg.ny, grid_.dx(), grid_.dy(),
            cfg.bc.per_x && cfg.bc.per_y,
            /*mac=*/false);  // 标准 5 点：与 MAC 面梯度恒等 D G = L5
        dt_ = computeDt();
    }

    const Grid& grid() const { return grid_; }
    const SolverConfig& config() const { return cfg_; }
    const StagField& u() const { return *u_; }
    const StagField& v() const { return *v_; }
    const CenterField& p() const { return *p_; }
    StagField& uMut() { return *u_; }
    StagField& vMut() { return *v_; }
    CenterField& pMut() { return *p_; }
    double dt() const { return dt_; }
    double time() const { return time_; }

    // 固定时间步（收敛研究用）：调用后 advance 不再自动调整 dt。
    void setFixedDt(double dt) { dt_ = dt; fixed_dt_ = true; }

    // 设置初值后重新估计时间步（构造时场内为零，只能给出扩散限制）。
    void recomputeDt() { dt_ = computeDt(); }

    // 完成初值设置后调用：施加边界并计算初始动量右端 H^0。
    void initialize() {
        fillGhostU(*u_, cfg_.bc);
        fillGhostV(*v_, cfg_.bc);
        computeMomentumRhs();
        *hu_old_ = *hu_;
        *hv_old_ = *hv_;
        p_->fill(0.0);
        divergence();
    }

    // 推进一个时间步，返回该步统计信息。
    StepStats advance() {
        StepStats st;
        if (!fixed_dt_) dt_ = computeDt();  // 动态步长按当前场估计
        st.dt = dt_;
        predict();
        solvePressure(st);
        correct(st);
        step_++;
        time_ += dt_;
        st.step = step_;
        st.time = time_;
        return st;
    }

    // 计算当前速度场的离散散度（单元中心），返回 max / rms。
    std::pair<double, double> divergence() {
        const double idx = 1.0 / grid_.dx();
        const double idy = 1.0 / grid_.dy();
        double dmax = 0.0, s2 = 0.0;
        for (int j = 0; j < cfg_.ny; ++j) {
            for (int i = 0; i < cfg_.nx; ++i) {
                double d = ((*u_)(i + 1, j) - (*u_)(i, j)) * idx +
                           ((*v_)(i, j + 1) - (*v_)(i, j)) * idy;
                (*div_)(i, j) = d;
                dmax = std::max(dmax, std::fabs(d));
                s2 += d * d;
            }
        }
        int n = cfg_.nx * cfg_.ny;
        return {dmax, std::sqrt(s2 / n)};
    }

    // 全场速度最大变化量（稳态判断用）。
    double maxDelta(const StagField& u0, const StagField& v0) const {
        double m = 0.0;
        for (int j = 0; j < cfg_.ny; ++j) {
            for (int i = 0; i < cfg_.nx; ++i) {
                m = std::max(m, std::fabs((*u_)(i, j) - u0(i, j)));
                m = std::max(m, std::fabs((*v_)(i, j) - v0(i, j)));
            }
        }
        return m;
    }

private:
    SolverConfig cfg_;
    Grid grid_;
    std::unique_ptr<StagField> u_, v_, ustar_, vstar_;
    std::unique_ptr<StagField> hu_, hv_, hu_old_, hv_old_;
    std::unique_ptr<CenterField> p_, div_, rhs_;
    std::unique_ptr<PoissonMG> mg_;
    int step_ = 0;
    double time_ = 0.0;
    double dt_ = 0.0;
    bool fixed_dt_ = false;

    double computeDt() const {
        // 用顶盖速度或场内最大速度估计对流时间步限制。
        double umax = std::max(std::fabs(cfg_.bc.u_top),
                               std::fabs(cfg_.bc.u_bot));
        for (const auto* f : {u_.get(), v_.get()}) {
            for (double x : f->raw()) umax = std::max(umax, std::fabs(x));
        }
        double h = std::min(grid_.dx(), grid_.dy());
        double dt_conv = (umax > 1e-12) ? cfg_.cfl * h / umax : 1e30;
        double dt_diff = cfg_.diff_limit * h * h / cfg_.nu;
        return std::min(dt_conv, dt_diff);
    }

    // 动量右端 H = -conv + nu*lap（不含压力梯度，压力在预估式中单独处理）。
    void computeMomentumRhs() {
        const int nx = cfg_.nx, ny = cfg_.ny;
        const double dx = grid_.dx(), dy = grid_.dy();
        const double idx = 1.0 / dx, idy = 1.0 / dy;
        const double nu = cfg_.nu;

        for (int j = 0; j < ny; ++j) {
            for (int i = 0; i < nx; ++i) {
                // ---------------- u 动量（u 控制体，中心在 u 面 i）----------------
                // 标准 MAC 保守对流，通量速度与输运量分别在控制体界面做面平均，
                // 避免「平均后平方」引入的 (Δu)² 人工耗散（高 Re 下幅值衰减的主因）。
                // x 界面 (i±1/2)：法向 u 与输运 u 同场，均取相邻 u 面平均。
                double ue = 0.5 * ((*u_)(i, j) + (*u_)(i + 1, j));
                double uw = 0.5 * ((*u_)(i - 1, j) + (*u_)(i, j));
                double uu_e = ue * 0.5 * ((*u_)(i, j) + (*u_)(i + 1, j));
                double uu_w = uw * 0.5 * ((*u_)(i - 1, j) + (*u_)(i, j));
                // y 界面 (i, j±1/2)：法向 v 取 x 两点平均，切向 u 取 y 两点平均。
                double uv_s = 0.25 * ((*v_)(i - 1, j) + (*v_)(i, j)) *
                              ((*u_)(i, j - 1) + (*u_)(i, j));
                double uv_n = 0.25 * ((*v_)(i - 1, j + 1) + (*v_)(i, j + 1)) *
                              ((*u_)(i, j) + (*u_)(i, j + 1));
                double conv_u = (uu_e - uu_w) * idx + (uv_n - uv_s) * idy;
                double lap_u = ((*u_)(i + 1, j) + (*u_)(i - 1, j) -
                                2.0 * (*u_)(i, j)) * idx * idx +
                               ((*u_)(i, j + 1) + (*u_)(i, j - 1) -
                                2.0 * (*u_)(i, j)) * idy * idy;
                (*hu_)(i, j) = -conv_u + nu * lap_u;

                // ---------------- v 动量（v 控制体，中心在 v 面 j）----------------
                // y 界面 (j±1/2)：法向 v 与输运 v 同场，逐分量面平均。
                double vn = 0.5 * ((*v_)(i, j) + (*v_)(i, j + 1));
                double vs = 0.5 * ((*v_)(i, j - 1) + (*v_)(i, j));
                double vv_n = vn * 0.5 * ((*v_)(i, j) + (*v_)(i, j + 1));
                double vv_s = vs * 0.5 * ((*v_)(i, j - 1) + (*v_)(i, j));
                // x 界面 (i±1/2, j)：法向 u 取 y 平均，切向 v 取 x 平均。
                double uv_w = 0.25 * ((*u_)(i, j - 1) + (*u_)(i, j)) *
                              ((*v_)(i - 1, j) + (*v_)(i, j));
                double uv_e = 0.25 * ((*u_)(i + 1, j - 1) + (*u_)(i + 1, j)) *
                              ((*v_)(i, j) + (*v_)(i + 1, j));
                double conv_v = (uv_e - uv_w) * idx + (vv_n - vv_s) * idy;
                double lap_v = ((*v_)(i + 1, j) + (*v_)(i - 1, j) -
                                2.0 * (*v_)(i, j)) * idx * idx +
                               ((*v_)(i, j + 1) + (*v_)(i, j - 1) -
                                2.0 * (*v_)(i, j)) * idy * idy;
                (*hv_)(i, j) = -conv_v + nu * lap_v;
            }
        }
    }

    // 预估速度 u* = u^n + dt*(3/2 H^n - 1/2 H^{n-1}) - dt G p^n
    // （首步 H^{n-1}=H^n，退化为一致的一阶启动，局部误差 O(dt²)）。
    void predict() {
        const double beta = (step_ == 0) ? 1.0 : 1.5;
        const double beta2 = (step_ == 0) ? 0.0 : 0.5;

        for (int j = 0; j < cfg_.ny; ++j) {
            for (int i = 0; i < cfg_.nx; ++i) {
                (*ustar_)(i, j) = (*u_)(i, j) +
                    dt_ * (beta * (*hu_)(i, j) - beta2 * (*hu_old_)(i, j)) -
                    dt_ * gradPU(i, j);
                (*vstar_)(i, j) = (*v_)(i, j) +
                    dt_ * (beta * (*hv_)(i, j) - beta2 * (*hv_old_)(i, j)) -
                    dt_ * gradPV(i, j);
            }
        }
        fillGhostU(*ustar_, cfg_.bc);
        fillGhostV(*vstar_, cfg_.bc);
    }

    // 压力增量泊松：-L5 φ = -D u*/dt（MG 解正定算子 -L5）。
    void solvePressure(StepStats& st) {
        const double idx = 1.0 / grid_.dx();
        const double idy = 1.0 / grid_.dy();
        double mean = 0.0;
        for (int j = 0; j < cfg_.ny; ++j) {
            for (int i = 0; i < cfg_.nx; ++i) {
                double d = ((*ustar_)(i + 1, j) - (*ustar_)(i, j)) * idx +
                           ((*vstar_)(i, j + 1) - (*vstar_)(i, j)) * idy;
                double r = -d / dt_;
                (*rhs_)(i, j) = r;
                mean += r;
            }
        }
        mean /= static_cast<double>(cfg_.nx * cfg_.ny);
        for (double& x : rhs_->raw()) x -= mean;  // 保证右端相容

        phi_.assign(rhs_->raw().size(), 0.0);
        auto res = mg_->solve(rhs_->raw(), phi_, cfg_.mg_tol,
                              cfg_.mg_max_cycles);
        st.mg_iters = res.iterations;
        st.mg_res = res.residual;
    }

    void correct(StepStats& st) {
        // 保存旧场用于稳态变化量统计。
        StagField u0 = *u_, v0 = *v_;
        for (int j = 0; j < cfg_.ny; ++j) {
            for (int i = 0; i < cfg_.nx; ++i) {
                // 速度修正与压力增量更新（增量投影，二阶）。
                (*u_)(i, j) = (*ustar_)(i, j) - dt_ * gradPhiU(i, j);
                (*v_)(i, j) = (*vstar_)(i, j) - dt_ * gradPhiV(i, j);
                (*p_)(i, j) += phi(i, j);
            }
        }
        fillGhostU(*u_, cfg_.bc);
        fillGhostV(*v_, cfg_.bc);

        auto dv = divergence();
        st.div_max = dv.first;
        st.div_rms = dv.second;
        st.du_max = maxDelta(u0, v0);

        // 时间层级轮转：H^{n-1} <- H^n，再基于新速度 u^{n+1} 计算 H^{n+1}。
        *hu_old_ = *hu_;
        *hv_old_ = *hv_;
        computeMomentumRhs();
    }

    // u 面 i 上的压力 x 方向梯度 (p_right - p_left)/dx。
    double gradPU(int i, int j) const {
        if (cfg_.bc.per_x) {
            int iw = (i - 1 + cfg_.nx) % cfg_.nx;
            int ie = i % cfg_.nx;
            return ((*p_)(ie, j) - (*p_)(iw, j)) / grid_.dx();
        }
        if (i <= 0 || i >= cfg_.nx) return 0.0;   // 固壁齐次 Neumann
        return ((*p_)(i, j) - (*p_)(i - 1, j)) / grid_.dx();
    }

    // v 面 j 上的压力 y 方向梯度 (p_top - p_bottom)/dy。
    double gradPV(int i, int j) const {
        if (cfg_.bc.per_y) {
            int js = (j - 1 + cfg_.ny) % cfg_.ny;
            int jn = j % cfg_.ny;
            return ((*p_)(i, jn) - (*p_)(i, js)) / grid_.dy();
        }
        if (j <= 0 || j >= cfg_.ny) return 0.0;
        return ((*p_)(i, j) - (*p_)(i, j - 1)) / grid_.dy();
    }

    // 压力修正量 phi 的 u 面 x 梯度（投影修正用，与 gradPU 同构）。
    double gradPhiU(int i, int j) const {
        if (cfg_.bc.per_x) {
            int iw = (i - 1 + cfg_.nx) % cfg_.nx;
            int ie = i % cfg_.nx;
            return (phi(ie, j) - phi(iw, j)) / grid_.dx();
        }
        if (i <= 0 || i >= cfg_.nx) return 0.0;
        return (phi(i, j) - phi(i - 1, j)) / grid_.dx();
    }

    // 压力修正量 phi 的 v 面 y 梯度。
    double gradPhiV(int i, int j) const {
        if (cfg_.bc.per_y) {
            int js = (j - 1 + cfg_.ny) % cfg_.ny;
            int jn = j % cfg_.ny;
            return (phi(i, jn) - phi(i, js)) / grid_.dy();
        }
        if (j <= 0 || j >= cfg_.ny) return 0.0;
        return (phi(i, j) - phi(i, j - 1)) / grid_.dy();
    }

    // 压力修正量 phi（与 p 同布局）的面/邻居访问。
    double phi(int i, int j) const {
        int ii = i, jj = j;
        if (cfg_.bc.per_x) {
            ii = (ii + cfg_.nx) % cfg_.nx;
        } else {
            ii = std::clamp(ii, 0, cfg_.nx - 1);
        }
        if (cfg_.bc.per_y) {
            jj = (jj + cfg_.ny) % cfg_.ny;
        } else {
            jj = std::clamp(jj, 0, cfg_.ny - 1);
        }
        return phi_[static_cast<size_t>(ii) +
                    static_cast<size_t>(jj) * cfg_.nx];
    }

    std::vector<double> phi_;
};

}  // namespace ns2d
