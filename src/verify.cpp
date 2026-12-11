#include "thermal/verify.hpp"

#include "thermal/angle.hpp"
#include "thermal/config.hpp"
#include "thermal/reference.hpp"
#include "thermal/report.hpp"
#include "thermal/solver.hpp"

#include <algorithm>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <map>
#include <sstream>
#include <string>
#include <vector>

namespace thermal {

namespace {

constexpr double SIGMA_SB = 5.670374419e-8;

struct Check {
    std::string id;
    std::string title;
    bool pass = false;
    std::string detail;
    std::map<std::string, double> metrics;
};

std::string jnum(double x, int prec = 6) {
    std::ostringstream o;
    o << std::fixed << std::setprecision(prec) << x;
    return o.str();
}

// Default-float formatting: keeps degree values readable and shows tiny
// imbalance residuals in scientific notation.
std::string fnum(double x, int prec = 6) {
    std::ostringstream o;
    o << std::setprecision(prec) << x;
    return o.str();
}

std::vector<double> averagedTrace(const RunResult& res, const std::string& probe) {
    const int M = res.M;
    const auto& all = res.traces.at(probe);
    const int nStored = static_cast<int>(all.size() / M);
    int use = std::min(res.cfg.stable_cycles, nStored);
    const int firstBlock = nStored - use;
    std::vector<double> avg(M, 0.0);
    for (int c = firstBlock; c < nStored; ++c)
        for (int k = 0; k < M; ++k)
            avg[k] += all[static_cast<size_t>(c) * M + k].T_K / use;
    return avg;
}

/// Circular mean of the recovered lab peak-event angles of a probe group,
/// plus the max circular spread around the mean.
void groupPeakStat(const RunResult& res, const std::string& group,
                   double& meanDeg, double& maxSpreadDeg,
                   std::vector<double>* members = nullptr) {
    std::vector<double> ang;
    for (const auto& p : res.cfg.probes) {
        if (p.group != group) continue;
        ProbePeak pk = stablePeak(res, p, res.cfg.seam, res.cfg.mount_deg);
        ang.push_back(pk.peak_event_lab_deg);
    }
    if (ang.empty()) throw std::runtime_error("no probes in group " + group);
    meanDeg = circularMeanDeg(ang);
    maxSpreadDeg = 0.0;
    for (double a : ang) maxSpreadDeg = std::max(maxSpreadDeg, angleErrorDeg(a, meanDeg));
    if (members) *members = ang;
}

double totalLossRate(const SimConfig& c, const std::vector<double>& T) {
    const int N = c.theta_cells;
    const double da = TWO_PI / N;
    const double aCell = da * ((c.r_out_m * c.r_out_m - c.r_in_m * c.r_in_m) +
                               c.thickness_m * (c.r_in_m + c.r_out_m));
    double rate = 0.0;
    for (int j = 0; j < N; ++j) {
        rate += c.loss.h_conv * aCell * (T[j] - c.loss.t_ambient_K);
        if (c.loss.emissivity > 0.0)
            rate += aCell * c.loss.emissivity * SIGMA_SB *
                    (std::pow(T[j], 4.0) - std::pow(c.loss.t_ambient_K, 4.0));
    }
    return rate;
}

/// Independent cycle account: trapezoid integration of the per-step boundary
/// heat-rate records, compared with the field storage change.  This is the
/// "查算口径" imbalance; the solver's own conservative FV ledger closure is
/// reported separately at machine precision.
double trapCycleImbalance(const RunResult& res, int c) {
    const SimConfig& cfg = res.cfg;
    const int M = res.M, N = res.N;
    const double dt = cfg.period_s / M;
    const auto& in = res.step_rate_in_W;
    const auto& out = res.step_rate_out_W;

    double L0;
    if (c == 0) {
        L0 = totalLossRate(cfg, std::vector<double>(N, cfg.t_init_K));
    } else {
        L0 = out[static_cast<size_t>(c) * M - 1];
    }
    const double LM = out[static_cast<size_t>(c + 1) * M - 1];
    double qOut = dt * 0.5 * L0;
    for (int k = 0; k < M - 1; ++k)
        qOut += dt * out[static_cast<size_t>(c) * M + k];
    qOut += dt * 0.5 * LM;

    const double I0 = in[static_cast<size_t>(c) * M];
    const double IM = in[static_cast<size_t>(c + 1) * M - 1];
    double qIn = dt * 0.5 * I0;
    for (int k = 0; k < M - 1; ++k)
        qIn += dt * in[static_cast<size_t>(c) * M + k];
    qIn += dt * 0.5 * IM;

    const double dU = res.ledger[c].dU_J;
    return std::fabs(qIn - qOut - dU) / std::max(qIn, 1.0);
}

double maxTrapImbalance(const RunResult& res, int firstCycle, int lastCycle) {
    double m = 0.0;
    for (int c = firstCycle; c <= lastCycle; ++c)
        m = std::max(m, trapCycleImbalance(res, c));
    return m;
}

/// Best integer circular shift (in samples) aligning B to A by minimising
/// RMS; returns shift degrees and the aligned RMS in K.
std::pair<double, double> bestShift(const std::vector<double>& A,
                                   const std::vector<double>& B) {
    const int M = static_cast<int>(A.size());
    int bestD = 0;
    double bestRms = 1e300;
    for (int d = 0; d < M; ++d) {
        double se = 0.0;
        for (int k = 0; k < M; ++k) {
            const double diff = A[k] - B[(k + d) % M];
            se += diff * diff;
        }
        const double rms = std::sqrt(se / M);
        if (rms < bestRms) { bestRms = rms; bestD = d; }
    }
    return {360.0 * bestD / M, bestRms};
}

bool cyclicContiguousSeam(const SimConfig& c) {
    const int N = c.theta_cells;
    int seamIdx = -1;
    for (size_t i = 0; i < c.materials.size(); ++i)
        if (c.materials[i].name == c.seam.material) seamIdx = static_cast<int>(i);
    std::vector<int> idx;
    for (int j = 0; j < N; ++j)
        if (c.material_index[j] == seamIdx) idx.push_back(j);
    if (idx.empty()) return false;
    // A cyclic contiguous run exists iff the number of "seam -> non-seam"
    // transitions around the ring is exactly 2 (enter and leave one arc).
    int transitions = 0;
    for (int j = 0; j < N; ++j) {
        const bool a = c.material_index[j] == seamIdx;
        const bool b = c.material_index[(j + 1) % N] == seamIdx;
        if (a && !b) ++transitions;
    }
    return transitions == 1;  // one arc has one leaving edge on the circle
}

SimConfig orientationConfig(double seamCenterDeg, const std::string& level) {
    SimConfig c = makePreset(Preset::Acceptance, level);
    c.name = "orientation-" + std::to_string(static_cast<int>(seamCenterDeg));
    c.seam.center_deg = seamCenterDeg;
    c.probes.clear();
    c.probes = {
        {"P1", 20.0, "lab", "OR"},
        {"P2", 200.0, "lab", "OR"},
        {"P3", 110.0, "lab", "OR"},
        {"P4", 290.0, "lab", "OR"},
    };
    return c;
}

void printCheck(const Check& ch) {
    std::cout << "[" << (ch.pass ? "PASS" : "FAIL") << "] " << ch.id << "  "
              << ch.title << "\n       " << ch.detail << "\n";
    for (const auto& [k, v] : ch.metrics)
        std::cout << "         - " << k << " = " << fnum(v, 6) << "\n";
}

void writeReportJson(const std::string& path, const std::vector<Check>& checks,
                     const VerifyOptions& opt) {
    std::filesystem::create_directories(std::filesystem::path(path).parent_path());
    std::ofstream f(path);
    f << "{\n  \"quick\": " << (opt.quick ? "true" : "false") << ",\n  \"checks\": [\n";
    for (size_t i = 0; i < checks.size(); ++i) {
        const auto& ch = checks[i];
        f << "    {\"id\": \"" << ch.id << "\", \"pass\": " << (ch.pass ? "true" : "false")
          << ", \"title\": \"" << jsonEscape(ch.title)
          << "\", \"detail\": \"" << jsonEscape(ch.detail) << "\", \"metrics\": {";
        bool first = true;
        for (const auto& [k, v] : ch.metrics) {
            if (!first) f << ", ";
            f << "\"" << jsonEscape(k) << "\": " << fnum(v, 12);
            first = false;
        }
        f << "}}\n" << (i + 1 < checks.size() ? "," : "") << "\n";
    }
    bool allPass = true;
    for (const auto& ch : checks) allPass &= ch.pass;
    f << "  ],\n  \"all_pass\": " << (allPass ? "true" : "false") << "\n}\n";
}

}  // namespace

int runVerify(const VerifyOptions& opt) {
    const std::string outDir = opt.out_dir.empty() ? "output/verify" : opt.out_dir;
    std::filesystem::create_directories(outDir);
    std::vector<Check> checks;
    std::cout << "============================================================\n";
    std::cout << " thermal-table verification battery" << (opt.quick ? " (quick)" : "") << "\n";
    std::cout << "============================================================\n";

    // ---------------------------------------------------------------- A.
    // Angle-start relabelling invariance (requirement 2).  angle_origin is a
    // label-only shift; the solver never uses it, so two runs that differ only
    // in the numbering origin must produce identical sequences and accounts.
    {
        Check ch{"A-origin", "角度起始编号换号后序列与热量账一致", false, "", {}};
        SimConfig c0 = makePreset(Preset::Acceptance, "coarse");
        c0.name = "verify-origin-0";
        c0.angle_origin_deg = 0.0;
        prepareConfig(c0);
        SimConfig c1 = c0;
        c1.name = "verify-origin-shift";
        c1.angle_origin_deg = 137.5;

        const bool seamOneArc = cyclicContiguousSeam(c0);
        double roundTripErr = 0.0;
        for (double phi = 0.0; phi < 360.0; phi += 7.3) {
            const double psi = norm360(phi - c1.angle_origin_deg);
            roundTripErr = std::max(roundTripErr, angleErrorDeg(renumberBack(psi, c1.angle_origin_deg), phi));
        }

        RunResult r0 = runSimulation(c0);
        RunResult r1 = runSimulation(c1);
        double maxTraceDiff = 0.0;
        for (const auto& [name, v0] : r0.traces) {
            const auto& v1 = r1.traces.at(name);
            for (size_t i = 0; i < v0.size(); ++i)
                maxTraceDiff = std::max(maxTraceDiff, std::fabs(v0[i].T_K - v1[i].T_K));
        }
        double maxLedgerRel = 0.0;
        for (size_t i = 0; i < r0.ledger.size(); ++i) {
            const double denom = std::max(std::fabs(r0.ledger[i].Q_in_J), 1.0);
            maxLedgerRel = std::max(maxLedgerRel,
                std::fabs(r0.ledger[i].Q_in_J - r1.ledger[i].Q_in_J) / denom);
            maxLedgerRel = std::max(maxLedgerRel,
                std::fabs(r0.ledger[i].Q_out_J - r1.ledger[i].Q_out_J) / denom);
        }
        ch.metrics["wrapping_seam_is_single_arc(1=yes)"] = seamOneArc ? 1.0 : 0.0;
        ch.metrics["label_roundtrip_max_err_deg"] = roundTripErr;
        ch.metrics["max_trace_T_diff_K"] = maxTraceDiff;
        ch.metrics["max_ledger_rel_diff"] = maxLedgerRel;
        ch.pass = seamOneArc && roundTripErr < 1e-10 &&
                  maxTraceDiff < 1e-10 && maxLedgerRel < 1e-12;
        ch.detail = "跨0点窄缝识别为一条连续弧；编号平移137.5度后反算回原角度"
                    "误差<1e-10度，两套测温序列最大温差 " + jnum(maxTraceDiff, 3) +
                    " K，逐圈热量账相对差 " + jnum(maxLedgerRel, 3) + "。";
        checks.push_back(ch);
        printCheck(ch);
    }

    // ---------------------------------------------------------------- B.
    // Half-turn orientation swap: the pi-rotated seam run is the same periodic
    // experiment shifted by half a revolution; raw peaks look half a turn
    // early/late, and shift alignment recovers identical sequences.
    {
        Check ch{"B-half-turn", "窄缝方位换180度：原始热峰相差半圈，对齐后一致", false, "", {}};
        SimConfig c0 = orientationConfig(0.0, "coarse");
        SimConfig cPi = orientationConfig(180.0, "coarse");
        c0.cycles = cPi.cycles = 200;
        RunResult r0 = runSimulation(c0);
        RunResult rPi = runSimulation(cPi);

        double maxPeakShiftErr = 0.0, bestShiftDeg = 0.0, bestRms = 0.0, rawRms = 0.0;
        int n = 0;
        for (const auto& p : c0.probes) {
            ProbePeak k0 = stablePeak(r0, p, c0.seam, c0.mount_deg);
            ProbePeak kP = stablePeak(rPi, p, cPi.seam, cPi.mount_deg);
            const double rawShift = norm360(kP.peak_sweep_deg - k0.peak_sweep_deg);
            maxPeakShiftErr = std::max(maxPeakShiftErr, angleErrorDeg(rawShift, 180.0));
            auto t0 = averagedTrace(r0, p.name);
            auto tP = averagedTrace(rPi, p.name);
            auto [sh, rms] = bestShift(t0, tP);
            bestShiftDeg += sh;
            bestRms += rms;
            double se = 0.0;
            for (int k = 0; k < r0.M; ++k) {
                const double d = t0[k] - tP[k];
                se += d * d;
            }
            rawRms += std::sqrt(se / r0.M);
            ++n;
        }
        bestShiftDeg /= n;
        bestRms /= n;
        rawRms /= n;
        ch.metrics["raw_peak_shift_vs_180_max_err_deg"] = maxPeakShiftErr;
        ch.metrics["best_trace_shift_deg"] = bestShiftDeg;
        ch.metrics["aligned_trace_rms_K"] = bestRms;
        ch.metrics["unaligned_trace_rms_K"] = rawRms;
        ch.pass = maxPeakShiftErr < 0.5 && std::fabs(bestShiftDeg - 180.0) < 0.5 &&
                  bestRms < 1e-2;
        ch.detail = "同机位下窄缝方位转180度，4个固定拾点的稳定热峰在原始扫角"
                    "编号上整体移动约180度（最大偏差 " + fnum(maxPeakShiftErr, 3) +
                    " 度，即题述‘早半圈’）；按半圈相位对齐后序列 RMS=" +
                    fnum(bestRms, 3) + " K（未对齐 " + jnum(rawRms, 3) + " K）。";
        checks.push_back(ch);
        printCheck(ch);
    }

    // ---------------------------------------------------------------- C.
    // Per-revolution heat account + reaching periodic steady (requirement 3).
    RunResult rAcc;
    {
        Check ch{"C-ledger", "逐圈热量账闭合且逐圈达到稳定", false, "", {}};
        SimConfig c = makePreset(Preset::Acceptance, "coarse");
        c.name = "verify-ledger";
        rAcc = runSimulation(c);
        double maxClosure = 0.0;
        for (const auto& l : rAcc.ledger) maxClosure = std::max(maxClosure, l.imbalance_rel);
        const int h = c.cycles;
        const double lastDUrel = std::fabs(rAcc.ledger[h - 1].dU_J) /
                                  std::max(rAcc.ledger[h - 1].Q_in_J, 1.0);
        double last8Trap = maxTrapImbalance(rAcc, h - 8, h - 1);
        double allTrap = maxTrapImbalance(rAcc, 0, h - 1);
        // Consecutive cycle boundary storage change must equal the ledger dU.
        double boundaryMismatch = 0.0;
        for (int cidx = 1; cidx < h; ++cidx) {
            const double dUboundary = rAcc.boundary_U_J[cidx + 1] -
                                      rAcc.boundary_U_J[cidx];
            boundaryMismatch = std::max(boundaryMismatch,
                                         std::fabs(dUboundary - rAcc.ledger[cidx].dU_J) /
                                         std::max(rAcc.ledger[cidx].Q_in_J, 1.0));
        }
        ch.metrics["fv_closure_max_rel"] = maxClosure;
        ch.metrics["last_cycle_dU_over_Qin"] = lastDUrel;
        ch.metrics["trap_imbalance_last8_max"] = last8Trap;
        ch.metrics["trap_imbalance_all_cycles_max"] = allTrap;
        ch.metrics["boundary_dU_mismatch_rel"] = boundaryMismatch;
        ch.pass = maxClosure < 1e-7 && lastDUrel < 1e-3 && boundaryMismatch < 1e-12;
        ch.detail = "160圈后末圈储热变化/整圈热输入=" + fnum(lastDUrel, 3) +
                    "（<1e-3，周期稳定）；FV 离散账逐圈闭合最大相对残差 " +
                    fnum(maxClosure, 2) + "；边界储能差分与账内 dU 一致到 " +
                    fnum(boundaryMismatch, 2) + "；全周期独立积分口径最大不平衡 " +
                    fnum(last8Trap > allTrap ? last8Trap : allTrap, 3) + "。";
        checks.push_back(ch);
        printCheck(ch);
    }

    // ---------------------------------------------------------------- D.
    // Source off -> global maximum temperature must not keep rising (req 3).
    {
        Check ch{"D-cooldown", "热源停掉后最高温不继续升", false, "", {}};
        SimConfig c = makePreset(Preset::Cooldown, opt.quick ? "coarse" : "coarse");
        if (opt.quick) { c.theta_cells = 96; c.steps_per_cycle = 192; c.cycles = 40; c.cooldown_cycles = 30; }
        RunResult r = runSimulation(c);
        const int heatSteps = c.cycles * r.M;
        double maxRise = 0.0;
        for (size_t i = static_cast<size_t>(heatSteps) + 1;
             i < r.step_Tmax_K.size(); ++i)
            maxRise = std::max(maxRise, r.step_Tmax_K[i] - r.step_Tmax_K[i - 1]);
        const double Tshut = r.step_Tmax_K[heatSteps - 1];
        const double Tend = r.step_Tmax_K.back();
        ch.metrics["max_stepwise_Tmax_rise_K"] = maxRise;
        ch.metrics["Tmax_at_shutoff_K"] = Tshut;
        ch.metrics["Tmax_after_cooldown_K"] = Tend;
        ch.metrics["cooling_drop_K"] = Tshut - Tend;
        ch.pass = maxRise <= 1e-7 && Tend < Tshut;
        ch.detail = "停热后 " + std::to_string(c.cooldown_cycles) +
                    " 圈（含非线性辐射），全场最高温逐拍最大增量 " + jnum(maxRise, 6) +
                    " K；最高温由 " + jnum(Tshut, 2) + " K 降到 " + jnum(Tend, 2) + " K。";
        checks.push_back(ch);
        printCheck(ch);
    }

    // ---------------------------------------------------------------- E.
    // Uniform material vs independent Fourier steady solution (req 4).
    double uniCoarseErrG1 = 0, uniCoarseErrG2 = 0, uniMediumErrG1 = 0, uniMediumErrG2 = 0;
    {
        Check ch{"E-uniform-fourier", "均匀材料对照：独立Fourier解核对热峰角", false, "", {}};
        SimConfig cC = makePreset(Preset::Uniform, "coarse");
        SimConfig cM = makePreset(Preset::Uniform, "medium");
        if (opt.quick) { cC.theta_cells = 96; cC.steps_per_cycle = 192; cC.cycles = 60; }
        RunResult rC = runSimulation(cC);
        FourierProfile ref = solveFourierUniform(cC);
        double m1c, s1c, m2c, s2c;
        groupPeakStat(rC, "G1", m1c, s1c);
        groupPeakStat(rC, "G2", m2c, s2c);
        uniCoarseErrG1 = angleErrorDeg(m1c, ref.peak_angle_deg);
        uniCoarseErrG2 = angleErrorDeg(m2c, ref.peak_angle_deg);
        ProfileCompare cmp = compareUniformProfiles(rC, ref);
        double m1m = 0, s1m = 0, m2m = 0, s2m = 0;
        if (!opt.quick) {
            RunResult rM = runSimulation(cM);
            groupPeakStat(rM, "G1", m1m, s1m);
            groupPeakStat(rM, "G2", m2m, s2m);
            uniMediumErrG1 = angleErrorDeg(m1m, ref.peak_angle_deg);
            uniMediumErrG2 = angleErrorDeg(m2m, ref.peak_angle_deg);
        }
        ch.metrics["fourier_peak_angle_deg"] = ref.peak_angle_deg;
        ch.metrics["coarse_G1_peak_err_deg"] = uniCoarseErrG1;
        ch.metrics["coarse_G2_peak_err_deg"] = uniCoarseErrG2;
        ch.metrics["medium_G1_peak_err_deg"] = uniMediumErrG1;
        ch.metrics["medium_G2_peak_err_deg"] = uniMediumErrG2;
        ch.metrics["profile_rms_T_K"] = cmp.rms_T_K;
        ch.metrics["profile_max_abs_T_K"] = cmp.max_abs_T_K;
        const double uniCoarseMax = std::max(uniCoarseErrG1, uniCoarseErrG2);
        const double uniMediumMax = std::max(uniMediumErrG1, uniMediumErrG2);
        ch.pass = opt.quick
            ? (uniCoarseMax < 5.0 && cmp.rms_T_K < 0.2)
            : (uniCoarseMax <= 1.0 && cmp.rms_T_K < 0.05 &&
               uniMediumMax < uniCoarseMax);
        ch.detail = "均匀材料稳态实验室剖面的独立Fourier峰角=" + jnum(ref.peak_angle_deg, 3) +
                    "度；粗网格两组偏差 " + jnum(uniCoarseErrG1, 3) + "/" +
                    jnum(uniCoarseErrG2, 3) + " 度，加密后 " +
                    jnum(uniMediumErrG1, 3) + "/" + jnum(uniMediumErrG2, 3) +
                    " 度；剖面RMS差 " + fnum(cmp.rms_T_K, 4) + " K。";
        checks.push_back(ch);
        printCheck(ch);
    }

    // ---------------------------------------------------------------- F.
    // Prescribed two-group gate + refinement convergence (requirement 5).
    {
        Check ch{"F-prescribed-gate", "两组规定测点：峰角<=1度、逐圈不平衡<1e-3、细化下降",
                 false, "", {}};
        double t1c, t2c, s1c, s2c;
        groupPeakStat(rAcc, "G1", t1c, s1c);
        groupPeakStat(rAcc, "G2", t2c, s2c);
        const double crossGroup = angleErrorDeg(t1c, t2c);
        const int accCycles = rAcc.cfg.cycles;
        // Strict per-cycle imbalance: the worst cycle over the whole run.
        const double qC = maxTrapImbalance(rAcc, 0, accCycles - 1);

        double e1c = 0, e2c = 0, e1m = 0, e2m = 0, qM = 0;
        double t1m = 0, t2m = 0, s1m = 0, s2m = 0;
        if (!opt.quick) {
            SimConfig cM = makePreset(Preset::Acceptance, "medium");
            RunResult rM = runSimulation(cM);
            SimConfig cF = makePreset(Preset::Acceptance, "fine");
            RunResult rF = runSimulation(cF);
            double t1f, t2f, s1f, s2f;
            groupPeakStat(rM, "G1", t1m, s1m);
            groupPeakStat(rM, "G2", t2m, s2m);
            groupPeakStat(rF, "G1", t1f, s1f);
            groupPeakStat(rF, "G2", t2f, s2f);
            e1c = angleErrorDeg(t1c, t1f);
            e2c = angleErrorDeg(t2c, t2f);
            e1m = angleErrorDeg(t1m, t1f);
            e2m = angleErrorDeg(t2m, t2f);
            qM = maxTrapImbalance(rM, 0, cM.cycles - 1);
            ch.metrics["refine_G1_peak_err_coarse_deg"] = e1c;
            ch.metrics["refine_G2_peak_err_coarse_deg"] = e2c;
            ch.metrics["refine_G1_peak_err_medium_deg"] = e1m;
            ch.metrics["refine_G2_peak_err_medium_deg"] = e2m;
            ch.metrics["q_imbalance_coarse"] = qC;
            ch.metrics["q_imbalance_medium"] = qM;
            ch.metrics["q_imbalance_decrease_ratio"] = qC > 0 ? qM / qC : 0.0;
            ch.pass = std::max(e1c, e2c) <= 1.0 &&
                      crossGroup <= 1.0 &&
                      qC < 1e-3 &&
                      e1m < e1c && e2m < e2c && qM < qC;
            ch.detail = "以N=" + std::to_string(cF.theta_cells) + "/M=" +
                         std::to_string(cF.steps_per_cycle) + "为收敛参考：粗(N=" +
                         std::to_string(rAcc.cfg.theta_cells) + "/M=" +
                         std::to_string(rAcc.cfg.steps_per_cycle) +
                         ")两组峰角偏差 " + jnum(e1c, 3) + "/" + jnum(e2c, 3) +
                         " 度，两组互差 " + jnum(crossGroup, 3) +
                         " 度；加密一次(N=" + std::to_string(cM.theta_cells) + "/M=" +
                         std::to_string(cM.steps_per_cycle) + ")后 " + jnum(e1m, 3) + "/" +
                         jnum(e2m, 3) + " 度，均下降。"
                         "逐圈热量不平衡(独立积分口径, 取全部圈最大值) 粗 " + fnum(qC, 3) +
                         "、加密 " + fnum(qM, 3) + "（阈值1e-3），同样下降。";
        } else {
            ch.metrics["cross_group_peak_deg"] = crossGroup;
            ch.metrics["q_imbalance_coarse"] = qC;
            ch.pass = crossGroup <= 1.0 && qC < 1e-3;
            ch.detail = "quick 模式：两组互差 " + jnum(crossGroup, 3) +
                        " 度，热量不平衡 " + fnum(qC, 3) + "；完整收敛表请运行不带 --quick 的 verify。";
        }
        ch.metrics["G1_group_peak_deg"] = t1c;
        ch.metrics["G2_group_peak_deg"] = t2c;
        ch.metrics["cross_group_peak_deg"] = crossGroup;
        checks.push_back(ch);
        printCheck(ch);
    }

    // ------------------------------------------------------------- report
    writeReportJson(outDir + "/verify_report.json", checks, opt);

    bool allPass = true;
    for (const auto& ch : checks) allPass &= ch.pass;
    std::cout << "------------------------------------------------------------\n";
    std::cout << "report written: " << outDir << "/verify_report.json\n";
    if (allPass) {
        std::cout << "VERIFY RESULT: ALL CHECKS PASSED\n";
        return 0;
    }
    std::cout << "VERIFY RESULT: SOME CHECKS FAILED\n";
    return 1;
}

int runEquivalence(const std::string& configA, const std::string& configB,
                   const std::string& outDir) {
    std::filesystem::create_directories(outDir);
    SimConfig a = loadConfig(configA);
    SimConfig b = loadConfig(configB);
    std::cout << "==> equivalence: " << configA << "  vs  " << configB << "\n";
    RunResult ra = runSimulation(a);
    RunResult rb = runSimulation(b);

    double maxTraceDiff = 0.0;
    for (const auto& p : a.probes) {
        auto itA = ra.traces.find(p.name);
        auto itB = rb.traces.find(p.name);
        if (itA == ra.traces.end() || itB == rb.traces.end()) {
            std::cerr << "probe " << p.name << " missing in one run\n";
            return 1;
        }
        const auto& va = itA->second;
        const auto& vb = itB->second;
        if (va.size() != vb.size()) {
            std::cerr << "trace length mismatch for " << p.name << "\n";
            return 1;
        }
        for (size_t i = 0; i < va.size(); ++i)
            maxTraceDiff = std::max(maxTraceDiff, std::fabs(va[i].T_K - vb[i].T_K));
    }
    double maxLedgerRel = 0.0;
    const size_t n = std::min(ra.ledger.size(), rb.ledger.size());
    for (size_t i = 0; i < n; ++i) {
        const double denom = std::max(std::fabs(ra.ledger[i].Q_in_J), 1.0);
        maxLedgerRel = std::max(maxLedgerRel,
            std::fabs(ra.ledger[i].Q_in_J - rb.ledger[i].Q_in_J) / denom);
        maxLedgerRel = std::max(maxLedgerRel,
            std::fabs(ra.ledger[i].Q_out_J - rb.ledger[i].Q_out_J) / denom);
    }
    std::cout << "    max trace T difference : " << maxTraceDiff << " K\n";
    std::cout << "    max ledger rel diff    : " << maxLedgerRel << "\n";

    std::ostringstream j;
    j << "{\n  \"config_a\": \"" << jsonEscape(configA) << "\",\n"
      << "  \"config_b\": \"" << jsonEscape(configB) << "\",\n"
      << "  \"max_trace_T_diff_K\": " << jnum(maxTraceDiff, 12) << ",\n"
      << "  \"max_ledger_rel_diff\": " << jnum(maxLedgerRel, 12) << ",\n"
      << "  \"pass\": " << (maxTraceDiff < 1e-8 && maxLedgerRel < 1e-10 ? "true" : "false")
      << "\n}\n";
    std::ofstream f(outDir + "/equivalence_report.json");
    f << j.str();
    const bool ok = maxTraceDiff < 1e-8 && maxLedgerRel < 1e-10;
    std::cout << (ok ? "EQUIVALENCE RESULT: PASSED\n" : "EQUIVALENCE RESULT: FAILED\n");
    return ok ? 0 : 1;
}

}  // namespace thermal
