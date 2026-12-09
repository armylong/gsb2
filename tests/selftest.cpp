// =============================================================================
// selftest.cpp — 内置断言自测: 收敛阶 / 守恒 / 保界 / 参数保护 / 边界组合
//
// 构建: 由 Makefile/CMake 链接核心源码; 运行: ./pde_selftest (退出码 0=全过)
// =============================================================================
#include "cases.hpp"
#include "config.hpp"
#include "solver.hpp"

#include <cmath>
#include <functional>
#include <iostream>
#include <string>
#include <vector>

using namespace pde;

namespace {
int g_failures = 0;
int g_checks = 0;

void check(bool cond, const std::string& msg) {
    ++g_checks;
    if (cond) {
        std::cout << "  [PASS] " << msg << '\n';
    } else {
        ++g_failures;
        std::cout << "  [FAIL] " << msg << '\n';
    }
}

bool throwsPdeError(const std::function<void()>& fn) {
    try {
        fn();
    } catch (const PdeError&) {
        return true;
    } catch (...) {
        return false;
    }
    return false;
}

struct OneRun {
    RunReport rep;
    std::vector<double> c;
};

OneRun solveCase(const std::string& name, int n, double T,
                 ReconType recon, double cfl = 0.4, double dt = -1.0,
                 DtPolicy policy = DtPolicy::Clamp, double snap = 0.0) {
    auto prob = makeCase(name);
    Grid g(n, n, prob->domain());
    SolverOptions o;
    o.T = T;
    o.recon = recon;
    o.cfl = cfl;
    o.dt = dt;
    o.dtPolicy = policy;
    o.snapshotDt = snap;
    o.maxRetries = 10;
    Solver s(*prob, g, o);
    RunReport r = s.run();
    return {r, s.finalC()};
}

void testGridAndConfig() {
    std::cout << "\n[测试组] 网格 / 选项 / 配置校验\n";
    check(throwsPdeError([] { Grid g(2, 2, Domain{}); (void)g; }), "nx<4 拒绝");
    check(throwsPdeError([] { Grid g(16, 16, Domain{1, 0, 0, 1}); (void)g; }),
          "非法域拒绝");
    check(throwsPdeError([] { SolverOptions o; o.cfl = 0; o.validate(); }),
          "cfl=0 拒绝");
    check(throwsPdeError([] { SolverOptions o; o.cfl = 1.01; o.validate(); }),
          "cfl>1 拒绝");
    check(throwsPdeError([] { parseConfigFile("results/__no_such__.conf"); }),
          "缺失配置文件抛错");

    BcSet b;
    b.b = {BcType::Periodic, BcType::Dirichlet,
           BcType::Dirichlet, BcType::Dirichlet};
    check(throwsPdeError([&] { b.validate(); }), "周期边界不成对拒绝");

    BcSet ok;
    ok.b = {BcType::Dirichlet, BcType::NeumannZero,
            BcType::Periodic, BcType::Periodic};
    bool bcOk = true;
    try { ok.validate(); } catch (...) { bcOk = false; }
    check(bcOk, "混合边界组合合法");
}

void testBadPhysics() {
    std::cout << "\n[测试组] 非法物理参数拒绝\n";
    LambdaProblem badDet("bad-det", Domain{}, BcSet{},
        [](double, double, double, double& u, double& v) { u = v = 0.0; },
        [](double, double, double) { return Tensor2{1.0, 2.0, 1.0}; },
        [](double, double) { return 0.0; });
    Grid g(16, 16, Domain{});
    Solver s1(badDet, g, SolverOptions{});
    check(throwsPdeError([&] { s1.validatePhysics(); }), "非正定扩散张量拒绝");

    LambdaProblem negD("neg-D", Domain{}, BcSet{},
        [](double, double, double, double& u, double& v) { u = v = 0.0; },
        [](double, double, double) { return Tensor2{-0.01, 0.0, 1.0}; },
        [](double, double) { return 0.0; });
    Solver s2(negD, g, SolverOptions{});
    check(throwsPdeError([&] { s2.validatePhysics(); }), "负扩散系数拒绝");

    LambdaProblem nanV("nan-v", Domain{}, BcSet{},
        [](double, double, double, double& u, double& v) {
            u = std::nan(""); v = 0.0;
        },
        [](double, double, double) { return Tensor2{1.0, 0.0, 1.0}; },
        [](double, double) { return 0.0; });
    Solver s3(nanV, g, SolverOptions{});
    check(throwsPdeError([&] { s3.validatePhysics(); }), "NaN 流速拒绝");
}

void testConvergence(const std::string& name, double T, double minRate) {
    std::cout << "\n[测试组] 收敛阶: " << name << "\n";
    std::vector<int> levels = {16, 32, 64};
    std::vector<ErrorNorms> errs;
    std::vector<double> ns;
    for (int n : levels) {
        auto prob = makeCase(name);
        Grid g(n, n, prob->domain());
        SolverOptions o;
        o.T = T; o.recon = ReconType::Linear; o.cfl = 0.4;
        Solver s(*prob, g, o);
        RunReport r = s.run();
        check(r.finished, name + " N=" + std::to_string(n) + " 完成");
        ErrorNorms e = computeErrors(g, s.finalC(), *prob, r.tFinal);
        std::cout << "    N=" << n << " L1=" << e.l1 << " L2=" << e.l2
                  << " Linf=" << e.linfty << "\n";
        errs.push_back(e);
        ns.push_back(n);
    }
    for (std::size_t k = 1; k < errs.size(); ++k) {
        double r2 = convergenceRate(errs[k - 1].l2, errs[k].l2, 2);
        double r1 = convergenceRate(errs[k - 1].l1, errs[k].l1, 2);
        double ri = convergenceRate(errs[k - 1].linfty, errs[k].linfty, 2);
        std::cout << "    阶数 N=" << levels[k - 1] << "-> " << levels[k]
                  << ": rL1=" << r1 << " rL2=" << r2 << " rLinf=" << ri << "\n";
        check(r2 >= minRate, name + " L2 阶数 >= " + std::to_string(minRate) +
                             " (实测 " + std::to_string(r2) + ")");
        check(r1 >= minRate - 0.2, name + " L1 阶数 >= " +
                             std::to_string(minRate - 0.2) + " (实测 " +
                             std::to_string(r1) + ")");
        check(ri >= minRate - 0.4, name + " Linf 阶数 >= " +
                             std::to_string(minRate - 0.4) + " (实测 " +
                             std::to_string(ri) + ")");
    }
}

void testTemporalOrder() {
    std::cout << "\n[测试组] 时间收敛阶 (SSP-RK3)\n";
    const std::string name = "mms_periodic";
    const int N = 32;
    const double T = 0.2;
    auto prob = makeCase(name);
    Grid g(N, N, prob->domain());
    SolverOptions po;
    po.T = T; po.recon = ReconType::Linear; po.cfl = 0.4;
    Solver probe(*prob, g, po);
    double cap = probe.stableDtCap();
    auto runDt = [&](double dt) {
        SolverOptions o = po; o.dt = dt;
        Solver s(*prob, g, o);
        RunReport r = s.run();
        check(r.finished, "时间序列 dt=" + std::to_string(dt) + " 完成");
        return s.finalC();
    };
    std::vector<double> ref = runDt(cap / 8.0);
    double eCoarse = 0, eFine = 0;
    {
        std::vector<double> c1 = runDt(cap);
        std::vector<double> c2 = runDt(cap / 2.0);
        double s1 = 0, s2 = 0;
        for (int k = 0; k < g.size(); ++k) {
            s1 += (c1[k] - ref[k]) * (c1[k] - ref[k]) * g.volume();
            s2 += (c2[k] - ref[k]) * (c2[k] - ref[k]) * g.volume();
        }
        eCoarse = std::sqrt(s1);
        eFine = std::sqrt(s2);
    }
    double rate = convergenceRate(eCoarse, eFine, 2);
    std::cout << "    dt 倍半误差: " << eCoarse << " -> " << eFine
              << "  rate=" << rate << "\n";
    check(rate >= 2.0, "时间收敛阶 >= 2 (实测 " + std::to_string(rate) + ")");
}

void testSharpConservation() {
    std::cout << "\n[测试组] 强对流间断: 质量守恒与保界\n";
    OneRun rot = solveCase("sharp_rotation", 64, 2.0, ReconType::MC, 0.4);
    check(rot.rep.finished, "旋转间断 N=64 T=2 完成");
    check(rot.rep.massRelDrift < 1e-10,
          "旋转质量相对漂移 < 1e-10 (实测 " +
              std::to_string(rot.rep.massRelDrift) + ")");
    check(rot.rep.undershoot <= 1e-9,
          "旋转无显著负浓度 (min=" + std::to_string(rot.rep.cMin) + ")");
    check(rot.rep.overshoot <= 1e-9,
          "旋转无显著过冲 (max=" + std::to_string(rot.rep.cMax) + ")");
    check(allFinite(rot.c), "旋转解全部有限");

    OneRun tr = solveCase("sharp_translate", 64, 1.0, ReconType::MC, 0.4);
    check(tr.rep.massRelDrift < 1e-10,
          "平移质量相对漂移 < 1e-10 (实测 " +
              std::to_string(tr.rep.massRelDrift) + ")");
    check(tr.rep.cMin >= -1e-9 && tr.rep.cMax <= 1.0 + 1e-9,
          "平移解保持在 [0,1] 附近");

    // minmod 与 vanLeer 也应保界
    OneRun mm = solveCase("sharp_rotation", 48, 1.0, ReconType::Minmod, 0.4);
    check(mm.rep.cMin >= -1e-9 && mm.rep.cMax <= 1.0 + 1e-9,
          "minmod 限幅保界");
    OneRun vl = solveCase("sharp_rotation", 48, 1.0, ReconType::VanLeer, 0.4);
    check(vl.rep.cMin >= -1e-9 && vl.rep.cMax <= 1.0 + 1e-9,
          "vanLeer 限幅保界");
}

void testMixedBudget() {
    std::cout << "\n[测试组] 混合边界质量收支\n";
    OneRun m = solveCase("mixed_inlet", 64, 1.0, ReconType::MC, 0.4);
    check(m.rep.finished, "混合入口工况完成");
    check(m.rep.budgetResidual < 1e-8,
          "质量收支残差 < 1e-8 (实测 " +
              std::to_string(m.rep.budgetResidual) + ")");
    check(m.rep.cMin >= -1e-9,
          "混合工况无负浓度 (min=" + std::to_string(m.rep.cMin) + ")");
    check(allFinite(m.c), "混合工况解有限");
}

void testAnisotropicCrossSharp() {
    std::cout << "\n[测试组] 全交叉各向异性张量 + 陡峭间断(稳健性)\n";
    const double w = 2.0 * 3.14159265358979323846;
    BcSet per;
    per.b = {BcType::Periodic, BcType::Periodic,
             BcType::Periodic, BcType::Periodic};
    LambdaProblem cross("cross-rot", Domain{}, per,
        [w](double x, double y, double, double& u, double& v) {
            u = -w * (y - 0.5);
            v = w * (x - 0.5);
        },
        [](double, double, double) { return Tensor2{1.0e-5, 2.0e-6, 1.0e-5}; },
        [](double x, double y) {
            return (x >= 0.30 && x <= 0.70 && y >= 0.30 && y <= 0.70) ? 1.0 : 0.0;
        });

    Grid g(64, 64, Domain{});
    {
        SolverOptions o;
        o.T = 1.0; o.cfl = 0.4; o.recon = ReconType::MC;
        Solver s(cross, g, o);
        RunReport r = s.run();
        std::cout << "    cross+MC: min=" << r.cMin << " max=" << r.cMax
                  << " drift=" << r.massRelDrift << "\n";
        check(r.finished && allFinite(s.finalC()), "全交叉张量+MC 无 NaN/Inf");
        check(r.massRelDrift < 1e-10, "全交叉张量质量守恒");
        check(r.undershoot < 1e-4 && r.overshoot < 1e-4,
              "全交叉张量+MC 间断伪影 < 1e-4 (min=" + std::to_string(r.cMin) +
              ", max=" + std::to_string(r.cMax) + ")");
    }
    {
        SolverOptions o;
        o.T = 1.0; o.cfl = 0.4; o.recon = ReconType::VanLeer;
        Solver s(cross, g, o);
        RunReport r = s.run();
        std::cout << "    cross+VL: min=" << r.cMin << " max=" << r.cMax
                  << " drift=" << r.massRelDrift << "\n";
        check(r.finished && allFinite(s.finalC()), "全交叉张量+vanLeer 无 NaN/Inf");
        check(r.undershoot < 1e-9 && r.overshoot < 1e-9,
              "全交叉张量+vanLeer 机器级保界 (min=" + std::to_string(r.cMin) +
              ")");
    }
}

void testDtProtection() {
    std::cout << "\n[测试组] 失稳步长保护\n";
    // strict 模式: 超大 dt 必须拒绝
    bool rejected = throwsPdeError([] {
        OneRun r = solveCase("sharp_rotation", 48, 0.1, ReconType::MC, 0.4,
                            1000.0, DtPolicy::Error);
        (void)r;
    });
    check(rejected, "dt 超上限 + error 策略抛错拒绝");

    // clamp 模式: 超大 dt 自动截断, 正常完成且结果健康
    OneRun r = solveCase("sharp_rotation", 48, 0.1, ReconType::MC, 0.4,
                         1000.0, DtPolicy::Clamp);
    check(r.rep.finished && allFinite(r.c), "dt=1000 clamp 后完成且无 NaN/Inf");
    check(r.rep.massRelDrift < 1e-9,
          "保护运行质量仍守恒 (漂移 " + std::to_string(r.rep.massRelDrift) + ")");
    check(r.rep.cMin >= -1e-9, "保护运行无负浓度");
}

} // namespace

int main() {
    std::cout << "============================================================\n";
    std::cout << " pde-solver 自测套件 (C++17 纯标准库)\n";
    std::cout << "============================================================\n";

    testGridAndConfig();
    testBadPhysics();
    testConvergence("mms_periodic", 0.5, 1.8);
    testConvergence("mms_mixed", 0.5, 1.7);
    testConvergence("mms_diff", 0.25, 1.8);
    testTemporalOrder();
    testSharpConservation();
    testAnisotropicCrossSharp();
    testMixedBudget();
    testDtProtection();

    std::cout << "\n============================================================\n";
    std::cout << " 断言 " << g_checks << " 项, 失败 " << g_failures << " 项。\n";
    if (g_failures == 0) {
        std::cout << " 结果: 全部通过 [PASS]\n";
        std::cout << "============================================================\n";
        return 0;
    }
    std::cout << " 结果: 存在失败 [FAIL]\n";
    std::cout << "============================================================\n";
    return 1;
}
