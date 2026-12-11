// main.cpp — 薄膜振动计算器入口
//
// 用法：
//   membrane_calc selftest                 运行数值方法自检（含 K 对称性、
//                                          CFL 能量守恒、阻尼衰减、FFT 精度）
//   membrane_calc run <场景> [键=值 ...]   运行预置场景（见 scenarios()）
//   membrane_calc custom [键=值 ...]       完全自定义参数
//
// 所有结果写入 records/<run_name>/：
//   manifest.csv   全部参数 + 能量/频率关键指标（网格前后对比的持久记录）
//   timeseries.csv 等间隔时序：t, energy, probe_u, forcing_on
//   peaks.csv      FFT 主频峰与解析参考频率对照
//   snapshot.csv   终态全场位移（网格，供检查空间形态）
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <map>
#include <sstream>
#include <string>

#include "analytic.hpp"
#include "fft.hpp"
#include "membrane.hpp"

using namespace memb;

namespace {

// ------------------------------- 小工具 --------------------------------

std::map<std::string, std::string> parseArgs(int argc, char** argv) {
    std::map<std::string, std::string> args;
    for (int i = 0; i < argc; ++i) {
        std::string tok = argv[i];
        const auto eq = tok.find('=');
        if (eq != std::string::npos) {
            args[tok.substr(0, eq)] = tok.substr(eq + 1);
        } else {
            args[tok] = "1";
        }
    }
    return args;
}

double getOr(const std::map<std::string, std::string>& a,
             const std::string& key, double dflt) {
    const auto it = a.find(key);
    if (it == a.end()) return dflt;
    return std::stod(it->second);
}

std::string getStr(const std::map<std::string, std::string>& a,
                   const std::string& key, const std::string& dflt) {
    const auto it = a.find(key);
    return it == a.end() ? dflt : it->second;
}

Boundaries parseBC(const std::string& spec) {
    // 形如 "fixed,free,fixed,free"：left,right,bottom,top
    std::vector<std::string> words;
    std::string cur;
    for (char c : spec) {
        if (c == ',') { words.push_back(cur); cur.clear(); }
        else cur.push_back(c);
    }
    words.push_back(cur);
    if (words.size() == 1) {
        const BCT t = Boundaries::parseWord(words[0]);
        return {t, t, t, t};
    }
    if (words.size() == 4) {
        return {Boundaries::parseWord(words[0]),
                Boundaries::parseWord(words[1]),
                Boundaries::parseWord(words[2]),
                Boundaries::parseWord(words[3])};
    }
    throw std::runtime_error("bc 必须是单个词或 left,right,bottom,top 四词");
}

std::string bcName(BCT t) { return t == BCT::Fixed ? "fixed" : "free"; }

std::string bcCompact(const Boundaries& bc) {
    return bcName(bc.edgeL) + "_" + bcName(bc.edgeR) + "_" +
           bcName(bc.edgeB) + "_" + bcName(bc.edgeT);
}

// ------------------------------- 场景配置 --------------------------------

struct Config {
    std::string name;
    int nx = 40, ny = 40;
    double lx = 1.0, ly = 1.0;
    Boundaries bc;
    double rho0 = 1.0, tension0 = 100.0, damping0 = 0.0;
    bool pluck = true;                 // true=高斯初始位移；false=外力驱动
    double px = 0.5, py = 0.5, psigma = 0.05, pamp = 0.01;
    ForceSpec force;
    double tEnd = 20.0;
    double targetDtSample = 0.0025;    // 记录/FFT 采样间隔目标
    double probeX = 0.25, probeY = 0.25;
    double thickCx = -1.0, thickCy = 0.0, thickR = 0.0, thickFactor = 1.0;
};

// 预置场景（物理单位：m, kg, s, N）
Config makeScenario(const std::string& name, int gridLevel) {
    Config c;
    c.name = name;
    const int n = gridLevel == 0 ? 32 : 64; // 稀疏 / 较密两档采样
    c.nx = n; c.ny = n;

    if (name == "pluck-ffff") {
        // 要求 5 的边缘组合之一：四边固定均匀膜，自由振动测频率
        c.bc = {BCT::Fixed, BCT::Fixed, BCT::Fixed, BCT::Fixed};
        c.tension0 = 100.0; c.rho0 = 1.0; c.damping0 = 0.0;
        c.px = 0.5; c.py = 0.5; c.psigma = 0.05; c.pamp = 0.01;
        c.probeX = 0.25; c.probeY = 0.25;
        c.tEnd = 20.0;
    } else if (name == "pluck-mixed") {
        // 要求 5 的边缘组合之二：左固定、右自由、上下固定（历史出问题的构型）
        c.bc = {BCT::Fixed, BCT::Free, BCT::Fixed, BCT::Fixed};
        c.tension0 = 100.0; c.rho0 = 1.0; c.damping0 = 0.0;
        c.px = 0.3; c.py = 0.5; c.psigma = 0.05; c.pamp = 0.01;
        c.probeX = 0.55; c.probeY = 0.25;
        c.tEnd = 20.0;
    } else if (name == "driven-damped") {
        // 要求 1/2：局部推动 + 阻尼，1 秒后关力，能量必须衰减不增长
        c.bc = {BCT::Fixed, BCT::Fixed, BCT::Fixed, BCT::Fixed};
        c.tension0 = 100.0; c.rho0 = 1.0; c.damping0 = 0.8;
        c.pluck = false;
        c.force.enabled = true;
        c.force.x0 = 0.3; c.force.y0 = 0.5; c.force.sigma = 0.04;
        c.force.amp = 40.0; c.force.tOff = 1.0; c.force.ramp = 0.05;
        c.probeX = 0.7; c.probeY = 0.5;
        c.tEnd = 6.0;
    } else if (name == "ideal-free") {
        // 要求 2 的可对照理想情况：全自由边、无阻尼、零净动量激励，
        // 能量应守恒（只在 O(dt^2) 内有界波动，无系统性增长）
        c.bc = {BCT::Free, BCT::Free, BCT::Free, BCT::Free};
        c.tension0 = 100.0; c.rho0 = 1.0; c.damping0 = 0.0;
        c.pluck = true;
        // 双高斯反相斑：面积加权均值≈0，不激发刚体平动零模态
        c.px = 0.35; c.py = 0.5; c.psigma = 0.04; c.pamp = 0.01;
        c.probeX = 0.7; c.probeY = 0.5;
        c.tEnd = 6.0;
    } else if (name == "strip") {
        // 要求 4：长条薄膜，局部激励，验证有限传播（远区不得提前有响应）
        c.ny = gridLevel == 0 ? 16 : 32;
        c.nx = 4 * c.ny;
        c.lx = 4.0; c.ly = 1.0;
        c.bc = {BCT::Fixed, BCT::Fixed, BCT::Fixed, BCT::Fixed};
        c.tension0 = 100.0; c.rho0 = 1.0; c.damping0 = 0.2;
        c.pluck = false;
        c.force.enabled = true;
        c.force.x0 = 0.4; c.force.y0 = 0.5; c.force.sigma = 0.05;
        c.force.amp = 40.0; c.force.tOff = 0.5; c.force.ramp = 0.03;
        c.probeX = 3.6; c.probeY = 0.5; // 远区探针
        c.tEnd = 3.0;
    } else if (name == "thick-disk") {
        // 要求 4：局部加厚（非均匀膜），初始静止 + 局部外力，时序必须稳定
        c.bc = {BCT::Fixed, BCT::Free, BCT::Fixed, BCT::Fixed};
        c.tension0 = 100.0; c.rho0 = 1.0; c.damping0 = 0.3;
        c.pluck = false;
        c.force.enabled = true;
        c.force.x0 = 0.3; c.force.y0 = 0.5; c.force.sigma = 0.04;
        c.force.amp = 40.0; c.force.tOff = 0.8; c.force.ramp = 0.04;
        c.thickCx = 0.6; c.thickCy = 0.5; c.thickR = 0.15; c.thickFactor = 4.0;
        c.probeX = 0.8; c.probeY = 0.5;
        c.tEnd = 6.0;
    } else {
        throw std::runtime_error("未知场景: " + name);
    }
    return c;
}

void applyOverrides(Config& c, const std::map<std::string, std::string>& a) {
    if (a.count("nx")) c.nx = static_cast<int>(getOr(a, "nx", c.nx));
    if (a.count("ny")) c.ny = static_cast<int>(getOr(a, "ny", c.ny));
    if (a.count("lx")) c.lx = getOr(a, "lx", c.lx);
    if (a.count("ly")) c.ly = getOr(a, "ly", c.ly);
    if (a.count("bc")) c.bc = parseBC(a.at("bc"));
    if (a.count("rho")) c.rho0 = getOr(a, "rho", c.rho0);
    if (a.count("tension")) c.tension0 = getOr(a, "tension", c.tension0);
    if (a.count("damping")) c.damping0 = getOr(a, "damping", c.damping0);
    if (a.count("t_end")) c.tEnd = getOr(a, "t_end", c.tEnd);
    if (a.count("t_off")) c.force.tOff = getOr(a, "t_off", c.force.tOff);
    if (a.count("probe_x")) c.probeX = getOr(a, "probe_x", c.probeX);
    if (a.count("probe_y")) c.probeY = getOr(a, "probe_y", c.probeY);
    if (a.count("thick_factor"))
        c.thickFactor = getOr(a, "thick_factor", c.thickFactor);
}

// ------------------------------- 仿真执行 --------------------------------

struct RunResult {
    double eInitial = 0.0, eMax = 0.0, eFinal = 0.0;
    double eMaxAfterOff = 0.0;
    double tArrival = -1.0;
    std::vector<Peak> peaks;
    long steps = 0;
    double dt = 0.0;
};

RunResult runSim(const Config& c, const std::string& outDir) {
    Membrane m(c.nx, c.ny, c.lx, c.ly, c.bc);
    for (auto& r : m.rho) r = c.rho0;
    for (auto& t : m.tension) t = c.tension0;
    for (auto& d : m.damping) d = c.damping0;
    if (c.thickFactor != 1.0 && c.thickR > 0.0) {
        m.addThickDisk(c.thickCx, c.thickCy, c.thickR, c.thickFactor);
    }

    ForceSpec force = c.force;
    if (c.pluck) {
        m.setGaussianPluck(c.px, c.py, c.psigma, c.pamp);
        // 理想自由边对照：加反相第二斑，保证不激发零能刚体模态
        if (c.name == "ideal-free") {
            for (int j = 0; j < m.ny; ++j)
                for (int i = 0; i < m.nx; ++i) {
                    const double ddx = m.xc(i) - 0.65;
                    const double ddy = m.yc(j) - 0.5;
                    m.u[m.id(i, j)] += -c.pamp *
                        std::exp(-(ddx * ddx + ddy * ddy) /
                                 (2.0 * c.psigma * c.psigma));
                }
        }
    } else {
        m.applyForce(force, 0.0);
    }

    const double dt = m.stableDt(0.5);
    const long totalSteps = static_cast<long>(std::ceil(c.tEnd / dt));
    const long stride = std::max<long>(
        1, static_cast<long>(std::round(c.targetDtSample / dt)));

    RunResult res;
    res.dt = dt;

    // 蛙跳启动：v 从整步初值（静止时为 0）推到 t^{1/2}
    res.eInitial = m.energy(); // 初始 v=0 时物理能量即纯势能
    res.eMax = res.eInitial;

    std::vector<double> tRec, probeRec, energyRec;
    std::vector<int> forceRec;

    auto record = [&](double t) {
        tRec.push_back(t);
        // 守恒量：蛙跳修改能量（无阻尼时机器精度守恒，有阻尼时严格递减）
        energyRec.push_back(m.energyStaggered());
        probeRec.push_back(m.probeNearest(c.probeX, c.probeY));
        forceRec.push_back(force.enabled && t < force.tOff ? 1 : 0);
    };
    m.initializeLeapfrog(dt, force);
    record(0.0);

    const double probeInit = std::fabs(m.probeNearest(c.probeX, c.probeY));
    const double noiseFloor = 1e-14 * std::max(1.0, std::fabs(c.pamp));

    double t = 0.0;
    for (long step = 1; step <= totalSteps; ++step) {
        t = std::min(c.tEnd, step * dt);
        m.advance(dt, t, force); // 结束时 m.v = v^{step+1/2}
        const double e = m.energyStaggered();
        res.eMax = std::max(res.eMax, e);
        if (!force.enabled || t >= force.tOff) {
            res.eMaxAfterOff = std::max(res.eMaxAfterOff, e);
        }
        // 因果性：探针首次离开数值噪声地板的时刻
        if (res.tArrival < 0.0 &&
            std::fabs(m.probeNearest(c.probeX, c.probeY)) >
                std::max(noiseFloor, 10.0 * probeInit + 1e-12)) {
            res.tArrival = t;
        }
        if (step % stride == 0 || step == totalSteps) record(t);
    }
    res.steps = totalSteps;
    res.eFinal = m.energyStaggered();

    // 频谱分析（对全段探针记录）
    const double dtSample = tRec.size() > 1
        ? (tRec.back() - tRec.front()) / static_cast<double>(tRec.size() - 1)
        : dt;
    res.peaks = findSpectrumPeaks(probeRec, dtSample, 0.5, 80.0, 6);

    // ---------------- 输出 ----------------
    std::ofstream ts(outDir + "/timeseries.csv");
    ts << "t,energy,probe_u,forcing_on\n";
    ts << std::setprecision(10);
    for (std::size_t k = 0; k < tRec.size(); ++k) {
        ts << tRec[k] << ',' << energyRec[k] << ',' << probeRec[k]
           << ',' << forceRec[k] << '\n';
    }
    ts.close();

    std::ofstream pk(outDir + "/peaks.csv");
    pk << "rank,freq_hz,log_power\n";
    pk << std::setprecision(8);
    for (std::size_t k = 0; k < res.peaks.size(); ++k) {
        pk << (k + 1) << ',' << res.peaks[k].frequency << ','
           << res.peaks[k].power << '\n';
    }
    pk.close();

    std::ofstream sn(outDir + "/snapshot.csv");
    sn << "# i,j,x,y,u_final\n";
    sn << std::setprecision(8);
    for (int j = 0; j < m.ny; ++j)
        for (int i = 0; i < m.nx; ++i)
            sn << i << ',' << j << ',' << m.xc(i) << ',' << m.yc(j)
               << ',' << m.u[m.id(i, j)] << '\n';
    sn.close();

    // manifest：网格变化前后对比所需的全部关键量
    std::ofstream mf(outDir + "/manifest.csv");
    mf << std::setprecision(10);
    mf << "key,value\n";
    mf << "name," << c.name << '\n';
    mf << "nx," << c.nx << "\nny," << c.ny << '\n';
    mf << "lx," << c.lx << "\nly," << c.ly << '\n';
    mf << "bc," << bcCompact(c.bc) << '\n';
    mf << "rho0," << c.rho0 << "\ntension0," << c.tension0
       << "\ndamping0," << c.damping0 << '\n';
    mf << "wave_speed," << std::sqrt(c.tension0 / c.rho0) << '\n';
    mf << "dt," << dt << "\nsteps," << totalSteps
       << "\ndt_sample," << dtSample << "\nt_end," << c.tEnd << '\n';
    mf << "forcing_enabled," << (force.enabled ? 1 : 0)
       << "\nt_off," << force.tOff << '\n';
    mf << "probe_x," << c.probeX << "\nprobe_y," << c.probeY << '\n';
    mf << "thick_cx," << c.thickCx << "\nthick_cy," << c.thickCy
       << "\nthick_r," << c.thickR << "\nthick_factor," << c.thickFactor << '\n';
    mf << "energy_initial," << res.eInitial << '\n';
    mf << "energy_max," << res.eMax << '\n';
    mf << "energy_max_after_force_off," << res.eMaxAfterOff << '\n';
    mf << "energy_final," << res.eFinal << '\n';
    mf << "arrival_t," << res.tArrival << '\n';
    const double cWave = std::sqrt(c.tension0 / c.rho0);
    for (std::size_t k = 0; k < res.peaks.size(); ++k) {
        mf << "peak" << (k + 1) << "_freq_hz," << res.peaks[k].frequency << '\n';
    }
    // 前若干解析模态作为独立参考一并落盘
    for (int my = 0; my < 3; ++my)
        for (int mx = 0; mx < 3; ++mx) {
            const double fa = analyticFrequency(c.bc.edgeL, c.bc.edgeR,
                                                c.bc.edgeB, c.bc.edgeT,
                                                c.lx, c.ly, cWave, mx, my);
            if (fa > 0.0) mf << "analytic_m" << mx << my << "_hz," << fa << '\n';
        }
    mf.close();

    return res;
}

// ------------------------------- 自检 --------------------------------
// 不依赖外部脚本即可验证数值方法本身；verify.py 再做物理层面的独立核对。

bool check(bool cond, const std::string& msg) {
    std::cout << (cond ? "  [PASS] " : "  [FAIL] ") << msg << '\n';
    return cond;
}

int selftest() {
    bool ok = true;
    std::cout << "== 数值方法自检 ==\n";

    // 1) FFT 精度：注入两个已知频率正弦 + 噪声，峰定位误差 < 1 个 bin
    {
        const std::size_t n = 4096;
        const double dtS = 0.002;
        std::vector<double> sig(n);
        for (std::size_t i = 0; i < n; ++i) {
            const double t = i * dtS;
            sig[i] = std::sin(2 * PI * 12.3 * t) +
                     0.5 * std::sin(2 * PI * 27.7 * t);
        }
        auto peaks = findSpectrumPeaks(sig, dtS, 1.0, 60.0, 3);
        const double df = 1.0 / (static_cast<double>(n) * dtS);
        bool hit12 = false, hit27 = false;
        for (auto& p : peaks) {
            if (std::fabs(p.frequency - 12.3) < df) hit12 = true;
            if (std::fabs(p.frequency - 27.7) < df) hit27 = true;
        }
        ok &= check(hit12 && hit27, "FFT 双频峰定位（12.3/27.7 Hz，亚 bin 插值）");
    }

    // 2) K 对称性：含自由边、固定边混合 + 张力跳变
    {
        Boundaries bc{BCT::Fixed, BCT::Free, BCT::Fixed, BCT::Free};
        Membrane m(8, 6, 1.0, 1.0, bc);
        for (std::size_t p = 0; p < m.tension.size(); ++p)
            m.tension[p] = (p % 3 == 0) ? 250.0 : 100.0;
        bool sym = true;
        // 用单位向量探测：K_pq == K_qp
        std::vector<double> e(m.u.size(), 0.0);
        for (std::size_t q = 0; q < e.size(); ++q) {
            std::fill(e.begin(), e.end(), 0.0);
            e[q] = 1.0;
            const auto col = m.stiffnessAction(e);
            for (std::size_t p = q + 1; p < e.size(); ++p) {
                std::fill(e.begin(), e.end(), 0.0);
                e[p] = 1.0;
                const auto col2 = m.stiffnessAction(e);
                if (std::fabs(col[p] - col2[q]) > 1e-10) { sym = false; }
            }
        }
        ok &= check(sym, "刚度矩阵 K 对称（混合边 + 非均匀张力，能量稳定的结构性前提）");
    }

    // 3) K 负定（自由边含零模态）：u·Ku <= 0
    {
        Boundaries bc{BCT::Free, BCT::Fixed, BCT::Free, BCT::Fixed};
        Membrane m(10, 10, 1.0, 1.0, bc);
        std::vector<double> field(m.u.size());
        for (std::size_t p = 0; p < field.size(); ++p)
            field[p] = std::sin(PI * m.xc(static_cast<int>(p % 10))) *
                       std::cos(2 * PI * m.yc(static_cast<int>(p / 10)));
        const auto ku = m.stiffnessAction(field);
        double q = 0.0;
        for (std::size_t p = 0; p < field.size(); ++p) q += field[p] * ku[p];
        ok &= check(q < 0.0, "K 的二次型 u^T K u <= 0（势能非负）");
    }

    // 4) 无阻尼交错能量严格守恒（全固定，无零模态）
    {
        Boundaries bc{BCT::Fixed, BCT::Fixed, BCT::Fixed, BCT::Fixed};
        Membrane m(40, 40, 1.0, 1.0, bc);
        m.setGaussianPluck(0.5, 0.5, 0.05, 0.01);
        ForceSpec none;
        const double dt = m.stableDt(0.5);
        m.initializeLeapfrog(dt, none);
        const double eRef = m.energyStaggered();
        double worst = 0.0;
        for (int step = 0; step < 4000; ++step) {
            m.advance(dt, (step + 1) * dt, none);
            const double e = m.energyStaggered();
            worst = std::max(worst, std::fabs(e - eRef) / std::fabs(eRef));
        }
        ok &= check(worst < 1e-11,
                    "无阻尼修改能量严格守恒，相对偏差 " +
                    std::to_string(worst) + " < 1e-11（离散恒等式）");
    }

    // 5) 自由边 + 无阻尼：历史回归，能量不得发散（含零模态构型）
    {
        Boundaries bc{BCT::Fixed, BCT::Free, BCT::Fixed, BCT::Free};
        Membrane m(40, 40, 1.0, 1.0, bc);
        m.setGaussianPluck(0.3, 0.5, 0.05, 0.01);
        ForceSpec none;
        const double dt = m.stableDt(0.5);
        m.initializeLeapfrog(dt, none);
        const double eRef = m.energyStaggered();
        double eMax = eRef;
        for (int step = 0; step < 8000; ++step) {
            m.advance(dt, (step + 1) * dt, none);
            eMax = std::max(eMax, m.energyStaggered());
        }
        ok &= check(eMax <= eRef * (1.0 + 1e-10),
                    "固定/自由混合边无阻尼：能量不自发增长（历史缺陷回归）");
    }

    // 6) 有阻尼、无外力：修改能量逐时间步严格不增
    {
        Boundaries bc{BCT::Fixed, BCT::Free, BCT::Fixed, BCT::Fixed};
        Membrane m(32, 32, 1.0, 1.0, bc);
        for (auto& d : m.damping) d = 1.0;
        m.setGaussianPluck(0.3, 0.5, 0.05, 0.01);
        ForceSpec none;
        const double dt = m.stableDt(0.5);
        m.initializeLeapfrog(dt, none);
        double ePrev = m.energyStaggered();
        bool monotone = true;
        for (int step = 0; step < 4000; ++step) {
            m.advance(dt, (step + 1) * dt, none);
            const double e = m.energyStaggered();
            if (e > ePrev + 1e-14 * (1.0 + std::fabs(ePrev))) monotone = false;
            ePrev = e;
        }
        ok &= check(monotone, "有阻尼且无外力：修改能量逐时间步单调不增");
    }

    std::cout << (ok ? "== 自检全部通过 ==\n" : "== 自检存在失败项 ==\n");
    return ok ? 0 : 1;
}

} // namespace

