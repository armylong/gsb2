#include "thermal/solver.hpp"
#include "thermal/angle.hpp"
#include "thermal/cyclic.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <iostream>
#include <stdexcept>

namespace thermal {

// The periodic tridiagonal BE system is solved by the direct O(N) solver in
// thermal/cyclic.hpp (also unit-tested against a dense Gaussian oracle).

double sampleFieldPeriodic(const std::vector<double>& T, int N,
                           double delta_a_rad, double angle_deg) {
    const double a = norm2pi(deg2rad(norm360(angle_deg)));
    // Cell centres sit at (j + 0.5) * da.  Locate the surrounding centres.
    const double pos = a / delta_a_rad - 0.5;  // index coordinate of angle a
    int j0 = static_cast<int>(std::floor(pos));
    double frac = pos - j0;
    if (j0 < 0) { j0 += N; }
    j0 %= N;
    const int j1 = (j0 + 1) % N;
    return T[j0] * (1.0 - frac) + T[j1] * frac;
}

namespace {

constexpr double SIGMA_SB = 5.670374419e-8;

/// Integral of the belt shape over the cell interval [l,r] (radians), with
/// the belt arc centred at cb (radians, any real) and half-width hw.
double beltCellIntegral(double l, double r, double cb, double hw,
                        const std::string& shape) {
    double total = 0.0;
    for (int k = -1; k <= 1; ++k) {
        const double center = cb + k * TWO_PI;
        const double bl = center - hw;
        const double br = center + hw;
        const double lo = std::max(l, bl);
        const double hi = std::min(r, br);
        if (hi <= lo) continue;
        if (shape == "cosine") {
            auto antideriv = [&](double x) {
                const double d = x - center;
                return 0.5 * d + hw / (2.0 * PI) * std::sin(PI * d / hw);
            };
            total += antideriv(hi) - antideriv(lo);
        } else {
            total += hi - lo;  // tophat: shape == 1
        }
    }
    return total;
}

}  // namespace

RunResult runSimulation(const SimConfig& cfg_in) {
    SimConfig cfg = cfg_in;
    prepareConfig(cfg);

    const int N = cfg.theta_cells;
    const int M = cfg.steps_per_cycle;
    if (N < 4 || M < 4) throw std::runtime_error("need theta_cells>=4 and steps_per_cycle>=4");

    const double da = TWO_PI / N;          // angular cell width [rad]
    const double dR = TWO_PI / M;          // rotation advance per step [rad]
    const double dt = cfg.period_s / M;    // time step [s]
    const double logRatio = std::log(cfg.r_out_m / cfg.r_in_m);
    const double Vcell = 0.5 * (cfg.r_out_m * cfg.r_out_m -
                                cfg.r_in_m * cfg.r_in_m) * cfg.thickness_m * da;
    const double A_loss_cell = da * ((cfg.r_out_m * cfg.r_out_m -
                                      cfg.r_in_m * cfg.r_in_m) +
                                     cfg.thickness_m * (cfg.r_in_m + cfg.r_out_m));
    const double A_source_per_rad = (cfg.belt.surface == "top")
        ? 0.5 * (cfg.r_out_m * cfg.r_out_m - cfg.r_in_m * cfg.r_in_m)
        : cfg.r_out_m * cfg.thickness_m;

    // Per-cell heat capacity and loss conductance.
    std::vector<double> Ccap(N), Gloss(N);
    for (int j = 0; j < N; ++j) {
        const MaterialProps& m = cfg.cellMaterial(j);
        Ccap[j] = m.rho * m.cp * Vcell;
        Gloss[j] = cfg.loss.h_conv * A_loss_cell;
    }

    // Face conductances g[f] between cell f and cell (f+1)%N.
    std::vector<double> g(N);
    for (int f = 0; f < N; ++f) {
        const int j1 = (f + 1) % N;
        const MaterialProps& ma = cfg.cellMaterial(f);
        const MaterialProps& mb = cfg.cellMaterial(j1);
        const double kh = 2.0 * ma.k * mb.k / (ma.k + mb.k);
        double Rcond = da / (kh * cfg.thickness_m * logRatio);  // K/W
        double Rc = 0.0;
        if (cfg.material_index[f] != cfg.material_index[j1]) {
            Rc = cfg.interface_resistance;
            if (cfg.seam.enabled) {
                const int seamIdx = [&] {
                    for (size_t i = 0; i < cfg.materials.size(); ++i)
                        if (cfg.materials[i].name == cfg.seam.material) return (int)i;
                    return -1;
                }();
                const bool bordersSeam =
                    cfg.material_index[f] == seamIdx ||
                    cfg.material_index[j1] == seamIdx;
                if (bordersSeam && cfg.seam.contact_resistance > 0.0)
                    Rc = cfg.seam.contact_resistance;
            }
            if (Rc > 0.0) Rc /= cfg.thickness_m * (cfg.r_out_m - cfg.r_in_m);  // R''/A_face
        }
        g[f] = 1.0 / (Rcond + Rc);
    }

    const double beltCenter0 = deg2rad(cfg.belt.center_deg);
    const double mountRad = deg2rad(cfg.mount_deg);
    const double beltHW = deg2rad(cfg.belt.half_width_deg);
    const double q0 = cfg.belt.flux_w_m2;
    const bool nonlinearRad = cfg.loss.emissivity > 0.0;
    const double Ta = cfg.loss.t_ambient_K;

    RunResult res;
    res.cfg = cfg;
    res.N = N;
    res.M = M;
    res.T.assign(N, cfg.t_init_K);
    for (const auto& p : cfg.probes) res.traces[p.name];  // create empty vectors

    auto totalU = [&](const std::vector<double>& T) {
        double U = 0.0;
        for (int j = 0; j < N; ++j) U += Ccap[j] * T[j];
        return U;
    };

    res.boundary_U_J.push_back(totalU(res.T));

    const int heatedCycles = cfg.cycles;
    const int cooldownCycles = cfg.cooldown_cycles;
    const int totalCycles = heatedCycles + cooldownCycles;
    int traceWindow = cfg.trace_cycles == -1
        ? heatedCycles
        : (cfg.trace_cycles > 0 ? cfg.trace_cycles : cfg.stable_cycles);
    traceWindow = std::max(1, std::min(traceWindow, heatedCycles));
    int completed = 0;

    std::vector<double> A(N), B(N), Cc(N), R(N), Tnew(N), Tg(N), qj(N, 0.0);

    for (int cyc = 0; cyc < totalCycles; ++cyc) {
        const bool heated = cyc < heatedCycles;
        CycleLedger led;
        led.cycle = cyc;
        led.heated = heated;
        led.U_start_J = res.boundary_U_J.back();
        double Qin = 0.0, Qout = 0.0;
        double tmaxCycle = -1e300, tminCycle = 1e300;

        for (int k = 0; k < M; ++k) {
            const int globalStep = cyc * M + k;
            // Mid-step rotation phase (source evaluated at the step centre).
            const double Rm = (globalStep + 0.5) * dR;
            const double cb = norm2pi(beltCenter0 - mountRad - Rm);

            std::fill(qj.begin(), qj.end(), 0.0);
            double rateIn = 0.0;
            if (heated && q0 != 0.0) {
                for (int j = 0; j < N; ++j) {
                    const double l = j * da, r = (j + 1) * da;
                    const double integ = beltCellIntegral(l, r, cb, beltHW, cfg.belt.shape);
                    qj[j] = q0 * A_source_per_rad * integ;
                    rateIn += qj[j];
                }
            }

            // Build the backward-Euler cyclic system.  Radiation, if enabled,
            // uses a frozen secant coefficient iterated to consistency.
            Tg = res.T;
            double rateOut = 0.0;
            for (int iter = 0; iter < 25; ++iter) {
                for (int j = 0; j < N; ++j) {
                    const double gL = g[(j - 1 + N) % N];  // face j-1/2
                    const double gR = g[j];                // face j+1/2
                    double Gj = Gloss[j];
                    if (nonlinearRad) {
                        const double tg = Tg[j];
                        const double hRad = cfg.loss.emissivity * SIGMA_SB *
                                            (tg * tg + Ta * Ta) * (tg + Ta);
                        Gj += hRad * A_loss_cell;
                    }
                    A[j] = -gL;
                    Cc[j] = -gR;
                    B[j] = Ccap[j] / dt + gL + gR + Gj;
                    R[j] = (Ccap[j] / dt) * res.T[j] + Gj * Ta + qj[j];
                }
                solveCyclicTridiagonal(A, B, Cc, R, Tnew);

                if (!nonlinearRad) { Tg = Tnew; break; }
                double maxChg = 0.0;
                for (int j = 0; j < N; ++j) maxChg = std::max(maxChg, std::fabs(Tnew[j] - Tg[j]));
                Tg = Tnew;
                if (maxChg < 1e-11) break;
            }
            res.T.swap(Tnew);

            // Actual boundary loss rate at the new state.
            rateOut = 0.0;
            for (int j = 0; j < N; ++j) {
                double p = cfg.loss.h_conv * A_loss_cell * (res.T[j] - Ta);
                if (nonlinearRad)
                    p += A_loss_cell * cfg.loss.emissivity * SIGMA_SB *
                         (std::pow(res.T[j], 4.0) - std::pow(Ta, 4.0));
                rateOut += p;
            }

            Qin += dt * rateIn;
            Qout += dt * rateOut;
            res.step_rate_in_W.push_back(rateIn);
            res.step_rate_out_W.push_back(rateOut);

            double tmax = res.T[0], tmin = res.T[0];
            for (int j = 1; j < N; ++j) {
                tmax = std::max(tmax, res.T[j]);
                tmin = std::min(tmin, res.T[j]);
            }
            tmaxCycle = std::max(tmaxCycle, tmax);
            tminCycle = std::min(tminCycle, tmin);
            res.step_Tmax_K.push_back(tmax);

            // Probe samples at the end-of-step rotation angle.  Only the
            // final traceWindow heated revolutions are retained (set
            // trace_cycles = -1 for the full history).
            if (cyc < heatedCycles && cyc >= heatedCycles - traceWindow) {
                const double sweepDeg = (k + 1) * 360.0 / M;  // (0,360]
                const double tNow = (globalStep + 1) * dt;
                for (const auto& p : cfg.probes) {
                    double tableCoord;
                    if (p.frame == "table") {
                        tableCoord = norm360(p.angle_deg);
                    } else {
                        tableCoord = norm360(p.angle_deg - cfg.mount_deg - sweepDeg);
                    }
                    const double Tp = sampleFieldPeriodic(res.T, N, da, tableCoord);
                    res.traces[p.name].push_back(
                        TraceSample{cyc, k, tNow, sweepDeg, tableCoord, Tp});
                }
            }
        }

        const double Uend = totalU(res.T);
        led.Q_in_J = Qin;
        led.Q_out_J = Qout;
        led.U_end_J = Uend;
        led.dU_J = Uend - led.U_start_J;
        led.closure_J = Qin - Qout - led.dU_J;
        led.imbalance_rel = std::fabs(led.closure_J) / std::max(Qin, 1.0);
        led.Tmax_K = tmaxCycle;
        led.Tmin_K = tminCycle;
        res.ledger.push_back(led);
        res.boundary_U_J.push_back(Uend);
        res.cycle_Tmax_K.push_back(tmaxCycle);
        ++completed;
    }

    res.completed_cycles = completed;
    return res;
}

double ledgerImbalance(const CycleLedger& l) {
    return std::fabs(l.closure_J) / std::max(l.Q_in_J, 1.0);
}

namespace {

ProbePeak peakFromSamples(const RunResult& res, const ProbeSpec& probe,
                          const std::vector<const TraceSample*>& samples,
                          int cycle_for_tag, const SeamSpec& seam, double mount) {
    const int M = res.M;
    std::vector<double> y(M);
    for (int k = 0; k < M; ++k) y[k] = samples[k]->T_K;
    int imax = 0;
    for (int k = 1; k < M; ++k) if (y[k] > y[imax]) imax = k;
    const double delta = parabolicPeakOffsetSamples(y.data(), M, imax);
    const double stepDeg = 360.0 / M;
    const double peakSweep = norm360((imax + 1 + delta) * stepDeg);

    ProbePeak pk;
    pk.probe = probe.name;
    pk.group = probe.group;
    pk.cycle = cycle_for_tag;
    pk.peak_sweep_deg = peakSweep;
    pk.T_peak_K = y[imax];
    double sum = 0.0;
    for (double v : y) sum += v;
    pk.T_mean_K = sum / M;
    if (probe.frame == "table") {
        pk.peak_table_coord_deg = norm360(probe.angle_deg);
        pk.peak_event_lab_deg = norm360(probe.angle_deg + mount + peakSweep);
    } else {
        pk.peak_table_coord_deg = norm360(probe.angle_deg - mount - peakSweep);
        pk.peak_event_lab_deg = norm360(probe.angle_deg);
    }
    if (seam.enabled) {
        const double pass = norm360(probe.angle_deg - mount - seam.center_deg);
        pk.peak_offset_from_seam_deg = shortestDeltaDeg(peakSweep, pass);
    }
    return pk;
}

}  // namespace

ProbePeak cyclePeak(const RunResult& res, const ProbeSpec& probe, int cycle,
                    const SeamSpec& seam, double mount_deg) {
    const auto& all = res.traces.at(probe.name);
    const int M = res.M;
    std::vector<const TraceSample*> samples;
    samples.reserve(M);
    for (const auto& s : all)
        if (s.cycle == cycle) samples.push_back(&s);
    if (static_cast<int>(samples.size()) != M) {
        // Requested cycle was outside the retained window: use the newest.
        samples.clear();
        for (int k = 0; k < M; ++k)
            samples.push_back(&all[all.size() - static_cast<size_t>(M) + k]);
    }
    return peakFromSamples(res, probe, samples, cycle, seam, mount_deg);
}

ProbePeak stablePeak(const RunResult& res, const ProbeSpec& probe,
                     const SeamSpec& seam, double mount_deg) {
    const int M = res.M;
    const auto& all = res.traces.at(probe.name);
    const int nStored = static_cast<int>(all.size() / M);
    if (nStored <= 0) throw std::runtime_error("no probe trace recorded");
    // Average the last min(stable_cycles, stored cycles) retained revolutions,
    // phase-aligned by step index k.
    int use = std::min(res.cfg.stable_cycles, nStored);
    const int firstBlock = nStored - use;
    std::vector<double> avg(M, 0.0);
    for (int c = firstBlock; c < nStored; ++c)
        for (int k = 0; k < M; ++k)
            avg[k] += all[static_cast<size_t>(c) * M + k].T_K / use;
    int imax = 0;
    for (int k = 1; k < M; ++k) if (avg[k] > avg[imax]) imax = k;
    const double delta = parabolicPeakOffsetSamples(avg.data(), M, imax);
    const double stepDeg = 360.0 / M;
    const double peakSweep = norm360((imax + 1 + delta) * stepDeg);

    ProbePeak pk;
    pk.probe = probe.name;
    pk.group = probe.group;
    pk.cycle = -1;
    pk.peak_sweep_deg = peakSweep;
    pk.T_peak_K = avg[imax];
    double sum = 0.0;
    for (double v : avg) sum += v;
    pk.T_mean_K = sum / M;
    if (probe.frame == "table") {
        pk.peak_table_coord_deg = norm360(probe.angle_deg);
        pk.peak_event_lab_deg = norm360(probe.angle_deg + mount_deg + peakSweep);
    } else {
        pk.peak_table_coord_deg = norm360(probe.angle_deg - mount_deg - peakSweep);
        pk.peak_event_lab_deg = norm360(probe.angle_deg);
    }
    if (seam.enabled) {
        const double pass = norm360(probe.angle_deg - mount_deg - seam.center_deg);
        pk.peak_offset_from_seam_deg = shortestDeltaDeg(peakSweep, pass);
    }
    return pk;
}

}  // namespace thermal
