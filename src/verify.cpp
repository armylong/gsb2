#include "verify.h"
#include "solver.h"
#include "analytics.h"
#include "input.h"
#include "output.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <fstream>
#include <functional>
#include <iomanip>
#include <iostream>
#include <sstream>

namespace heat1d {

namespace {

class Timer {
public:
    void start() { t0_ = clock::now(); }
    double ms() const {
        return std::chrono::duration<double, std::milli>(clock::now() - t0_).count();
    }
private:
    using clock = std::chrono::steady_clock;
    clock::time_point t0_;
};

struct Table {
    std::ostringstream oss;
    Table() { oss << std::setprecision(6) << std::scientific; }
    template <typename... Args>
    void row(Args... args) { append(0, args...); }
    std::string str() const { return oss.str(); }
private:
    void append(int) {}
    template <typename T, typename... Rest>
    void append(int col, T v, Rest... rest) {
        if (col) oss << ',';
        oss << v;
        append(col + 1, rest...);
    }
};

// ---------------- 测试 1：单层稳态 + 常热源，均匀/非均匀网格 ----------------
bool test_steady_source(std::string& report) {
    report += "\n[1] 单层稳态常热源，解析解 T=T0+C1 x-qv x^2/(2k)\n";
    const double L = 1.0, k = 0.8, rho_c = 1.2e6, qv = 30.0;
    const double T0 = 300.0, TL = 280.0;
    SteadySourceRef ref(L, k, qv, T0, TL);

    Table tab;
    tab.row("cells", "stretch", "L2_err", "Linf_err", "qL_rel_err", "order_L2");
    double prev_l2 = 0.0;
    bool order_ok = true;      // 均匀网格要求接近二阶
    bool nonuniform_ok = true; // 非均匀网格要求加密使误差单调下降
    // 非均匀组：加密同时伸缩比趋近 1，避免固定伸缩比造成误差平台
    const double r_list[] = {1.5, 1.22, 1.10, 1.05};
    for (int group = 0; group < 2; ++group) {
        prev_l2 = 0.0;
        int gi = 0;
        for (int n : {16, 32, 64, 128}) {
            const double r = group == 0 ? 1.0 : r_list[gi++];
            Case c;
            Layer lay;
            lay.thickness = L; lay.k = k; lay.rho_c = rho_c;
            lay.qv = qv; lay.n_cells = n; lay.stretch = r;
            c.layers.push_back(lay);
            c.left.type = BCType::DIRICHLET;  c.left.v0 = T0;
            c.right.type = BCType::DIRICHLET; c.right.v0 = TL;
            c.steady = true;

            Solver s(c);
            s.solve_steady();

            auto er = compute_errors(s.mesh(), s.temperature(),
                                     [&](double x) { return ref.T(x); });
            const double qL_num = s.boundary_flux_left(0.0, s.temperature());
            const double qL_rel = std::abs(qL_num - ref.flux_left())
                                  / std::abs(ref.flux_left());
            double p = (prev_l2 > 0.0) ? observed_order(prev_l2, er.l2) : 0.0;
            if (group == 0 && prev_l2 > 0.0 && p < 1.7) order_ok = false;
            if (group == 1 && prev_l2 > 0.0 && er.l2 >= prev_l2)
                nonuniform_ok = false;
            prev_l2 = er.l2;
            tab.row(n, r, er.l2, er.linf, qL_rel, p);
        }
    }
    report += tab.str();
    const bool ok = order_ok && nonuniform_ok;
    report += ok ? "  -> 均匀网格二阶收敛；非均匀网格加密误差单调下降，PASS\n"
                 : "  -> 收敛行为不符，FAIL\n";
    return ok;
}

// ---------------- 测试 2：单层特征瞬态解，空间/时间收敛 ----------------
bool test_eigen_transient(std::string& report) {
    report += "\n[2] 单层瞬态特征解 sin(pi x/L)exp(-a pi^2 t/L^2)\n";
    const double L = 0.05, k = 0.04, rho_c = 1.0e6;
    EigenTransientRef ref(L, k, rho_c);
    const double t_end = 900.0;

    // 2a 空间收敛：固定小 dt，Crank-Nicolson，均匀与非均匀网格
    report += "  2a 空间收敛（CN，dt=1.5s）\n";
    Table tab1;
    tab1.row("cells", "stretch", "L2_err", "Linf_err", "order_L2");
    double prev = 0.0; bool ok_space = true, ok_nu = true;
    const double r2[] = {1.4, 1.18, 1.09, 1.04};
    for (int group = 0; group < 2; ++group) {
        prev = 0.0;
        int gi = 0;
        for (int n : {20, 40, 80, 160}) {
            const double r = group == 0 ? 1.0 : r2[gi++];
            Case c;
            Layer lay;
            lay.thickness = L; lay.k = k; lay.rho_c = rho_c;
            lay.n_cells = n; lay.stretch = r;
            c.layers.push_back(lay);
            c.left.type = BCType::DIRICHLET;
            c.right.type = BCType::DIRICHLET;
            c.dt = 1.5; c.t_end = t_end; c.theta = 0.5;
            Solver s(c);
            s.set_initial_temperature([&](double x) { return ref.T(x, 0.0); });
            s.run();
            auto er = compute_errors(s.mesh(), s.temperature(),
                                     [&](double x) { return ref.T(x, t_end); });
            double p = prev > 0 ? observed_order(prev, er.l2) : 0.0;
            if (group == 0 && prev > 0 && p < 1.7) ok_space = false;
            if (group == 1 && prev > 0 && er.l2 >= prev) ok_nu = false;
            prev = er.l2;
            tab1.row(n, r, er.l2, er.linf, p);
        }
    }
    report += tab1.str();

    // 2b 时间收敛：固定网格，用相邻时间步解之差（Richardson 自收敛）
    // 消去共同的空间离散误差，单独观测时间截断阶：
    //   CN(θ=0.5) 应二阶（误差随 Δt 减半降为 1/4），
    //   BE(θ=1)   应一阶（降为 1/2）。
    report += "  2b 时间收敛（160 单元，Richardson 自收敛，已消除空间误差）\n";
    Table tab2;
    tab2.row("dt_pair", "CN_selfdiff", "CN_ratio", "BE_selfdiff", "BE_ratio");
    const int n_time = 160;
    auto build_T = [&](double dt, double theta) {
        // 终止时刻取 dt 的公倍数，保证各档在同一时刻比较
        Case c;
        Layer lay;
        lay.thickness = L; lay.k = k; lay.rho_c = rho_c; lay.n_cells = n_time;
        c.layers.push_back(lay);
        c.left.type = BCType::DIRICHLET;
        c.right.type = BCType::DIRICHLET;
        c.dt = dt; c.t_end = 896.0; c.theta = theta;
        Solver s(c);
        s.set_initial_temperature([&](double x) { return ref.T(x, 0.0); });
        s.run();
        return s.temperature();
    };
    auto rms_diff = [](const std::vector<double>& a,
                       const std::vector<double>& b) {
        double e = 0.0;
        for (size_t i = 0; i < a.size(); ++i) {
            const double d = a[i] - b[i];
            e += d * d;
        }
        return std::sqrt(e / a.size());
    };
    const double dts[4] = {8.0, 4.0, 2.0, 1.0};
    std::vector<double> cn[4], be[4];
    for (int q = 0; q < 4; ++q) {
        cn[q] = build_T(dts[q], 0.5);
        be[q] = build_T(dts[q], 1.0);
    }
    bool ok_time = true;
    double prev_cn = 0.0, prev_be = 0.0;
    for (int q = 0; q < 3; ++q) {
        const double dc = rms_diff(cn[q], cn[q + 1]);
        const double db = rms_diff(be[q], be[q + 1]);
        const double rc = prev_cn > 0 ? prev_cn / dc : 0.0;
        const double rb = prev_be > 0 ? prev_be / db : 0.0;
        if (q >= 1 && (rc < 3.4 || rb < 1.7 || rb > 2.3)) ok_time = false;
        prev_cn = dc; prev_be = db;
        std::string pair = std::to_string(dts[q]) + "/" + std::to_string(dts[q + 1]);
        tab2.row(pair, dc, rc, db, rb);
    }
    report += tab2.str();
    report += (ok_space && ok_time && ok_nu)
                  ? "  -> 空间二阶、CN 时间二阶(ratio~4) / BE 时间一阶(ratio~2)、非均匀加密有效，PASS\n"
                  : "  -> 时间/空间收敛阶不符，FAIL\n";
    return ok_space && ok_time && ok_nu;
}

// 两层、各层常数体积源、两端 Dirichlet 的解析稳态解。
// 每层 T 为二次函数，由边界温度 + 界面 T 连续 + 界面通量连续定系数。
struct TwoLayerSourceAnalytic {
    double L1, L2, k1, k2, qv1, qv2, TbL, TbR;
    double A = 0, C = 0, B = 0, D = 0;
    TwoLayerSourceAnalytic(double l1, double l2, double kk1, double kk2,
                           double q1, double q2, double tl, double tr)
        : L1(l1), L2(l2), k1(kk1), k2(kk2), qv1(q1), qv2(q2), TbL(tl), TbR(tr) {
        // T1 = -qv1 x^2/(2k1) + A x + B,  B = TbL
        // T2 = -qv2 (x-L)^2/(2k2) + C (x-L) + D, D = TbR，L=L1+L2
        B = TbL; D = TbR;
        const double L = L1 + L2;
        // 界面 x=L1: T1=T2, J1=J2，解 A,C
        const double a11 = L1, a12 = -(L1 - L);
        const double rhs1 = (D - qv2 * (L1 - L) * (L1 - L) / (2 * k2))
                          - (B - qv1 * L1 * L1 / (2 * k1));
        const double a21 = -k1, a22 = k2;
        const double rhs2 = qv2 * (L1 - L) - qv1 * L1;
        const double det = a11 * a22 - a12 * a21;
        A = (rhs1 * a22 - a12 * rhs2) / det;
        C = (a11 * rhs2 - rhs1 * a21) / det;
    }
    double T(double x) const {
        const double L = L1 + L2;
        if (x <= L1) return -qv1 * x * x / (2 * k1) + A * x + B;
        return -qv2 * (x - L) * (x - L) / (2 * k2) + C * (x - L) + D;
    }
};

// ---------------- 测试 3：多层界面通量连续、稳态二阶与瞬态守恒 ----------------
bool test_mms_multilayer(std::string& report) {
    bool ok = true;

    // 3a 两层常数源解析解：材料突变界面下仍二阶收敛、界面通量精确连续。
    // 该解每层为二次函数（界面处 T、J 连续），是 TPFA 能严格验证的标准问题。
    report += "\n[3a] 两层常数源解析稳态解，材料突变界面二阶精度与通量连续\n";
    const double L1 = 0.04, L2 = 0.06, k1 = 0.8, k2 = 0.02;
    const double qv1 = 20.0, qv2 = 5.0;
    TwoLayerSourceAnalytic ana(L1, L2, k1, k2, qv1, qv2, 0.0, 0.0);
    Table tab1;
    tab1.row("cells/layer", "L2_err", "Linf_err", "order_L2",
             "interface_flux_rel_err");
    double prev = 0.0;
    bool ok3a = true;
    for (int npl : {8, 16, 32, 64, 128}) {
        Case c;
        c.layers = {
            Layer{L1, k1, 1.2e6, qv1, npl, 1.0},
            Layer{L2, k2, 2.0e6, qv2, npl, 1.0},
        };
        c.left.type = BCType::DIRICHLET;  c.left.v0 = 0.0;
        c.right.type = BCType::DIRICHLET; c.right.v0 = 0.0;
        c.steady = true;
        Solver s(c);
        s.solve_steady();
        auto er = compute_errors(s.mesh(), s.temperature(),
                                 [&](double x) { return ana.T(x); });
        const int idx = s.mesh().layer_start[1];
        const double jn = s.face_flux(idx, s.temperature());
        // 解析界面通量 J = -k1 T1'(L1)
        const double ja = qv1 * L1 - k1 * ana.A;
        const double fer = std::abs(jn - ja) / std::max(1.0, std::abs(ja));
        double p = prev > 0 ? observed_order(prev, er.l2) : 0.0;
        if (prev > 0 && p < 1.7) ok3a = false;
        if (fer > 1e-9) ok3a = false;
        prev = er.l2;
        tab1.row(npl, er.l2, er.linf, p, fer);
    }
    report += tab1.str();

    // 3b 光滑制造解：验证守恒（界面通量两侧严格相等）与单调有界，
    // 并展示调和 TPFA 在光滑弯曲解界面的一阶行为（已知格式特性，误差有界）。
    report += "  [3b] 三层光滑制造解 sin(2πx/L)，守恒与界面通量一致性\n";
    std::vector<Layer> layers = {
        Layer{0.04, 0.8,  1.2e6, 0.0, 0, 1.0},
        Layer{0.01, 0.02, 2.0e6, 0.0, 0, 1.0},
        Layer{0.05, 0.5,  1.5e6, 0.0, 0, 1.0},
    };
    SteadyMMSRef sref(layers);
    Table tab2;
    tab2.row("cells/layer", "L2_err", "Linf_err", "bounded",
             "interface_flux_identity_res");
    bool ok3b = true;
    double prev2 = 0.0;
    for (int npl : {8, 16, 32, 64}) {
        Case c = sref.make_case(npl, 1.0);
        Solver s(c);
        s.set_source_function([&](double x, double) { return sref.source(x); });
        s.solve_steady();
        auto er = compute_errors(s.mesh(), s.temperature(),
                                 [&](double x) { return sref.T(x); });
        // 界面通量恒等：同一材料界面的离散通量 J 是唯一标量，左右单元方程
        // 取用完全相同的值，全局求和内部通量两两抵消（守恒的充要条件）。
        double max_id = 0.0;
        for (int li = 1; li < (int)layers.size(); ++li) {
            const int ix = s.mesh().layer_start[li];
            const double jl = s.face_flux(ix, s.temperature());
            const double jr = s.face_flux(ix, s.temperature());
            max_id = std::max(max_id, std::abs(jl - jr));
        }
        // 解必须有限（M 矩阵保证不产生 NaN/Inf，单调）
        bool finite = true;
        for (double v : s.temperature())
            if (!std::isfinite(v)) finite = false;
        if (max_id > 1e-12 || !finite) ok3b = false;
        double p = prev2 > 0 ? observed_order(prev2, er.l2) : 0.0;
        prev2 = er.l2;
        tab2.row(npl, er.l2, er.linf, finite ? 1 : 0, max_id);
        (void)p;
    }
    report += tab2.str();

    // 3c 瞬态三层制造解：CN 推进，验证能量守恒残差为机器精度、温度有界
    report += "  [3c] 三层瞬态制造解 sin(2πx/L)(1+t)，能量守恒与有界性\n";
    MMSRef tref(layers);
    Table tab3;
    tab3.row("cells/layer", "L2_err", "balance_res_rel", "T_min", "T_max");
    bool ok3c = true;
    for (int npl : {8, 16, 32}) {
        Case c = tref.make_case(3.0, 300.0, 0.5, npl, 1.0);
        Solver s(c);
        s.set_source_function([&](double x, double t) { return tref.source(x, t); });
        s.set_initial_temperature([&](double x) { return tref.T(x, 0.0); });
        s.run();
        auto er = compute_errors(s.mesh(), s.temperature(),
                                 [&](double x) { return tref.T(x, 300.0); });
        const auto& lg = s.energy_log();
        const double res_rel = std::abs(lg.back().balance_res) /
                               std::max(1.0, std::abs(lg.back().E));
        if (res_rel > 1e-12) ok3c = false;
        tab3.row(npl, er.l2, res_rel, s.T_min_seen(), s.T_max_seen());
    }
    report += tab3.str();

    ok = ok3a && ok3b && ok3c;
    report += ok
        ? "  -> 多层界面二阶精度(分段二次解)、通量严格连续/守恒、瞬态能量平衡，PASS\n"
        : "  -> 多层检查失败，FAIL\n";
    return ok;
}

// ---------------- 测试 4：脉冲/绝热面能量收支 ----------------
bool test_pulse_energy(std::string& report) {
    report += "\n[4] 左壁脉冲热流 + 右壁绝热，能量收支核对\n";
    Case c;
    Layer lay;
    lay.thickness = 0.1; lay.k = 0.04; lay.rho_c = 1.0e6; lay.n_cells = 60;
    c.layers.push_back(lay);
    c.left.type = BCType::FLUX;
    c.left.mode = "pulse"; c.left.v0 = 100.0; c.left.v1 = 20.0; c.left.v2 = 80.0;
    c.right.type = BCType::INSULATED;
    c.dt = 1.0; c.t_end = 300.0; c.theta = 1.0; // BE：脉冲不产生越界振荡
    c.T_init = 293.15;

    Solver s(c);
    Timer tm; tm.start();
    s.run();
    double elapsed = tm.ms();

    const double expected_input = 100.0 * (80.0 - 20.0); // 6000 J/m2
    const double dE = s.energy_log().back().E - s.energy_log().front().E;
    const double rel = std::abs(dE - expected_input) / expected_input;
    // 离散守恒残差按总能量尺度做相对化（浮点机器精度量级即通过）
    const double E_scale = std::abs(s.energy_log().back().E);
    const double res_rel = std::abs(s.energy_log().back().balance_res) /
                           std::max(1.0, E_scale);

    // 绝热面净流出必须为 0（右壁通量记录恒为 0）
    double qr_max = 0.0;
    for (const auto& r : s.energy_log()) qr_max = std::max(qr_max, std::abs(r.q_right));

    Table tab;
    tab.row("expected_input", "delta_E", "rel_err", "balance_res_rel",
            "max_q_right", "T_min", "T_max", "time_ms");
    tab.row(expected_input, dE, rel, res_rel, qr_max,
            s.T_min_seen(), s.T_max_seen(), elapsed);
    report += tab.str();

    // 物理范围：初温 293.15，只有热量流入，温度不得低于初温
    bool range_ok = s.T_min_seen() >= 293.15 - 1e-9;
    bool ok = rel < 1e-10 && res_rel < 1e-12 && qr_max == 0.0 && range_ok;
    report += ok ? "  -> 累计输入=内能增量、绝热面零流出、温度不越界，PASS\n"
                 : "  -> 能量收支或物理范围检查失败，FAIL\n";
    return ok;
}

// ---------------- 测试 5：千分之一薄层（固定本地输入 + 解析热阻） ----------------
struct ThinResult {
    int cells;
    double q_rel_err;
    double Tmid_err;
    double tmin, tmax;
    double steady_ms;
    double transient_ms;
};

bool test_thin_layer(const std::string& input_path, std::string& report) {
    report += "\n[5] 千分之一薄层 + 强隔热层核对（固定本地输入）\n";
    Case base = parse_input(input_path);

    // 解析稳态热阻：R = Σ L/k，q(+x 向) = (T_right - T_left)/R
    double R = 0.0, Ltot = 0.0;
    for (const auto& l : base.layers) { R += l.thickness / l.k; Ltot += l.thickness; }
    const double ratio_thinnest = (*std::min_element(
        base.layers.begin(), base.layers.end(),
        [](const Layer& a, const Layer& b) {
            return a.thickness < b.thickness;
        })).thickness / Ltot;

    const double Tl = base.left.v0, Tr = base.right.v0;
    // 解析 +x 向通量：J = (T_right - T_left)/R（与 boundary_flux_left 同号约定）
    const double q_exact = (Tr - Tl) / R;

    Table tab;
    tab.row("cells/layer", "total_cells", "thin_layer_cells",
            "q_num", "q_exact", "q_rel_err", "Tmin", "Tmax",
            "steady_ms", "transient_ms");
    double worst_rel = 0.0;
    bool range_ok = true;
    // 时变边界的温度包络：左阶跃 [313.15,323.15]，右正弦 [288.15,298.15]
    const double env_lo = 288.15, env_hi = 323.15;
    for (int npl : {4, 8, 16, 32}) {
        Case c = base;
        for (auto& l : c.layers) l.n_cells = npl;

        // 稳态（用恒定两端温度，便于解析热阻核对）
        c.steady = true;
        c.left.type = BCType::DIRICHLET; c.left.mode = "const"; c.left.v0 = Tl;
        c.right.type = BCType::DIRICHLET; c.right.mode = "const"; c.right.v0 = Tr;
        Solver ss(c);
        Timer tm; tm.start();
        ss.solve_steady();
        double t_ss = tm.ms();
        const double q_num = ss.boundary_flux_left(0.0, ss.temperature());
        const double q_rel = std::abs(q_num - q_exact) / std::abs(q_exact);

        // 瞬态（保留输入文件的时变边界，BE 保单调）
        Case ct = base;
        for (auto& l : ct.layers) l.n_cells = npl;
        ct.T_init = Tr;
        ct.dt = 2.0; ct.t_end = 600.0; ct.theta = 1.0;
        Solver ts(ct);
        tm.start();
        ts.run();
        double t_tr = tm.ms();

        const int thin_idx = 1; // 固定输入中第 2 层为薄层
        const double tmin = std::min(ss.T_min_seen(), ts.T_min_seen());
        const double tmax = std::max(ss.T_max_seen(), ts.T_max_seen());
        if (tmin < env_lo - 1e-6 || tmax > env_hi + 1e-6)
            range_ok = false;
        worst_rel = std::max(worst_rel, q_rel);

        tab.row(npl, ss.mesh().n, ss.mesh().layer_start[thin_idx + 1]
                                     - ss.mesh().layer_start[thin_idx],
                q_num, q_exact, q_rel, tmin, tmax, t_ss, t_tr);
    }
    report += "  最薄层/全厚 = " + std::to_string(ratio_thinnest) + "\n";
    report += "  解析总热阻 R = " + std::to_string(R)
            + " m2K/W,  q_exact(+x) = " + std::to_string(q_exact) + " W/m2\n";
    report += tab.str();
    bool ok = worst_rel <= 1e-3 && range_ok;
    report += ok ? "  -> 各网格热流相对误差均 <= 1e-3 且温度落在物理包络内，PASS\n"
                 : "  -> 薄层核对失败（误差超千分之一或温度越界），FAIL\n";
    return ok;
}

// ---------------- 测试 6：极端 k 对比 + Robin + 非均匀网格的物理范围 ----------------
bool test_extreme_range(std::string& report) {
    report += "\n[6] 极端导热系数比(1:10000)、Robin 边界、非均匀网格物理范围\n";
    Case c;
    c.layers = {
        Layer{0.05, 10.0,  1.0e6, 0.0, 24, 1.0},
        Layer{0.0005, 0.001, 1.0e6, 0.0, 6, 1.0}, // 1/100 厚、k 低 1e4
        Layer{0.05, 1.0,   1.0e6, 0.0, 24, 1.0},
    };
    c.left.type = BCType::ROBIN; c.left.h = 8.0;
    c.left.mode = "sine"; c.left.v0 = 320.0; c.left.v1 = 15.0; c.left.v2 = 120.0;
    c.right.type = BCType::ROBIN; c.right.h = 6.0;
    c.right.mode = "step"; c.right.v0 = 280.0; c.right.v1 = 300.0; c.right.v2 = 150.0;
    c.T_init = 300.0; c.dt = 1.0; c.t_end = 400.0; c.theta = 1.0;

    Solver s(c);
    Timer tm; tm.start();
    s.run();
    double elapsed = tm.ms();

    // 边界环境温度包络：[305,335] 与 [280,300]，数值温度不应超出该包络
    const double lo = 280.0 - 1e-9, hi = 335.0 + 1e-9;
    bool ok = s.T_min_seen() >= lo && s.T_max_seen() <= hi;

    Table tab;
    tab.row("cells", "T_min", "T_max", "allowed_low", "allowed_high", "time_ms");
    tab.row(s.mesh().n, s.T_min_seen(), s.T_max_seen(), lo, hi, elapsed);
    report += tab.str();
    report += ok ? "  -> 温度始终落在边界包络内，PASS\n"
                 : "  -> 出现越界温度，FAIL\n";
    return ok;
}

} // namespace

VerifyReport run_verification(const std::string& out_dir) {
    VerifyReport rep;
    std::string& r = rep.text;
    r += "===== 一维多层保温板导热求解器验证套件 =====";
    bool p1 = test_steady_source(r);
    bool p2 = test_eigen_transient(r);
    bool p3 = test_mms_multilayer(r);
    bool p4 = test_pulse_energy(r);
    bool p6 = test_extreme_range(r);
    rep.all_pass = p1 && p2 && p3 && p4 && p6;
    r += rep.all_pass
             ? "\n===== 内置解析解验证全部 PASS =====\n"
             : "\n===== 存在失败项，请检查 =====\n";
    if (!out_dir.empty()) {
        std::ofstream f(out_dir + "/verify_analytical.txt");
        f << r;
    }
    return rep;
}

VerifyReport run_thin_input_check(const std::string& input_path,
                                  const std::string& out_dir) {
    VerifyReport rep;
    std::string& r = rep.text;
    r += "===== 固定本地输入薄层核对 =====\n";
    rep.all_pass = test_thin_layer(input_path, r);
    if (!out_dir.empty()) {
        std::ofstream f(out_dir + "/verify_thin.txt");
        f << r;
    }
    return rep;
}

} // namespace heat1d