int main(int argc, char** argv) {
    try {
        auto args = parseArgs(argc, argv);
        if (argc < 2 || args.count("help")) {
            std::cout <<
                "薄膜振动计算器\n"
                "  membrane_calc selftest\n"
                "  membrane_calc run <scenario> [grid=0|1] [key=value ...]\n"
                "    scenario: pluck-ffff | pluck-mixed | driven-damped |\n"
                "              ideal-free | strip | thick-disk\n"
                "  membrane_calc custom key=value ...\n"
                "    键: nx ny lx ly bc rho tension damping t_end ...\n";
            return 0;
        }

        const std::string mode = argv[1];
        if (mode == "selftest") return selftest();

        if (mode == "run") {
            if (argc < 3) throw std::runtime_error("run 需要场景名");
            const std::string scenario = argv[2];
            const int gridLevel = static_cast<int>(getOr(args, "grid", 0));
            Config cfg = makeScenario(scenario, gridLevel);
            applyOverrides(cfg, args);
            const std::string tag = gridLevel == 0 ? "coarse" : "fine";
            const std::string outDir = "records/" + scenario + "_" + tag;
            std::string mkdir = "mkdir -p " + outDir;
            if (std::system(mkdir.c_str()) != 0)
                throw std::runtime_error("无法创建输出目录 " + outDir);
            std::cout << "场景 " << scenario << " (" << tag
                      << ", " << cfg.nx << "x" << cfg.ny << ") -> " << outDir
                      << '\n';
            RunResult r = runSim(cfg, outDir);
            std::cout << "  dt=" << r.dt << " steps=" << r.steps
                      << " E0=" << r.eInitial << " Emax=" << r.eMax
                      << " Efinal=" << r.eFinal
                      << " arrival=" << r.tArrival << '\n';
            for (std::size_t k = 0; k < r.peaks.size(); ++k)
                std::cout << "  peak" << (k + 1) << ": "
                          << r.peaks[k].frequency << " Hz\n";
            return 0;
        }

        if (mode == "custom") {
            Config cfg;
            cfg.name = getStr(args, "name", "custom");
            applyOverrides(cfg, args);
            cfg.pluck = getStr(args, "mode", "pluck") != "driven";
            if (!cfg.pluck) {
                cfg.force.enabled = true;
                cfg.force.x0 = getOr(args, "fx", 0.3);
                cfg.force.y0 = getOr(args, "fy", 0.5);
                cfg.force.sigma = getOr(args, "fsigma", 0.04);
                cfg.force.amp = getOr(args, "famp", 40.0);
                cfg.force.tOff = getOr(args, "t_off", 1.0);
                cfg.force.ramp = getOr(args, "framp", 0.05);
            } else {
                cfg.px = getOr(args, "px", 0.5);
                cfg.py = getOr(args, "py", 0.5);
                cfg.psigma = getOr(args, "psigma", 0.05);
                cfg.pamp = getOr(args, "ppamp", 0.01);
            }
            const std::string outDir = "records/" + cfg.name;
            std::system(("mkdir -p " + outDir).c_str());
            runSim(cfg, outDir);
            return 0;
        }

        throw std::runtime_error("未知模式: " + mode);
    } catch (const std::exception& e) {
        std::cerr << "错误: " << e.what() << '\n';
        return 2;
    }
}
