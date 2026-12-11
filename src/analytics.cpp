#include "analytics.h"
#include <cmath>
#include <stdexcept>

namespace heat1d {

// ---------------- 稳态常热源参考解 ----------------
SteadySourceRef::SteadySourceRef(double L_, double k_, double qv_,
                                 double T0_, double TL_)
    : L(L_), k(k_), qv(qv_), T0(T0_), TL(TL_) {
    // T(L) = T0 + C1 L - qv L²/(2k) = TL
    C1 = (TL - T0) / L + qv * L / (2.0 * k);
}
double SteadySourceRef::T(double x) const {
    return T0 + C1 * x - qv * x * x / (2.0 * k);
}
double SteadySourceRef::flux_left() const {
    return -k * (C1 - 0.0); // J(0) = -k C1
}
double SteadySourceRef::flux_right() const {
    return -k * (C1 - qv * L / k);
}

// ---------------- 单层特征瞬态参考解 ----------------
EigenTransientRef::EigenTransientRef(double L_, double k_, double rho_c_)
    : L(L_), alpha(k_ / rho_c_), omega(3.14159265358979323846 / L_) {}
double EigenTransientRef::T(double x, double t) const {
    return std::sin(omega * x) * std::exp(-alpha * omega * omega * t);
}

// ---------------- 多层制造解 ----------------
MMSRef::MMSRef(const std::vector<Layer>& layers) {
    L = 0.0;
    x_bounds.push_back(0.0);
    for (const auto& l : layers) {
        k.push_back(l.k);
        rho_c.push_back(l.rho_c);
        L += l.thickness;
        x_bounds.push_back(L);
    }
}

int MMSRef::layer_at(double x) const {
    for (size_t i = 1; i < x_bounds.size(); ++i)
        if (x <= x_bounds[i] + 1e-12 * L)
            return static_cast<int>(i - 1);
    return static_cast<int>(x_bounds.size()) - 2;
}

double MMSRef::T(double x, double t) const {
    const double pi = 3.14159265358979323846;
    return std::sin(2.0 * pi * x / L) * (1.0 + t);
}
double MMSRef::dT_dx(double x, double t) const {
    const double pi = 3.14159265358979323846;
    return (2.0 * pi / L) * std::cos(2.0 * pi * x / L) * (1.0 + t);
}
double MMSRef::flux(double x, double t) const {
    return -k[layer_at(x)] * dT_dx(x, t);
}
double MMSRef::source(double x, double t) const {
    const int li = layer_at(x);
    const double pi = 3.14159265358979323846;
    const double Tt = std::sin(2.0 * pi * x / L);
    const double Txx = -std::pow(2.0 * pi / L, 2) *
                       std::sin(2.0 * pi * x / L) * (1.0 + t);
    return rho_c[li] * Tt - k[li] * Txx;
}

Case MMSRef::make_case(double dt, double t_end, double theta,
                       int cells_per_layer, double stretch) const {
    Case c;
    c.title = "MMS multilayer";
    const int nlayers = static_cast<int>(k.size());
    for (int li = 0; li < nlayers; ++li) {
        Layer L;
        L.thickness = x_bounds[li + 1] - x_bounds[li];
        L.k = k[li];
        L.rho_c = rho_c[li];
        L.n_cells = cells_per_layer;
        L.stretch = stretch;
        L.qv = 0.0; // 时变源由 Solver::set_source_function 注入
        c.layers.push_back(L);
    }
    // 注意：qv 随时间变化，而输入文件只支持常数源；该 Case 由验证程序
    // 在每步直接按 source(x,t) 装配，不经过文件解析路径。
    c.left.type = BCType::DIRICHLET;  c.left.mode = "const"; c.left.v0 = T(0.0, 0.0);
    c.right.type = BCType::DIRICHLET; c.right.mode = "const"; c.right.v0 = T(L, 0.0);
    // 两端 sin(0)=sin(2π)=0，恒为零
    c.dt = dt; c.t_end = t_end; c.theta = theta;
    c.T_init = 0.0; // 逐单元在外部按 T(x,0) 赋值
    return c;
}

// ---------------- 多层稳态制造解 ----------------
SteadyMMSRef::SteadyMMSRef(const std::vector<Layer>& layers) {
    L = 0.0;
    x_bounds.push_back(0.0);
    for (const auto& l : layers) {
        k.push_back(l.k);
        rho_c.push_back(l.rho_c);
        L += l.thickness;
        x_bounds.push_back(L);
    }
}
int SteadyMMSRef::layer_at(double x) const {
    for (size_t i = 1; i < x_bounds.size(); ++i)
        if (x <= x_bounds[i] + 1e-12 * L)
            return static_cast<int>(i - 1);
    return static_cast<int>(x_bounds.size()) - 2;
}
double SteadyMMSRef::T(double x) const {
    const double pi = 3.14159265358979323846;
    return std::sin(2.0 * pi * x / L);
}
double SteadyMMSRef::dT_dx(double x) const {
    const double pi = 3.14159265358979323846;
    return (2.0 * pi / L) * std::cos(2.0 * pi * x / L);
}
double SteadyMMSRef::flux(double x) const {
    return -k[layer_at(x)] * dT_dx(x);
}
double SteadyMMSRef::source(double x) const {
    // 稳态 PDE -(k T')' = qv，T_xx = -(2π/L)^2 sin → qv = k(2π/L)^2 sin
    const double pi = 3.14159265358979323846;
    return k[layer_at(x)] * std::pow(2.0 * pi / L, 2)
           * std::sin(2.0 * pi * x / L);
}
Case SteadyMMSRef::make_case(int cells_per_layer, double stretch) const {
    Case c;
    c.title = "steady MMS multilayer";
    const int nlayers = static_cast<int>(k.size());
    for (int li = 0; li < nlayers; ++li) {
        Layer L;
        L.thickness = x_bounds[li + 1] - x_bounds[li];
        L.k = k[li];
        L.rho_c = rho_c[li];
        L.n_cells = cells_per_layer;
        L.stretch = stretch;
        L.qv = 0.0; // 源随 x 变化，由 source_fn 注入
        c.layers.push_back(L);
    }
    c.left.type = BCType::DIRICHLET;  c.left.v0 = T(0.0);
    c.right.type = BCType::DIRICHLET; c.right.v0 = T(L);
    c.steady = true;
    c.T_init = 0.0;
    return c;
}

ErrorNorms compute_errors(const Mesh& m, const std::vector<double>& T_num,
                          const std::function<double(double)>& T_ref) {
    double acc = 0.0, linf = 0.0, wsum = 0.0;
    for (int i = 0; i < m.n; ++i) {
        const double e = T_num[i] - T_ref(m.xc[i]);
        acc += m.dx[i] * e * e;
        wsum += m.dx[i];
        linf = std::max(linf, std::abs(e));
    }
    return {std::sqrt(acc / wsum), linf};
}

double observed_order(double e_coarse, double e_fine, double ratio) {
    return std::log(e_coarse / e_fine) / std::log(ratio);
}

} // namespace heat1d
