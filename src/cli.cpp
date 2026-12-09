// =============================================================================
// cli.cpp — 命令行实验驱动实现
// =============================================================================
#include "cli.hpp"

#include "cases.hpp"
#include "config.hpp"
#include "output.hpp"
#include "solver.hpp"

#include <cmath>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <numeric>
#include <sstream>

namespace pde::cli {

namespace {

constexpr double kConvRateMinL2 = 1.8;
constexpr double kConvRateMinL1 = 1.8;
constexpr double kConvRateMinLinf = 1.6;
constexpr double kMassTolPeriodic = 1e-10;
constexpr double kNegTol = 1e-9;
constexpr double kOverTol = 1e-9;
constexpr double kBudgetTol = 1e-8;

std::string fmt(double v, int prec = 6) {
    std::ostringstream os;
    os << std::fixed << std::setprecision(prec) << v;
    return os.str();
}

double defaultMmsT(const std::string& name) {
    return name == "mms_diff" ? 0.25 : 0.5;
}

std::vector<int> defaultLevels(const std::string& name) {
    if (name == "mms_diff") return {16, 32, 64};
    return {16, 32, 64, 128};
}

/// 运行单个 MMS 工况到 T 并计算误差
struct MmsRun {
    ConvergenceRow row;
    RunReport report;
    ErrorNorms err;
};

MmsRun runMmsLevel(const std::string& name, int n, double T,
                  double cfl, ReconType recon) {
    auto prob = makeCase(name);
    Domain dom = prob->domain();
    Grid g(n, n, dom);
    SolverOptions opt;
    opt.T = T;
    opt.cfl = cfl;
    opt.recon = recon;
    opt.dt = -1.0;
    opt.maxRetries = 10;

    Solver solver(*prob, g, opt);
    RunReport rep = solver.run();
    if (!rep.finished)
        throw NumericalError("工况 " + name + " N=" + std::to_string(n) +
                             " 求解失败: " + rep.failureMessage);
    ErrorNorms e = computeErrors(g, solver.finalC(), *prob, rep.tFinal);

    ConvergenceRow row;
    row.caseName = name;
    row.nx = n;
    row.ny = n;
    row.dx = g.dx;
    row.dt = rep.dtInitial;
    row.T = rep.tFinal;
    row.l1 = e.l1;
    row.l2 = e.l2;
    row.linf = e.linfty;
    return {row, rep, e};
}

void printConvergenceTable(const std::string& name,
                           const std::vector<MmsRun>& runs) {
    std::cout << "\n================================================================\n";
    std::cout << " 收敛工况: " << name << "   (重构=linear 无限幅, SSP-RK3, dt 随 h 协同加密)\n";
    std::cout << "================================================================\n";
    std::cout << std::left << std::setw(6) << "N"
              << std::right << std::setw(10) << "dx"
              << std::setw(11) << "dt"
              << std::setw(13) << "L1 error"
              << std::setw(13) << "L2 error"
              << std::setw(13) << "Linf err"
              << std::setw(9) << "r(L1)"
              << std::setw(9) << "r(L2)"
              << std::setw(9) << "r(Linf)\n";
    std::cout << "----------------------------------------------------------------\n";
    for (std::size_t k = 0; k < runs.size(); ++k) {
        const auto& r = runs[k].row;
        std::cout << std::left << std::setw(6) << r.nx
                  << std::right << std::setw(10) << fmt(r.dx, 5)
                  << std::setw(11) << fmt(r.dt, 6)
                  << std::setw(13) << fmt(r.l1, 3)
                  << std::setw(13) << fmt(r.l2, 3)
                  << std::setw(13) << fmt(r.linf, 3);
        if (k == 0) {
            std::cout << std::setw(9) << "-" << std::setw(9) << "-"
                      << std::setw(9) << "-\n";
        } else {
            const auto& p = runs[k - 1].row;
            double r1 = convergenceRate(p.l1, r.l1, 2);
            double r2 = convergenceRate(p.l2, r.l2, 2);
            double ri = convergenceRate(p.linf, r.linf, 2);
            std::cout << std::setw(9) << fmt(r1, 2)
                      << std::setw(9) << fmt(r2, 2)
                      << std::setw(9) << fmt(ri, 2) << '\n';
        }
    }
}

/// 检查一组收敛行的阶数阈值, 返回失败条数
int checkRates(const std::string& name, const std::vector<MmsRun>& runs) {
    int failures = 0;
    for (std::size_t k = 1; k < runs.size(); ++k) {
        const auto& p = runs[k - 1].row;
        const auto& r = runs[k].row;
        double r1 = convergenceRate(p.l1, r.l1, 2);
        double r2 = convergenceRate(p.l2, r.l2, 2);
        double ri = convergenceRate(p.linf, r.linf, 2);
        bool ok = r1 >= kConvRateMinL1 && r2 >= kConvRateMinL2 &&
                  ri >= kConvRateMinLinf;
        std::cout << "  [阶数检查] " << name << " N=" << p.nx << "-> " << r.nx
                  << ": rL1=" << fmt(r1, 3) << " rL2=" << fmt(r2, 3)
                  << " rLinf=" << fmt(ri, 3) << "  "
                  << (ok ? "[PASS]" : "[FAIL]") << '\n';
        if (!ok) ++failures;
    }
    return failures;
}

void printReportSummary(const RunReport& rep) {
    std::cout << "  步数=" << rep.steps << " (重试失败 " << rep.rejected
              << ")  初始 dt=" << fmt(rep.dtInitial, 6)
              << "  终止 t=" << fmt(rep.tFinal, 4) << '\n';
    std::cout << "  质量 M0=" << fmt(rep.mass0, 12)
              << "  MEnd=" << fmt(rep.massEnd, 12)
              << "  质量相对变化=" << fmt(rep.massRelDrift, 3)
              << " (含边界通量/反应/源; 无源周期工况应≈0)\n";
    std::cout << "  质量收支闭合残差=" << fmt(rep.budgetResidual, 3)
              << " (RK 加权积分右端 vs 实际质量变化)\n";
    std::cout << "  Cmin=" << fmt(rep.cMin, 6) << "  Cmax=" << fmt(rep.cMax, 6)
              << "  (初值范围 [" << fmt(rep.icMin, 2) << ","
              << fmt(rep.icMax, 2) << "])\n";
    std::cout << "  相对初值极值越界(纯输运保界判据): 过冲="
              << fmt(rep.overshoot, 3) << "  负浓度幅度="
              << fmt(rep.undershoot, 3) << '\n';
}

/// 期望某个可调用对象抛出 PdeError(或其子类)
int expectThrow(const std::string& label, const std::function<void()>& fn) {
    try {
        fn();
    } catch (const PdeError& e) {
        std::cout << "  [拒绝] " << label << " -> " << e.what() << '\n';
        return 0;
    } catch (const std::exception& e) {
        std::cout << "  [拒绝-非预期类型] " << label << " -> " << e.what() << '\n';
        return 1;
    }
    std::cout << "  [失败] " << label << " 应当被拒绝但运行成功\n";
    return 1;
}

} // namespace

// ---------------------------------------------------------------------------
// 空间收敛
// ---------------------------------------------------------------------------
int runConvergence(const std::string& caseName,
                   const std::vector<int>& levelsIn,
                   const std::string& csvPath,
                   bool checkThresholds) {
    std::vector<std::string> names;
    if (caseName == "all" || caseName.empty()) {
        names = {"mms_periodic", "mms_mixed", "mms_diff"};
    } else {
        if (!isMmsCase(caseName))
            throw ConfigError("convergence 子命令只接受 mms_* 工况, 收到: " + caseName);
        names = {caseName};
    }

    std::vector<ConvergenceRow> allRows;
    int failures = 0;

    for (const std::string& name : names) {
        std::vector<int> levels = levelsIn;
        if (levels.empty()) levels = defaultLevels(name);
        double T = defaultMmsT(name);

        std::vector<MmsRun> runs;
        for (int n : levels) {
            std::cout << "  运行 " << name << " N=" << n << " ..." << std::flush;
            MmsRun mr = runMmsLevel(name, n, T, 0.4, ReconType::Linear);
            runs.push_back(std::move(mr));
            std::cout << " done  L2=" << fmt(runs.back().row.l2, 4) << '\n';
        }
        printConvergenceTable(name, runs);
        // 将相邻加密级的收敛阶回填到行记录, 供 CSV 落盘
        for (std::size_t k = 1; k < runs.size(); ++k) {
            const auto& p = runs[k - 1].row;
            auto& r = runs[k].row;
            r.rateL1 = convergenceRate(p.l1, r.l1, 2);
            r.rateL2 = convergenceRate(p.l2, r.l2, 2);
            r.rateLinf = convergenceRate(p.linf, r.linf, 2);
        }
        for (auto& r : runs) allRows.push_back(r.row);
        if (checkThresholds) failures += checkRates(name, runs);
    }

    if (!csvPath.empty()) {
        if (ensureDirectory(csvPath.substr(0, csvPath.find_last_of('/'))))
            writeConvergenceCsv(csvPath, allRows);
        std::cout << "\n收敛表已写入: " << csvPath << '\n';
    }

    if (checkThresholds) {
        if (failures == 0)
            std::cout << "\n[结论] 所有 MMS 工况逐级加密均达到 >= "
                      << kConvRateMinL2 << " 阶 (二阶以上) 收敛。\n";
        else
            std::cout << "\n[结论] 有 " << failures << " 组阶数检查未达标。\n";
    }
    return failures > 0 ? 1 : 0;
}

// ---------------------------------------------------------------------------
// 时间收敛(固定网格, 与 dt/8 参考解比较)
// ---------------------------------------------------------------------------
int runTemporalConvergence(const std::string& csvPath) {
    const std::string name = "mms_periodic";
    const int N = 64;
    const double T = 0.5;
    const double cfl = 0.4;

    std::cout << "\n================================================================\n";
    std::cout << " 时间收敛研究: " << name << " N=" << N
              << " 固定空间网格, 参考解 dt_ref=dt_base/8\n";
    std::cout << "================================================================\n";

    auto prob = makeCase(name);
    Grid g(N, N, prob->domain());
    SolverOptions probeOpt;
    probeOpt.T = T;
    probeOpt.cfl = cfl;
    probeOpt.recon = ReconType::Linear;
    Solver probe(*prob, g, probeOpt);
    double dtBase = probe.stableDtCap();

    auto runDt = [&](double dt) {
        SolverOptions opt = probeOpt;
        opt.dt = dt;
        Solver s(*prob, g, opt);
        RunReport rep = s.run();
        if (!rep.finished)
            throw NumericalError("时间收敛运行失败: " + rep.failureMessage);
        return s.finalC();
    };

    std::vector<double> dts = {dtBase, dtBase / 2.0, dtBase / 4.0};
    std::vector<double> ref = runDt(dtBase / 8.0);

    struct TRow { double dt, diffL2, diffLinf, rateL2, rateLinf; long long steps; };
    std::vector<TRow> rows;
    for (double dt : dts) {
        std::vector<double> c = runDt(dt);
        double s2 = 0.0, linf = 0.0;
        for (int k = 0; k < g.size(); ++k) {
            double e = c[k] - ref[k];
            s2 += e * e * g.volume();
            linf = std::max(linf, std::abs(e));
        }
        rows.push_back({dt, std::sqrt(s2), linf, 0.0, 0.0, 0});
    }
    for (std::size_t k = 1; k < rows.size(); ++k) {
        rows[k].rateL2 = convergenceRate(rows[k - 1].diffL2, rows[k].diffL2, 2);
        rows[k].rateLinf = convergenceRate(rows[k - 1].diffLinf, rows[k].diffLinf, 2);
    }

    std::cout << std::left << std::setw(14) << "dt"
              << std::right << std::setw(16) << "||C_dt-C_ref||_L2"
              << std::setw(16) << "Linf diff"
              << std::setw(10) << "r(L2)"
              << std::setw(10) << "r(Linf)\n";
    std::cout << "----------------------------------------------------------------\n";
    for (std::size_t k = 0; k < rows.size(); ++k) {
        std::cout << std::left << std::setw(14) << fmt(rows[k].dt, 7)
                  << std::right << std::setw(16) << fmt(rows[k].diffL2, 6)
                  << std::setw(16) << fmt(rows[k].diffLinf, 6);
        if (k == 0) std::cout << std::setw(10) << "-" << std::setw(10) << "-\n";
        else std::cout << std::setw(10) << fmt(rows[k].rateL2, 2)
                       << std::setw(10) << fmt(rows[k].rateLinf, 2) << '\n';
    }

    if (!csvPath.empty()) {
        if (ensureDirectory(csvPath.substr(0, csvPath.find_last_of('/')))) {
            std::ofstream os(csvPath);
            os << "dt,diff_l2_vs_ref,diff_linf_vs_ref,rate_l2,rate_linf\n";
            os << std::setprecision(15);
            for (auto& r : rows)
                os << r.dt << ',' << r.diffL2 << ',' << r.diffLinf << ','
                   << r.rateL2 << ',' << r.rateLinf << '\n';
            std::cout << "时间收敛表已写入: " << csvPath << '\n';
        }
    }

    bool ok = rows.back().rateL2 >= 2.0;
    std::cout << "[结论] SSP-RK3 时间收敛阶 r(L2)=" << fmt(rows.back().rateL2, 2)
              << (ok ? " (>=2) [PASS]\n" : " [FAIL]\n");
    return ok ? 0 : 1;
}

// ---------------------------------------------------------------------------
// 强对流间断工况
// ---------------------------------------------------------------------------
int runSharp(const std::string& caseName, int nx, double T,
             const std::string& outDir) {
    std::cout << "\n================================================================\n";
    std::cout << " 强对流间断工况: " << caseName << " N=" << nx << " T=" << T
              << "  重构=mc 限幅  cfl=0.40\n";
    std::cout << "================================================================\n";

    auto prob = makeCase(caseName);
    Grid g(nx, nx, prob->domain());
    SolverOptions opt;
    opt.T = T;
    opt.cfl = 0.40;
    opt.recon = ReconType::MC;
    opt.snapshotDt = T / 4.0;
    opt.maxRetries = 10;

    Solver solver(*prob, g, opt);
    RunReport rep = solver.run();
    if (!rep.finished) {
        std::cout << "[FAIL] 求解未完成: " << rep.failureMessage << '\n';
        return 1;
    }
    printReportSummary(rep);

    bool massOk = rep.massRelDrift < kMassTolPeriodic;
    bool negOk = rep.undershoot <= kNegTol;
    bool overOk = rep.overshoot <= kOverTol;
    std::cout << "  [检查] 质量守恒(相对漂移<" << kMassTolPeriodic << "): "
              << (massOk ? "PASS" : "FAIL") << " (" << fmt(rep.massRelDrift, 3) << ")\n";
    std::cout << "  [检查] 无显著负浓度(幅度<" << kNegTol << "): "
              << (negOk ? "PASS" : "FAIL") << " (min=" << fmt(rep.cMin, 3) << ")\n";
    std::cout << "  [检查] 无显著过冲(幅度<" << kOverTol << "): "
              << (overOk ? "PASS" : "FAIL") << " (max=" << fmt(rep.cMax, 3) << ")\n";

    if (!outDir.empty()) {
        ensureDirectory(outDir);
        writeFieldCsv(outDir + "/final_field.csv", g, solver.finalC(), rep.tFinal);
        writeVtk(outDir + "/final.vtk", g, solver.finalC());
        writeMetricsCsv(outDir + "/metrics.csv", rep.frames, g);
        for (std::size_t k = 0; k < rep.frames.size(); ++k) {
            std::ostringstream vp;
            vp << outDir << "/frame_" << std::setw(2) << std::setfill('0') << k
               << ".vtk";
            writeVtk(vp.str(), g, rep.frames[k].c);
        }
        std::cout << "  输出已写入目录: " << outDir
                  << " (final_field.csv, final.vtk, metrics.csv, frames)\n";
    }

    return (massOk && negOk && overOk) ? 0 : 1;
}

// ---------------------------------------------------------------------------
// 混合边界工程工况
// ---------------------------------------------------------------------------
int runMixed(const std::string& outDir) {
    const std::string name = "mixed_inlet";
    const int N = 128;
    const double T = 1.2;
    std::cout << "\n================================================================\n";
    std::cout << " 混合边界工程工况: " << name << " N=" << N << " T=" << T << "\n";
    std::cout << " 左=Dirichlet 注入, 右=NeumannZero 出口, 上下=Periodic\n";
    std::cout << "================================================================\n";

    auto prob = makeCase(name);
    Grid g(N, N, prob->domain());
    SolverOptions opt;
    opt.T = T;
    opt.cfl = 0.40;
    opt.recon = ReconType::MC;
    opt.snapshotDt = 0.2;

    Solver solver(*prob, g, opt);
    RunReport rep = solver.run();
    if (!rep.finished) {
        std::cout << "[FAIL] 求解未完成: " << rep.failureMessage << '\n';
        return 1;
    }
    printReportSummary(rep);

    bool budgetOk = rep.budgetResidual < kBudgetTol;
    bool negOk = rep.undershoot <= kNegTol;
    bool finiteOk = allFinite(solver.finalC());
    std::cout << "  [检查] 质量收支闭合(残差<" << kBudgetTol << "): "
              << (budgetOk ? "PASS" : "FAIL") << " ("
              << fmt(rep.budgetResidual, 3) << ")\n";
    std::cout << "  [检查] 解有限且无显著负浓度: "
              << ((negOk && finiteOk) ? "PASS" : "FAIL") << "\n";

    if (!outDir.empty()) {
        ensureDirectory(outDir);
        writeFieldCsv(outDir + "/final_field.csv", g, solver.finalC(), rep.tFinal);
        writeVtk(outDir + "/final.vtk", g, solver.finalC());
        writeMetricsCsv(outDir + "/metrics.csv", rep.frames, g);
        for (std::size_t k = 0; k < rep.frames.size(); ++k) {
            std::ostringstream vp;
            vp << outDir << "/frame_" << std::setw(2) << std::setfill('0') << k
               << ".vtk";
            writeVtk(vp.str(), g, rep.frames[k].c);
        }
        std::cout << "  输出已写入目录: " << outDir << '\n';
    }
    return (budgetOk && negOk && finiteOk) ? 0 : 1;
}

// ---------------------------------------------------------------------------
// 参数保护 / 非法输入拒绝测试
// ---------------------------------------------------------------------------
int runValidation() {
    std::cout << "\n================================================================\n";
    std::cout << " 参数合法性与失稳保护测试\n";
    std::cout << "================================================================\n";
    int failures = 0;

    // 1. 网格尺寸非法
    failures += expectThrow("nx=2 (<4)", [] {
        Grid g(2, 2, Domain{});
        (void)g;
    });

    // 2. 域非法
    failures += expectThrow("x1<=x0", [] {
        Grid g(16, 16, Domain{1.0, 0.0, 0.0, 1.0});
        (void)g;
    });

    // 3. CFL 越界
    failures += expectThrow("cfl=1.5", [] {
        SolverOptions o;
        o.cfl = 1.5;
        o.validate();
    });
    failures += expectThrow("T=-1", [] {
        SolverOptions o;
        o.T = -1.0;
        o.validate();
    });

    // 4. 周期边界不成对
    failures += expectThrow("仅 Left=periodic", [] {
        BcSet b;
        b.b = {BcType::Periodic, BcType::Dirichlet,
               BcType::Dirichlet, BcType::Dirichlet};
        b.validate();
    });

    // 5. 扩散张量非正定
    {
        LambdaProblem bad("bad-det", Domain{}, BcSet{},
            [](double, double, double, double& u, double& v) { u = 0; v = 0; },
            [](double, double, double) { return Tensor2{1.0, 2.0, 1.0}; },
            [](double, double) { return 0.0; });
        Grid g(16, 16, Domain{});
        SolverOptions o;
        Solver s(bad, g, o);
        failures += expectThrow("D=[[1,2],[2,1]] 行列式=-3", [&] {
            s.validatePhysics();
        });
    }

    // 6. 负扩散系数
    {
        LambdaProblem bad("neg-D", Domain{}, BcSet{},
            [](double, double, double, double& u, double& v) { u = 0; v = 0; },
            [](double, double, double) { return Tensor2{-0.1, 0.0, 1.0}; },
            [](double, double) { return 0.0; });
        Grid g(16, 16, Domain{});
        Solver s(bad, g, SolverOptions{});
        failures += expectThrow("Dxx=-0.1", [&] { s.validatePhysics(); });
    }

    // 7. 配置文件不存在 / 语法错误
    failures += expectThrow("打开不存在的配置", [] {
        parseConfigFile("results/__no_such_config__.conf");
    });

    // 8. 显式超大 dt + dt_policy=error -> 拒绝
    failures += expectThrow("dt=100 且 dt_policy=error", [] {
        auto prob = makeCase("sharp_rotation");
        Grid g(64, 64, prob->domain());
        SolverOptions o;
        o.T = 0.2;
        o.dt = 100.0;
        o.dtPolicy = DtPolicy::Error;
        o.recon = ReconType::MC;
        Solver s(*prob, g, o);
        RunReport r = s.run();
        (void)r;
    });

    // 9. 显式超大 dt + clamp -> 自动保护, 正常完成且无 NaN
    {
        auto prob = makeCase("sharp_rotation");
        Grid g(64, 64, prob->domain());
        SolverOptions o;
        o.T = 0.2;
        o.dt = 100.0;
        o.dtPolicy = DtPolicy::Clamp;
        o.recon = ReconType::MC;
        Solver s(*prob, g, o);
        RunReport r = s.run();
        bool good = r.finished && allFinite(s.finalC()) &&
                    r.massRelDrift < kMassTolPeriodic &&
                    r.undershoot <= kNegTol;
        std::cout << "  [保护] dt=100 + clamp: 自动截断并完成, finished="
                  << r.finished << " steps=" << r.steps
                  << " 质量漂移=" << fmt(r.massRelDrift, 3)
                  << " min=" << fmt(r.cMin, 3)
                  << (good ? " [PASS]\n" : " [FAIL]\n");
        if (!good) ++failures;
    }

    std::cout << (failures == 0 ? "\n[结论] 全部参数保护/拒绝测试通过。\n"
                                 : "\n[结论] 有 " + std::to_string(failures) +
                                       " 项保护测试失败。\n");
    return failures;
}

// ---------------------------------------------------------------------------
// 配置文件运行
// ---------------------------------------------------------------------------
int runConfigFile(const std::string& path) {
    Config cfg = parseConfigFile(path);
    std::cout << "加载配置: " << path << "\n";
    std::cout << "  case=" << cfg.caseName << "  nx=" << cfg.nx
              << "  ny=" << cfg.nyEffective() << "  T=" << cfg.T
              << "  dt=" << (cfg.dt <= 0 ? std::string("auto")
                                        : std::to_string(cfg.dt))
              << "  cfl=" << cfg.cfl << "  recon=" << reconName(cfg.recon) << "\n";

    auto prob = makeCase(cfg.caseName);
    Grid g(cfg.nx, cfg.nyEffective(), prob->domain());
    SolverOptions opt = cfg.toOptions();
    Solver solver(*prob, g, opt);
    RunReport rep = solver.run();
    if (!rep.finished) {
        std::cerr << "求解失败: " << rep.failureMessage << "\n";
        return 2;
    }
    printReportSummary(rep);

    ensureDirectory(cfg.outputDir);
    if (cfg.writeFieldCsv)
        writeFieldCsv(cfg.outputDir + "/final_field.csv", g,
                      solver.finalC(), rep.tFinal);
    if (cfg.writeVtk)
        writeVtk(cfg.outputDir + "/final.vtk", g, solver.finalC());
    if (!rep.frames.empty())
        writeMetricsCsv(cfg.outputDir + "/metrics.csv", rep.frames, g);
    {
        std::ofstream os(cfg.outputDir + "/diagnostics.txt");
        os << "case=" << cfg.caseName << "\n"
           << "nx=" << g.nx << " ny=" << g.ny << "\n"
           << "dx=" << g.dx << " dy=" << g.dy << "\n"
           << "T=" << rep.tFinal << "\n"
           << "steps=" << rep.steps << "\n"
           << "rejected_attempts=" << rep.rejected << "\n"
           << "dt_initial=" << rep.dtInitial << "\n"
           << "mass0=" << rep.mass0 << "\n"
           << "mass_end=" << rep.massEnd << "\n"
           << "mass_relative_drift=" << rep.massRelDrift << "\n"
           << "c_min=" << rep.cMin << "\n"
           << "c_max=" << rep.cMax << "\n"
           << "overshoot=" << rep.overshoot << "\n"
           << "undershoot=" << rep.undershoot << "\n"
           << "budget_residual=" << rep.budgetResidual << "\n";
    }
    std::cout << "结果已写入: " << cfg.outputDir << "\n";

    // 通用配置运行: 以"求解完成 + 解有限 + 质量收支闭合"为成功判据;
    // 质量绝对变化对于含反应/源/开放边界的工况是物理的, 不能用作守恒判据。
    bool safe = rep.finished && allFinite(solver.finalC()) &&
                rep.budgetResidual < 1e-7;
    if (!safe)
        std::cerr << "警告: 运行未满足完成/有限/收支闭合判据 "
                     "(finished=" << rep.finished
                  << ", budgetResidual=" << rep.budgetResidual << ")\n";
    return safe ? 0 : 1;
}

// ---------------------------------------------------------------------------
// 全套演示
// ---------------------------------------------------------------------------
int runDemo(const std::string& outDir) {
    std::cout << "################################################################\n";
    std::cout << "#  二维非均匀各向异性对流-扩散-反应方程 高精度有限体积求解器      #\n";
    std::cout << "#  纯 C++17 标准库实现 | MUSCL 限幅 + SSP-RK3 + 守恒面通量      #\n";
    std::cout << "################################################################\n";

    ensureDirectory(outDir);
    int rc = 0;

    rc |= runConvergence("all", {}, outDir + "/convergence_spatial.csv", true);
    rc |= runTemporalConvergence(outDir + "/convergence_temporal.csv");
    rc |= runSharp("sharp_rotation", 128, 4.0, outDir + "/sharp_rotation");
    rc |= runSharp("sharp_translate", 128, 2.0, outDir + "/sharp_translate");
    rc |= runMixed(outDir + "/mixed_inlet");
    rc |= runValidation();

    std::cout << "\n################################################################\n";
    if (rc == 0)
        std::cout << "#  全套演示完成: 收敛阶/质量守恒/保界/参数保护 全部达标。       #\n";
    else
        std::cout << "#  全套演示完成, 存在未达标项 (退出码 " << rc << ")。           #\n";
    std::cout << "#  产物目录: " << outDir << "\n";
    std::cout << "################################################################\n";
    return rc == 0 ? 0 : 1;
}

void printHelp() {
    std::cout <<
        "pde_solver — 2D 非均匀各向异性对流扩散反应方程求解器 (纯 C++17)\n\n"
        "用法:\n"
        "  pde_solver                 运行全套验证演示(同 demo)\n"
        "  pde_solver demo [--out DIR]                 全套演示与指标检查\n"
        "  pde_solver convergence [--case NAME] [--levels 16,32,64,128]\n"
        "                         [--out FILE.csv] [--check]\n"
        "                             空间网格收敛研究 (mms_periodic/mms_mixed/mms_diff/all)\n"
        "  pde_solver temporal [--out FILE.csv]       时间步长收敛研究\n"
        "  pde_solver sharp [--case sharp_rotation] [--nx 128] [--T 4]\n"
        "                   [--out DIR]                强对流间断守恒/保界算例\n"
        "  pde_solver mixed [--out DIR]                混合边界工程算例\n"
        "  pde_solver validate                         非法参数/失稳步长保护测试\n"
        "  pde_solver run --config FILE.conf           按配置文件运行\n"
        "  pde_solver help                             显示本帮助\n\n"
        "内置工况: mms_periodic, mms_mixed, mms_diff,\n"
        "          sharp_rotation, sharp_translate, sharp_diagonal, mixed_inlet\n";
}

} // namespace pde::cli
