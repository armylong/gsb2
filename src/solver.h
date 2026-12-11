#pragma once
//
// 一维多层非稳态导热求解器（单元中心有限体积 + θ 时间格式 + Thomas 追赶法）
//
// 守恒性质：
//   * 单元方程严格为能量平衡，界面热流 J 在界面两侧是同一个量 → 层间热流连续
//   * 全域求和后内部界面通量两两抵消 → 总能量变化 = 边界净流入 + 内部热源
//   * 调和平均界面系数保证薄层/强隔热层组合下通量不失衡
//
#include "types.h"
#include "mesh.h"
#include <vector>

namespace heat1d {

struct EnergyLog {
    double t = 0.0;            // 当前时刻
    double E = 0.0;            // 总内能 E = Σ ρc·dx·T
    double q_left = 0.0;       // 左壁热流（+x 为正）
    double q_right = 0.0;      // 右壁热流（+x 为正）
    double cum_input = 0.0;    // 累计净流入能量（边界+热源，θ 加权积分）
    double balance_res = 0.0;  // (E-E0) - cum_input，离散守恒残差
};

class Solver {
public:
    explicit Solver(const Case& cs);

    // 稳态边值问题（忽略时间参数）
    void solve_steady();

    // 非稳态推进
    void run();

    const std::vector<double>& temperature() const { return T_; }
    const Mesh& mesh() const { return mesh_; }
    const Case& problem() const { return case_; }
    const std::vector<EnergyLog>& energy_log() const { return log_; }

    double total_energy() const;
    double boundary_flux_left(double t, const std::vector<double>& T) const;
    double boundary_flux_right(double t, const std::vector<double>& T) const;
    // 内部界面 i（1..n-1）的 +x 向热流；材料界面两侧调用得到同一数值
    double face_flux(int i, const std::vector<double>& T) const;
    // 界面通量对 4 个相邻单元温度的线性系数（材料界面二阶修正）
    void face_flux_coeffs(int i, double c[4]) const;

    double T_min_seen() const { return T_min_; }
    double T_max_seen() const { return T_max_; }

    // 可选：注入随时间变化的体积热源 qv(x,t)（MMS 验证用）。
    // 不设置时使用各层静态 qv。
    void set_source_function(std::function<double(double, double)> qv_xt) {
        source_fn_ = std::move(qv_xt);
    }
    // 用给定函数初始化全场温度（MMS 验证用）
    void set_initial_temperature(const std::function<double(double)>& T0);

private:
    void thomas_solve(const std::vector<double>& lower,
                      const std::vector<double>& diag,
                      const std::vector<double>& upper,
                      const std::vector<double>& rhs,
                      std::vector<double>& out);

    Case case_;
    Mesh mesh_;
    std::vector<double> T_;
    std::vector<EnergyLog> log_;
    double T_min_ = 0.0, T_max_ = 0.0;
    std::function<double(double, double)> source_fn_; // qv(x,t)，可空
};

} // namespace heat1d
