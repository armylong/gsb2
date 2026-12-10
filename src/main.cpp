// main.cpp — 命令行驱动：解析解验证 / 方腔流 / 泊松解算器验证 / 扩展性基准 / 自测
#include "ns2d/cases.hpp"
#include "ns2d/ghia.hpp"
#include <iostream>
#include <iomanip>
#include <fstream>
#include <filesystem>
#include <string>
#include <cmath>
#include <chrono>
#include <cstdio>

using namespace ns2d;
namespace fs = std::filesystem;

namespace {

constexpr double PI_C = 3.14159265358979323846;

// 散度工具（封装一次，便于输出）
std::pair<double, double> solver_divergence(const FluidSolver& s) {
    auto& mut = const_cast<FluidSolver&>(s);
    return mut.divergence();
}

// ------------------------------- 小工具 ------------------------------------
std::string argValue(int argc, char** argv, const std::string& key,
                     const std::string& def) {
    for (int i = 0; i + 1 < argc; ++i)
        if (key == argv[i]) return argv[i + 1];
    return def;
}
int argInt(int argc, char** argv, const std::string& key, int def) {
    return std::stoi(argValue(argc, argv, key, std::to_string(def)));
}
double argDouble(int argc, char** argv, const std::string& key, double def) {
    return std::stod(argValue(argc, argv, key, std::to_string(def)));
}
void ensureDir(const fs::path& p) {
    fs::create_directories(p);
}

// ----------------------- 泊松解算器离散精度验证 -----------------------------
// 周期解析解 φ = sin(x)sin(y)，域 [0,2π]²，Lφ 对应 -∇²φ = 2φ。
int poissonTest() {
    const double L = TaylorGreen::L;
    std::cout << "=== 泊松方程多重网格求解器验证（周期解析解 sin x sin y）===\n";
    std::cout << std::setw(6) << "N" << std::setw(14) << "L2误差"
              << std::setw(10) << "阶数" << std::setw(8) << "V循环"
              << std::setw(14) << "残差" << std::setw(12) << "耗时(ms)\n";
    double prev_err = 0.0;
    for (int n : {16, 32, 64, 128}) {
        double h = L / n;
        std::vector<double> rhs(n * n), x(n * n), exact(n * n);
        for (int j = 0; j < n; ++j) {
            double y = (j + 0.5) * h;
            for (int i = 0; i < n; ++i) {
                double xc = (i + 0.5) * h;
                size_t k = static_cast<size_t>(i) +
                           static_cast<size_t>(j) * n;
                exact[k] = std::sin(xc) * std::sin(y);
                rhs[k] = 2.0 * exact[k];  // -∇²(sin x sin y) = 2 sin x sin y
            }
        }
        PoissonMG mg(n, n, h, h, true);
        auto r = mg.solve(rhs, x, 1e-12, 100);
        double s = 0.0;
        for (size_t k = 0; k < x.size(); ++k) {
            double d = x[k] - exact[k];
            s += d * d;
        }
        double err = std::sqrt(s / x.size());
        double order = prev_err > 0 ? std::log(prev_err / err) / std::log(2.0)
                                    : 0.0;
        std::cout << std::setw(6) << n << std::setw(14) << std::scientific
                  << std::setprecision(3) << err << std::setw(10)
                  << std::fixed << std::setprecision(2) << order
                  << std::setw(8) << r.iterations << std::setw(14)
                  << std::scientific << std::setprecision(2) << r.residual
                  << std::setw(12) << std::fixed << std::setprecision(2)
                  << r.elapsed_ms << "\n";
        prev_err = err;
    }
    // 齐次 Neumann（固壁压力）路径：验证 V 循环数近网格无关且稳定收敛。
    std::cout << "\n--- 齐次 Neumann（固壁压力，零均值右端）---\n";
    for (int n : {32, 64, 128, 256}) {
        double h = 1.0 / n;
        std::vector<double> rhs(n * n), x;
        for (int j = 0; j < n; ++j)
            for (int i = 0; i < n; ++i) {
                double xc = (i + 0.5) * h, yc = (j + 0.5) * h;
                rhs[static_cast<size_t>(i) +
                    static_cast<size_t>(j) * n] =
                    std::sin(3.0 * PI_C * xc) * std::cos(2.0 * PI_C * yc);
            }
        PoissonMG mg(n, n, h, h, false);
        auto r = mg.solve(rhs, x, 1e-10, 200);
        std::cout << std::setw(6) << n << "   V循环=" << std::setw(4)
                  << r.iterations << "  残差=" << std::scientific
                  << std::setprecision(2) << r.residual
                  << (r.converged ? "  收敛" : "  未收敛") << "\n"
                  << std::fixed;
    }
    return 0;
}

// ----------------------- Taylor–Green 涡衰减收敛性 --------------------------
int tgvCommand(int argc, char** argv) {
    double T = argDouble(argc, argv, "--T", 0.2);
    double nu = argDouble(argc, argv, "--nu", 1.0);
    std::string outdir = argValue(argc, argv, "--out", "results/tgv");
    ensureDir(outdir);

    std::cout << "=== Taylor–Green 涡衰减收敛验证 (nu=" << nu << ", T=" << T
              << ") ===\n";
    std::cout << std::setw(6) << "N" << std::setw(8) << "步数"
              << std::setw(14) << "L2(u)" << std::setw(10) << "阶数"
              << std::setw(14) << "L2(v)" << std::setw(10) << "阶数"
              << std::setw(14) << "L2(p)" << std::setw(10) << "阶数"
              << std::setw(14) << "max|散度|\n";

    std::ofstream csv(fs::path(outdir) / "convergence.csv");
    csv << "N,steps,L2u,order_u,L2v,order_v,L2p,order_p,div_max,div_rms\n";

    TaylorGreen::Errors prev{};
    bool has_prev = false;
    // 时间步随网格按 h² 缩放：以 N=16 的稳定步长为基准，逐级除以 4，
    // 保证时间离散误差与空间误差同为二阶，且精确对齐终止时间 T。
    constexpr int N_REF = 16;
    auto ref_cfg = TaylorGreen::config(N_REF, nu, T);
    FluidSolver ref_solver(ref_cfg);
    TaylorGreen::setInitial(ref_solver);
    ref_solver.initialize();
    ref_solver.recomputeDt();
    double dt_ref = ref_solver.dt();

    for (int n : {16, 32, 64, 128, 256}) {
        auto cfg = TaylorGreen::config(n, nu, T);
        FluidSolver solver(cfg);
        TaylorGreen::setInitial(solver);
        solver.initialize();
        solver.recomputeDt();
        // h 每减半 dt 除以 4；同时不超过该网格自身的稳定上限。
        double scale = static_cast<double>(N_REF * N_REF) /
                       static_cast<double>(n * n);
        double dt_want = dt_ref * scale;
        double dt_use = std::min(dt_want, solver.dt());
        int steps = std::max(1, static_cast<int>(std::ceil(T / dt_use)));
        dt_use = T / steps;              // 整除对齐，末步正好到 T
        solver.setFixedDt(dt_use);

        double div_max = 0.0, div_rms = 0.0;
        for (int k = 0; k < steps; ++k) {
            auto st = solver.advance();
            div_max = st.div_max;
            div_rms = st.div_rms;
        }
        double tnow = solver.time();
        auto e = TaylorGreen::computeErrors(solver, tnow);
        double ou = 0, ov = 0, op = 0;
        if (has_prev) {
            ou = std::log(prev.l2_u / e.l2_u) / std::log(2.0);
            ov = std::log(prev.l2_v / e.l2_v) / std::log(2.0);
            op = std::log(prev.l2_p / e.l2_p) / std::log(2.0);
        }
        std::cout << std::setw(6) << n << std::setw(8) << steps
                  << std::setw(14) << std::scientific << std::setprecision(3)
                  << e.l2_u << std::setw(10) << std::fixed
                  << std::setprecision(2) << ou << std::setw(14)
                  << std::scientific << e.l2_v << std::setw(10)
                  << std::fixed << ov << std::setw(14) << std::scientific
                  << e.l2_p << std::setw(10) << std::fixed << op
                  << std::setw(14) << std::scientific << div_max << "\n";
        csv << n << "," << steps << "," << e.l2_u << "," << ou << ","
            << e.l2_v << "," << ov << "," << e.l2_p << "," << op << ","
            << div_max << "," << div_rms << "\n";
        prev = e;
        has_prev = true;
    }
    std::cout << "结果已写入 " << outdir << "/convergence.csv\n";
    return 0;
}

// ----------------------------- 顶盖驱动方腔 --------------------------------
int cavityCommand(int argc, char** argv) {
    int n = argInt(argc, argv, "--N", 128);
    double re = argDouble(argc, argv, "--Re", 1000.0);
    double tol = argDouble(argc, argv, "--steady-tol", 1e-6);
    int max_steps = argInt(argc, argv, "--max-steps", 200000);
    std::string outdir = argValue(argc, argv, "--out",
                                  "results/cavity");
    ensureDir(outdir);

    std::cout << "=== 顶盖驱动方腔流 Re=" << re << "  N=" << n << " ===\n";
    auto cfg = LidCavity::config(n, re);
    FluidSolver solver(cfg);
    LidCavity::setInitial(solver);
    solver.initialize();
    solver.recomputeDt();
    std::cout << "dt=" << std::scientific << std::setprecision(3)
              << solver.dt() << " (nu=" << cfg.nu << ")\n";

    double t0 = 0.0, t1 = 0.0;
    {
        auto clock0 = std::chrono::high_resolution_clock::now();
        int step = 0;
        for (; step < max_steps; ++step) {
            auto st = solver.advance();
            if ((step + 1) % 500 == 0) {
                std::cout << "  step=" << std::setw(7) << step + 1
                          << "  t=" << std::fixed << std::setprecision(3)
                          << st.time << "  du_max=" << std::scientific
                          << std::setprecision(2) << st.du_max
                          << "  div_max=" << st.div_max
                          << "  MG=" << st.mg_iters << "次\n";
            }
            if (st.du_max < tol && step > 100) {
                std::cout << "达到稳态：du_max=" << std::scientific
                          << std::setprecision(2) << st.du_max
                          << "，t=" << std::fixed << std::setprecision(3)
                          << st.time << "，共 " << step + 1 << " 步\n";
                break;
            }
            t1 = st.time;
        }
        auto clock1 = std::chrono::high_resolution_clock::now();
        t0 = std::chrono::duration<double>(clock1 - clock0).count();
        if (step >= max_steps)
            std::cout << "达到最大步数限制（尚未完全稳态）\n";
        (void)t1;
    }
    std::cout << "总墙钟时间: " << std::fixed << std::setprecision(2)
              << t0 << " s\n";

    auto dv = solver_divergence(solver);
    std::cout << "全场散度: max=" << std::scientific << std::setprecision(3)
              << dv.first << "  rms=" << dv.second << "\n";

    auto ex = LidCavity::findExtrema(solver);
    std::cout << "主涡（流函数极大值）: 位置=(" << std::fixed
              << std::setprecision(4) << ex.x_max << ", " << ex.y_max
              << ")  psi=" << ex.psi_max << "\n";

    // 角涡（流函数局部极小）
    auto bl = LidCavity::findLocalExtremum(solver, 0.0, 0.25, 0.0, 0.25, true);
    auto br = LidCavity::findLocalExtremum(solver, 0.75, 1.0, 0.0, 0.25, true);
    auto tl = LidCavity::findLocalExtremum(solver, 0.0, 0.25, 0.75, 1.0, true);
    std::cout << "左下角涡: (" << bl.x << ", " << bl.y << ") psi="
              << bl.psi << (bl.psi < -1e-4 ? "  [确认存在]" : "  [不显著]")
              << "\n";
    std::cout << "右下角涡: (" << br.x << ", " << br.y << ") psi="
              << br.psi << (br.psi < -1e-4 ? "  [确认存在]" : "  [不显著]")
              << "\n";
    std::cout << "左上角涡: (" << tl.x << ", " << tl.y << ") psi="
              << tl.psi << (tl.psi < -1e-4 ? "  [确认存在]" : "  [不显著]")
              << "\n";

    // Ghia 对照（Re=1000）
    if (std::fabs(re - 1000.0) < 1.0) {
        double rms_u = 0, rms_v = 0, max_u = 0, max_v = 0;
        int cnt = 0;
        for (const auto& p : ghia::uProfileRe1000()) {
            if (p.coord == 0.0 || p.coord == 1.0) continue;
            double d = LidCavity::sampleUatXmid(solver, p.coord) - p.value;
            rms_u += d * d;
            max_u = std::max(max_u, std::fabs(d));
            ++cnt;
        }
        rms_u = std::sqrt(rms_u / cnt);
        cnt = 0;
        for (const auto& p : ghia::vProfileRe1000()) {
            if (p.coord == 0.0 || p.coord == 1.0) continue;
            double d = LidCavity::sampleVatYmid(solver, p.coord) - p.value;
            rms_v += d * d;
            max_v = std::max(max_v, std::fabs(d));
            ++cnt;
        }
        rms_v = std::sqrt(rms_v / cnt);
        std::cout << "Ghia(1982) Re=1000 对照:  u剖面 RMS=" << std::scientific
                  << std::setprecision(3) << rms_u << " max=" << max_u
                  << "  v剖面 RMS=" << rms_v << " max=" << max_v << "\n";
        std::cout << "Ghia 主涡参考位置 (0.5313, 0.5625)\n";
    }

    // 导出剖面与全场
    std::ofstream fu(fs::path(outdir) / "u_centerline.csv");
    fu << "y,u_num,u_ghia\n";
    for (const auto& p : ghia::uProfileRe1000()) {
        fu << p.coord << "," << LidCavity::sampleUatXmid(solver, p.coord)
           << "," << p.value << "\n";
    }
    std::ofstream fv(fs::path(outdir) / "v_centerline.csv");
    fv << "x,v_num,v_ghia\n";
    for (const auto& p : ghia::vProfileRe1000()) {
        fv << p.coord << "," << LidCavity::sampleVatYmid(solver, p.coord)
           << "," << p.value << "\n";
    }
    std::ofstream ff(fs::path(outdir) / "field.csv");
    ff << "x,y,xc,yc,u_face,v_face,p\n";
    const auto& g = solver.grid();
    for (int j = 0; j < g.ny; ++j) {
        for (int i = 0; i < g.nx; ++i) {
            ff << i * g.dx() << "," << (j + 0.5) * g.dy() << ","
               << (i + 0.5) * g.dx() << "," << (j + 0.5) * g.dy() << ","
               << solver.u()(i, j) << "," << solver.v()(i, j) << ","
               << solver.p()(i, j) << "\n";
        }
    }
    auto sf = LidCavity::streamFunction(solver);
    std::ofstream fs(fs::path(outdir) / "streamfunction.csv");
    fs << "i,j,x,y,psi\n";
    for (int j = 0; j <= g.ny; ++j)
        for (int i = 0; i <= g.nx; ++i)
            fs << i << "," << j << "," << i * g.dx() << "," << j * g.dy()
               << "," << sf.at(i, j) << "\n";
    std::cout << "结果已写入 " << outdir << "/\n";
    return 0;
}

// ---------------------- 多重网格 vs Jacobi 扩展性基准 -----------------------
int scaleCommand(int argc, char** argv) {
    int steps = argInt(argc, argv, "--steps", 3);
    int jacobi_cap = argInt(argc, argv, "--jacobi-cap", 20000);
    std::cout << "=== 压力求解扩展性基准（各网格固定 " << steps
              << " 次求解，同一光滑右端）===\n";
    std::cout << std::setw(8) << "N" << std::setw(10) << "自由度"
              << std::setw(18) << "MG V循环数"
              << std::setw(16) << "MG总耗时(ms)"
              << std::setw(20) << "Jacobi迭代数"
              << std::setw(18) << "Jacobi(ms)"
              << std::setw(12) << "加速比\n";
    for (int n : {32, 64, 128, 256}) {
        double h = 1.0 / n;
        std::vector<double> rhs(n * n), xmg, xj;
        // 光滑且零均值的右端（模拟散度场结构）
        for (int j = 0; j < n; ++j)
            for (int i = 0; i < n; ++i) {
                double x = (i + 0.5) * h, y = (j + 0.5) * h;
                rhs[static_cast<size_t>(i) +
                    static_cast<size_t>(j) * n] =
                    std::sin(3.0 * PI_C * x) * std::cos(2.0 * PI_C * y);
            }
        PoissonMG mg(n, n, h, h, false);
        JacobiPoissonSolver jac(n, n, h, h, false);

        PoissonResult rm{}, rj{};
        for (int k = 0; k < steps; ++k) {
            rm = mg.solve(rhs, xmg, 1e-8, 100);
            rj = jac.solve(rhs, xj, 1e-8, jacobi_cap);
        }
        double speedup = rj.elapsed_ms / rm.elapsed_ms;
        std::cout << std::setw(8) << n << std::setw(10) << n * n
                  << std::setw(18) << rm.iterations
                  << std::setw(16) << std::fixed << std::setprecision(2)
                  << rm.elapsed_ms << std::setw(20)
                  << (rj.converged ? std::to_string(rj.iterations)
                                   : std::to_string(rj.iterations) + "(未收敛)")
                  << std::setw(18) << std::fixed << std::setprecision(2)
                  << rj.elapsed_ms << std::setw(12) << std::setprecision(1)
                  << speedup << "\n";
    }
    return 0;
}

// --------------------------------- 自测 -------------------------------------
int selftestCommand() {
    int failures = 0;
    auto check = [&](bool ok, const std::string& name,
                     const std::string& detail = "") {
        std::cout << "[" << (ok ? " 通过 " : " 失败 ") << "] " << name;
        if (!detail.empty()) std::cout << "  (" << detail << ")";
        std::cout << "\n";
        if (!ok) ++failures;
    };

    // 1. 泊松 MG 离散二阶精度 + 网格无关迭代次数
    {
        const double L = TaylorGreen::L;
        double prev = 0;
        double order = 0;
        int iters_prev = -1, iters_last = 0;
        for (int n : {32, 64, 128}) {
            double h = L / n;
            std::vector<double> rhs(n * n), x(n * n), ex(n * n);
            for (int j = 0; j < n; ++j)
                for (int i = 0; i < n; ++i) {
                    double xc = (i + 0.5) * h, y = (j + 0.5) * h;
                    size_t k = static_cast<size_t>(i) +
                               static_cast<size_t>(j) * n;
                    ex[k] = std::sin(xc) * std::sin(y);
                    rhs[k] = 2.0 * ex[k];
                }
            PoissonMG mg(n, n, h, h, true);
            auto r = mg.solve(rhs, x, 1e-12, 100);
            double s = 0;
            for (size_t k = 0; k < x.size(); ++k) {
                double d = x[k] - ex[k];
                s += d * d;
            }
            double err = std::sqrt(s / x.size());
            if (prev > 0) order = std::log(prev / err) / std::log(2.0);
            prev = err;
            iters_prev = iters_last;
            iters_last = r.iterations;
            check(r.converged, "MG 收敛 N=" + std::to_string(n),
                  "残差=" + std::to_string(r.residual));
        }
        check(order > 1.8, "泊松解二阶空间精度", "阶数=" +
              std::to_string(order));
        check(std::abs(iters_last - iters_prev) <= 2,
              "MG 迭代次数网格无关",
              std::to_string(iters_prev) + " vs " +
              std::to_string(iters_last));
    }

    // 2. TGV 速度/压力二阶收敛 + 极低散度（时间步随 h² 缩放，对齐终止时间）
    {
        TaylorGreen::Errors prev{};
        double ou = 0, op = 0;
        double div_max = 0;
        const double T = 0.2, nu = 1.0;
        // 以 N=16 的稳定步长为基准，逐级除以 4。
        auto ref_cfg = TaylorGreen::config(16, nu, T);
        FluidSolver ref_s(ref_cfg);
        TaylorGreen::setInitial(ref_s);
        ref_s.initialize();
        ref_s.recomputeDt();
        double dt_ref = ref_s.dt();
        for (int n : {32, 64, 128}) {
            auto cfg = TaylorGreen::config(n, nu, T);
            FluidSolver solver(cfg);
            TaylorGreen::setInitial(solver);
            solver.initialize();
            solver.recomputeDt();
            double dt_use = std::min(dt_ref * 256.0 / (n * n), solver.dt());
            int steps = std::max(1, static_cast<int>(std::ceil(T / dt_use)));
            dt_use = T / steps;
            solver.setFixedDt(dt_use);
            for (int k = 0; k < steps; ++k) {
                auto st = solver.advance();
                div_max = st.div_max;
            }
            auto e = TaylorGreen::computeErrors(solver, T);
            if (n > 32) {
                ou = std::log(prev.l2_u / e.l2_u) / std::log(2.0);
                op = std::log(prev.l2_p / e.l2_p) / std::log(2.0);
            }
            prev = e;
        }
        check(ou > 1.7, "TGV 速度二阶收敛", "阶数=" +
              std::to_string(ou));
        check(op > 1.5, "TGV 压力二阶（或更高）收敛", "阶数=" +
              std::to_string(op));
        check(div_max < 1e-10, "TGV 散度机器精度量级", "max|div|=" +
              std::to_string(div_max));
    }

    // 3. 方腔 Re=100 / Re=1000 主涡与散度
    {
        for (double re : {100.0, 1000.0}) {
            int n = 64;
            auto cfg = LidCavity::config(n, re);
            FluidSolver solver(cfg);
            solver.initialize();
            solver.recomputeDt();
            for (int k = 0; k < 120000; ++k) {
                auto st = solver.advance();
                if (st.du_max < 1e-6 && k > 200) break;
            }
            auto ex = LidCavity::findExtrema(solver);
            const auto& ref = (re < 500) ? ghia::vorticesRe100()
                                         : ghia::vorticesRe1000();
            double dref = std::hypot(ex.x_max - ref.front().x,
                                     ex.y_max - ref.front().y);
            check(dref < 0.05,
                  "方腔 Re=" + std::to_string(static_cast<int>(re)) +
                  " 主涡位置",
                  "数值=(" + std::to_string(ex.x_max) + "," +
                  std::to_string(ex.y_max) + ") 参考=(" +
                  std::to_string(ref.front().x) + "," +
                  std::to_string(ref.front().y) + ")");
            auto dv = solver.divergence();
            char buf[32];
            std::snprintf(buf, sizeof(buf), "%.2e", dv.first);
            check(dv.first < 1e-6, "方腔散度极小 Re=" +
                  std::to_string(static_cast<int>(re)),
                  "max|div|=" + std::string(buf));
        }
        // Re=1000 三个角涡（Re=100 时角涡过弱，不强制）
        auto cfg = LidCavity::config(64, 1000.0);
        FluidSolver solver(cfg);
        solver.initialize();
        solver.recomputeDt();
        for (int k = 0; k < 120000; ++k) {
            auto st = solver.advance();
            if (st.du_max < 1e-6 && k > 200) break;
        }
        auto br = LidCavity::findLocalExtremum(solver, 0.7, 1.0,
                                               0.0, 0.3, true);
        check(br.psi < -1e-4, "Re=1000 右下角涡", "psi=" +
              std::to_string(br.psi));
        auto bl = LidCavity::findLocalExtremum(solver, 0.0, 0.3, 0.0, 0.3,
                                               true);
        auto tl = LidCavity::findLocalExtremum(solver, 0.0, 0.3, 0.7, 1.0,
                                               true);
        check(bl.psi < -1e-4, "Re=1000 左下角涡", "psi=" +
              std::to_string(bl.psi));
        check(tl.psi < -1e-4, "Re=1000 左上角涡", "psi=" +
              std::to_string(tl.psi));
    }

    // 4. MG 显著优于 Jacobi（N=128，同容差；Jacobi 允许不收敛）
    {
        int n = 128;
        double h = 1.0 / n;
        std::vector<double> rhs(n * n), x;
        for (int j = 0; j < n; ++j)
            for (int i = 0; i < n; ++i) {
                double xc = (i + 0.5) * h, y = (j + 0.5) * h;
                rhs[static_cast<size_t>(i) +
                    static_cast<size_t>(j) * n] =
                    std::sin(3.0 * PI_C * xc) * std::cos(2.0 * PI_C * y);
            }
        PoissonMG mg(n, n, h, h, false, /*mac=*/true);
        JacobiPoissonSolver jac(n, n, h, h, false, /*mac=*/true);
        auto rm = mg.solve(rhs, x, 1e-8, 100);
        auto rj = jac.solve(rhs, x, 1e-8, 30000);
        check(rm.converged, "MG 在网格无关迭代数内收敛",
              "MG " + std::to_string(rm.iterations) + " 次 V 循环, 残差=" +
              std::to_string(rm.residual));
        // Jacobi 要么不收敛（达到迭代上限），要么迭代数远超 MG，均证明 MG 优势。
        check(!rj.converged || rj.iterations > rm.iterations * 10,
              "Jacobi 收敛远慢于 MG（或不收敛）",
              "Jacobi " + std::to_string(rj.iterations) +
              (rj.converged ? " 次" : " 次(未收敛)") + " vs MG " +
              std::to_string(rm.iterations) + " 次");
        check(rj.elapsed_ms > rm.elapsed_ms * 5,
              "MG 墙钟时间显著更快",
              std::to_string(rj.elapsed_ms) + "ms vs " +
              std::to_string(rm.elapsed_ms) + "ms");
    }

    std::cout << "\n自测结果：" << (failures == 0 ? "全部通过"
              : std::to_string(failures) + " 项失败") << "\n";
    return failures == 0 ? 0 : 1;
}

void usage() {
    std::cout <<
        "ns2d — 二维不可压缩 Navier–Stokes 求解器（MAC 网格 + 投影法 + 几何多重网格）\n"
        "用法:\n"
        "  ns2d tgv      [--N n] [--T t] [--nu v] [--out dir]  Taylor–Green 涡衰减收敛验证\n"
        "  ns2d cavity   [--N n] [--Re r] [--steady-tol t]     顶盖驱动方腔流\n"
        "  ns2d poisson                                         泊松 MG 精度/网格无关性验证\n"
        "  ns2d scale     [--steps k]                           MG vs Jacobi 扩展性基准\n"
        "  ns2d selftest                                        内置自动化测试\n";
}

}  // namespace

int main(int argc, char** argv) {
    if (argc < 2) {
        usage();
        return 0;
    }
    std::string cmd = argv[1];
    try {
        if (cmd == "tgv") return tgvCommand(argc, argv);
        if (cmd == "cavity") return cavityCommand(argc, argv);
        if (cmd == "poisson") return poissonTest();
        if (cmd == "scale") return scaleCommand(argc, argv);
        if (cmd == "selftest") return selftestCommand();
        usage();
        return 1;
    } catch (const std::exception& e) {
        std::cerr << "错误: " << e.what() << "\n";
        return 2;
    }
}
