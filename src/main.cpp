// main.cpp —— 二维平流数值样例入口
//
// 用法：
//   adv2d <config.cfg> [key=value ...]
// 命令行 key=value 可覆盖配置文件中的任意项，便于脚本化网格细化与复核。
//
// 输出（均在 out_dir 下，确定性、可重放）：
//   grid.csv     网格面/中心坐标
//   field_*.csv  各快照时刻的浓度场（含 t=0）
//   metrics.csv  每个时间步的质量、极值、入流带质量等逐时刻指标
//   summary.txt  最终误差范数、质量对账、负值检查（键值格式，便于脚本解析）
#include <iostream>
#include <fstream>
#include <iomanip>
#include <cmath>
#include <memory>
#include <sys/stat.h>

#include "advection2d/Config.hpp"
#include "advection2d/Grid.hpp"
#include "advection2d/Problem.hpp"
#include "advection2d/Solver.hpp"

using namespace adv2d;

static double gauss_cdf(double z) {  // 标准正态 CDF
    return 0.5 * (1.0 + std::erf(z / std::sqrt(2.0)));
}

// 递归创建输出目录（等价 mkdir -p），已存在则视为成功
static void mkdir_p(const std::string &path) {
    if (path.empty()) return;
    for (size_t i = 1; i <= path.size(); ++i) {
        if (i == path.size() || path[i] == '/') {
            std::string sub = path.substr(0, i);
            if (sub.empty() || sub == ".") continue;
            ::mkdir(sub.c_str(), 0755);  // 已存在时返回 EEXIST，忽略即可
        }
    }
}

