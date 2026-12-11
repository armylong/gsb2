#pragma once
//
// 解析参考解，用于收敛性与正确性核对
//
#include "types.h"
#include "mesh.h"
#include <vector>

namespace heat1d {

// ---- 参考解 1：单层稳态，常体积热源 ----
// -(k T')' = qv, T(0)=T0, T(L)=TL  →  T = T0 + C1 x - qv x²/(2k)
struct SteadySourceRef {
    double L, k, qv, T0, TL, C1;
    SteadySourceRef(double L_, double k_, double qv_, double T0_, double TL_);
    double T(double x) const;
    double flux_left() const;   // +x 向壁面热流
    double flux_right() const;
};

// ---- 参考解 2：单层特征函数瞬态解 ----
// T = sin(pi x/L) exp(-a pi² t / L²), 两端 T=0，无热源
struct EigenTransientRef {
    double L, alpha, omega;
    EigenTransientRef(double L_, double k_, double rho_c_);
    double T(double x, double t) const;
};

// ---- 参考解 3：多层制造解（Method of Manufactured Solutions）----
// T_ref(x,t) = sin(2π x/L) · (1 + t)
// 界面上 T 与 J=-kT' 天然连续（sin 与 cos 在同一 x 上取值唯一），
// 每层内由源项 qv = ρc T_t - k T_xx 强制 PDE 成立。
struct MMSRef {
    double L;
    std::vector<double> x_bounds;   // nlayers+1 个界面坐标
    std::vector<double> k, rho_c;

    MMSRef(const std::vector<Layer>& layers);
    int layer_at(double x) const;
    double T(double x, double t) const;
    double dT_dx(double x, double t) const;
    double flux(double x, double t) const;       // J = -k T_x
    double source(double x, double t) const;     // 每层体积热源
    // 构造与该参考解配套的 Case（两端 Dirichlet，源项已写入各层）
    Case make_case(double dt, double t_end, double theta,
                   int cells_per_layer, double stretch = 1.0) const;
};

// ---- 参考解 3b：多层稳态制造解（时间无关）----
// T_ref(x) = sin(2π x/L)，每层常数源 qv = -k T_xx = k (2π/L)^2 sin(...)
// 用于核对纯空间离散在材料突变界面的二阶精度。
struct SteadyMMSRef {
    double L;
    std::vector<double> x_bounds;
    std::vector<double> k, rho_c;

    explicit SteadyMMSRef(const std::vector<Layer>& layers);
    int layer_at(double x) const;
    double T(double x) const;
    double dT_dx(double x) const;
    double flux(double x) const;
    double source(double x) const;
    Case make_case(int cells_per_layer, double stretch = 1.0) const;
};

// 体积加权 L2 误差与最大绝对误差（单元中心值对参考解）
struct ErrorNorms {
    double l2;
    double linf;
};
ErrorNorms compute_errors(const Mesh& m, const std::vector<double>& T_num,
                          const std::function<double(double)>& T_ref);

// 观测收敛阶 p = ln(e1/e2)/ln(r)，r 为网格步长比
double observed_order(double e_coarse, double e_fine, double ratio = 2.0);

} // namespace heat1d
