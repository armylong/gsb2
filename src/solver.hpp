// =============================================================================
// solver.hpp — 有限体积 + MUSCL 重构 + SSP-RK3 的二维对流扩散反应求解器
// =============================================================================
#pragma once

#include "problem.hpp"

namespace pde {

class Solver {
public:
    /// 构造不做重计算; 调用 run() 前会自动执行 validatePhysics()
    Solver(const Problem& problem, const Grid& grid, SolverOptions options);

    /// 检查边界配对、网格、选项, 并在全部面采样点上检查速度有限、
    /// 扩散张量有限且半正定。非法参数抛 ConfigError/PdeError。
    void validatePhysics() const;

    /// 基于全场采样估计显式格式稳定时间步上限(含 CFL/行和安全系数)
    double stableDtCap() const;

    /// 执行时间积分; 返回完整诊断报告(含最终浓度可通过 finalC() 取)
    RunReport run();

    const std::vector<double>& finalC() const { return c_; }
    const Grid& grid() const { return g_; }
    const Problem& problem() const { return p_; }
    const SolverOptions& options() const { return o_; }

    /// 计算右端项 L(C,t) = -div J + R + f, 并返回 Σ_cell L * 体积 (质量变化率)
    double computeRhs(const std::vector<double>& c, double t,
                      std::vector<double>& rhs) const;

private:
    // 斜率(逐方向限幅重构)
    void computeSlopes(const std::vector<double>& c,
                       std::vector<double>& sx,
                       std::vector<double>& sy) const;

    // 单元中心处 y 方向导数(内部二阶中心; 边界二阶单侧; 周期包裹)
    double yGradCell(const std::vector<double>& c, int i, int j) const;
    double xGradCell(const std::vector<double>& c, int i, int j) const;

    // 各类 x 向面(法向沿 x)的总通量 J_x = 对流 + 扩散
    double xInteriorFlux(const std::vector<double>& c, double t,
                         int f, int j) const;
    double xPeriodicFlux(const std::vector<double>& c, double t, int j) const;
    double xBoundaryFlux(const std::vector<double>& c, double t,
                          int j, Side side) const;
    // 各类 y 向面(法向沿 y)的总通量 J_y
    double yInteriorFlux(const std::vector<double>& c, double t,
                         int i, int g) const;
    double yPeriodicFlux(const std::vector<double>& c, double t, int i) const;
    double yBoundaryFlux(const std::vector<double>& c, double t,
                         int i, Side side) const;

    // 面通量数组索引
    int fxId(int f, int j) const { return j * (g_.nx + 1) + f; }
    int fyId(int i, int g) const { return g * g_.nx + i; }

    /// 尝试以 dt 从当前 c_ 推进一个 SSP-RK3 步; 失败(NaN/Inf)返回 false 且不改 c_
    bool attemptStep(double dt, double tNow, double& budgetIncrement);

    double massOf(const std::vector<double>& c) const;

    const Problem& p_;
    const Grid& g_;
    SolverOptions o_;
    BcSet bc_;

    std::vector<double> c_;

    // 复用工作数组, 避免热循环内分配
    mutable std::vector<double> sx_, sy_;
    mutable std::vector<double> fx_, fy_;
    std::vector<double> k1_, k2_, k3_;
    std::vector<double> stageU1_, stageU2_, cNext_;
};

/// 对给定精确解计算离散误差范数(单元中心, 物理积分权重 dx*dy)
struct ErrorNorms {
    double l1 = 0.0;   // ∫|e| dA 的离散近似
    double l2 = 0.0;   // sqrt(∫ e^2 dA)
    double linfty = 0.0;
    double exactL2 = 0.0; // 精确解 L2 范数(供相对误差参考)
};

ErrorNorms computeErrors(const Grid& g, const std::vector<double>& c,
                         const Problem& p, double t);

/// 收敛阶: log(e_coarse/e_fine)/log(refine)
double convergenceRate(double errCoarse, double errFine, int refine = 2);

} // namespace pde