int main(int argc, char **argv) {
    if (argc < 2) {
        std::cerr << "用法: " << argv[0] << " <config.cfg> [key=value ...]\n";
        return 1;
    }
    Config cfg;
    cfg.load_file(argv[1]);
    cfg.apply_args(argc, argv, 2);

    // ---------- 物理与离散参数 ----------
    std::string case_name = cfg.get("case");
    double Lx = cfg.get_double("Lx");
    double Ly = cfg.get_double("Ly");
    int    nx = cfg.get_int("nx");
    int    ny = cfg.get_int("ny");
    double u  = cfg.get_double("u");
    double v  = cfg.get_double("v", 0.0);
    double t_end   = cfg.get_double("t_end");
    double cfl     = cfg.get_double("cfl", 0.5);
    double fixed_dt = cfg.get_double("fixed_dt", 0.0);  // 0 => CFL 自适应
    int    n_snap  = cfg.get_int("n_snapshots", 6);
    std::string mx = cfg.get("mesh_x", "uniform");
    std::string my = cfg.get("mesh_y", "uniform");
    double kx = cfg.get_double("Kx", 0.0);
    double ky = cfg.get_double("Ky", 0.0);
    std::string out_dir = cfg.get("out_dir", "run");
    double strip_lo = cfg.get_double("strip_lo", -1.0);
    double strip_hi = cfg.get_double("strip_hi", -1.0);

    auto prob = make_problem(case_name, cfg);

    Grid grid;
    grid.build(nx, Lx, mx, kx, ny, Ly, my, ky,
               prob->periodic_x(), prob->periodic_y());

    Solver solver(grid, *prob, u, v, cfl);
    solver.initialize();

    mkdir_p(out_dir);

    // ---------- 网格输出 ----------
    {
        std::ofstream f(out_dir + "/grid.csv");
        f << "# nx=" << nx << " ny=" << ny << " Lx=" << Lx << " Ly=" << Ly
          << " mesh_x=" << mx << " Kx=" << kx
          << " mesh_y=" << my << " Ky=" << ky << "\n";
        f << "x_face,";
        for (int i = 0; i <= nx; ++i) f << grid.ax.face[i] << (i < nx ? "," : "\n");
        f << "y_face,";
        for (int j = 0; j <= ny; ++j) f << grid.ay.face[j] << (j < ny ? "," : "\n");
        f << "x_center,";
        for (int i = 0; i < nx; ++i) f << grid.ax.center[i] << (i < nx - 1 ? "," : "\n");
        f << "y_center,";
        for (int j = 0; j < ny; ++j) f << grid.ay.center[j] << (j < ny - 1 ? "," : "\n");
        f << "dx,";
        for (int i = 0; i < nx; ++i) f << grid.ax.dx[i] << (i < nx - 1 ? "," : "\n");
        f << "dy,";
        for (int j = 0; j < ny; ++j) f << grid.ay.dx[j] << (j < ny - 1 ? "," : "\n");
    }

    auto write_field = [&](const std::string &path, double time,
                           const std::vector<double> &field) {
        std::ofstream f(path);
        f << std::setprecision(15);
        f << "# t=" << time << " nx=" << nx << " ny=" << ny << "\n";
        for (int j = 0; j < ny; ++j)
            for (int i = 0; i < nx; ++i)
                f << i << "," << j << "," << field[grid.idx(i, j)] << "\n";
    };

    // ---------- 逐时刻指标 ----------
    std::ofstream metrics(out_dir + "/metrics.csv");
    metrics << std::setprecision(15);
    if (strip_lo >= 0.0)
        metrics << "step,t,mass,min,max,strip_mass\n";
    else
        metrics << "step,t,mass,min,max\n";

    auto log_metrics = [&](int step) {
        metrics << step << "," << solver.t << "," << solver.total_mass()
                << "," << solver.min_value() << "," << solver.max_value();
        if (strip_lo >= 0.0)
            metrics << "," << solver.mass_in_xstrip(strip_lo, strip_hi);
        metrics << "\n";
    };

    write_field(out_dir + "/field_0000.csv", 0.0, solver.c);
    log_metrics(0);

    // ---------- 时间推进：SSP-RK2，截步对齐快照时刻 ----------
    double dt_cap = fixed_dt > 0.0 ? fixed_dt : solver.stable_dt();
    int snap = 0;
    int steps = 0;
    while (solver.t < t_end - 1e-12) {
        double t_next_snap = (snap + 1 < n_snap)
            ? t_end * (snap + 1) / n_snap : t_end;
        double dt = std::min(dt_cap, t_next_snap - solver.t);
        solver.advance(dt);
        ++steps;
        if (solver.t >= t_next_snap - 1e-12) {
            ++snap;
            char name[64];
            std::snprintf(name, sizeof(name), "/field_%04d.csv", snap);
            write_field(out_dir + name, solver.t, solver.c);
        }
        log_metrics(steps);
    }

    // ---------- 最终诊断 ----------
    double l1, l2, linf;
    solver.error_norms(l1, l2, linf);
    double mass = solver.total_mass();
    double mass_scale = std::fabs(solver.mass0) > 1e-300
                        ? std::fabs(solver.mass0) : 1.0;
    double flux_residual = (mass - solver.mass0) - solver.in_rate_acc;
    double rel_mass_change = (mass - solver.mass0) / mass_scale;
    double rel_flux_residual = flux_residual / mass_scale;
    double rel_min = solver.min_value() / mass_scale;

    std::ofstream sum(out_dir + "/summary.txt");
    sum << std::setprecision(15);
    auto kv = [&](const std::string &k, double val) {
        sum << k << " = " << val << "\n";
        std::cout << k << " = " << val << "\n";
    };
    kv("nx", nx); kv("ny", ny);
    kv("Lx", Lx); kv("Ly", Ly);
    kv("aspect", Lx / Ly);
    kv("min_dx", grid.ax.min_dx()); kv("max_dx", grid.ax.max_dx());
    kv("min_dy", grid.ay.min_dx()); kv("max_dy", grid.ay.max_dx());
    kv("t_end", solver.t);
    kv("steps", steps);
    kv("mass0", solver.mass0);
    kv("mass_final", mass);
    kv("gross_in", solver.gross_in);
    kv("gross_out", solver.gross_out);
    kv("net_in", solver.in_rate_acc);
    kv("flux_residual", flux_residual);
    kv("rel_mass_change", rel_mass_change);
    kv("rel_flux_residual", rel_flux_residual);
    kv("min_value", solver.min_value());
    kv("rel_min", rel_min);
    kv("L1_error", l1);
    kv("L2_error", l2);
    kv("Linf_error", linf);

    // 开放算例：离散毛入流 vs 解析入流积分（独立对账）
    if (case_name == "open_pulse" && strip_lo >= 0.0) {
        kv("strip_mass_final",
           solver.mass_in_xstrip(strip_lo, strip_hi));
        const auto &op = static_cast<const OpenPulse &>(*prob);
        if (t_end > op.t_inj) {
            // 入流面 x=0：c(0,y,t_inj+τ)=exp[-u²τ²/(2σ²)]·exp[-(y-y0)²/(2σ²)]
            //   y 向全高斯积分 Iy = √(2π)σ
            //   时间半区间积分 ∫_0^Δt exp[-u²τ²/2σ²]dτ，z=uΔt/σ：
            //     = (σ/u)·√(π/2)·Φ(z)   （注意半区间是 √(π/2) 而非 √(2π)）
            // 毛入流 = u·Iy·It = π σ² Φ(z)
            double zmax = op.u * (t_end - op.t_inj) / op.sigma;
            double analytic_in = ADV2D_PI * op.sigma * op.sigma
                               * gauss_cdf(zmax);
            kv("analytic_in_mass", analytic_in);
            kv("inflow_bookkeep_rel_error",
               (solver.gross_in - analytic_in) / analytic_in);
        }
    }
    std::cout << "输出目录: " << out_dir << "\n";
    return 0;
}
