#pragma once

#include "thermal/config.hpp"
#include <vector>
#include <string>
#include <map>

namespace thermal {

struct CycleLedger {
    int cycle = 0;            // 0-based revolution index
    bool heated = true;       // false for cooldown revolutions (belt off)
    double Q_in_J = 0.0;      // belt energy delivered this revolution (FV account)
    double Q_out_J = 0.0;     // energy lost through all surfaces
    double U_start_J = 0.0;   // stored internal energy at cycle start
    double U_end_J = 0.0;
    double dU_J = 0.0;        // U_end - U_start
    double closure_J = 0.0;  // Q_in - Q_out - dU (should be ~0)
    double imbalance_rel = 0.0;// |closure| / max(Q_in, 1 J)
    double Tmax_K = 0.0;
    double Tmin_K = 0.0;
};

struct TraceSample {
    int cycle = 0;
    int step = 0;                 // step within cycle [0, M)
    double t_s = 0.0;
    double sweep_deg = 0.0;       // end-of-step rotation angle on circle (0,360]
    double table_coord_deg = 0.0; // table angle currently sampled by the probe
    double T_K = 0.0;
};

struct ProbePeak {
    std::string probe;
    std::string group;
    int cycle = -1;               // cycle the peak was measured on (-1 = averaged)
    double peak_sweep_deg = 0.0;  // peak position in sweep-angle numbering
    double peak_table_coord_deg = 0.0; // table coordinate of the sampled point
    double peak_event_lab_deg = 0.0;   // recovered lab angle of the peak event
    double peak_offset_from_seam_deg = 0.0; // q = peak_sweep - seam passage
    double T_peak_K = 0.0;
    double T_mean_K = 0.0;
};

struct RunResult {
    SimConfig cfg;
    int N = 0;
    int M = 0;
    std::vector<double> T;                 // final cell temperatures [N]
    std::vector<CycleLedger> ledger;
    std::map<std::string, std::vector<TraceSample>> traces;
    // Per-step diagnostic series (one entry per solved step):
    std::vector<double> step_rate_in_W;     // total belt power applied
    std::vector<double> step_rate_out_W;    // total boundary loss power
    std::vector<double> step_Tmax_K;
    std::vector<double> boundary_U_J;       // U at every cycle boundary
    std::vector<double> cycle_Tmax_K;        // max T observed in each cycle
    bool stopped_early = false;
    int completed_cycles = 0;
};

/// Run the full transient (heated cycles + optional cooldown).
RunResult runSimulation(const SimConfig& cfg);

/// Sample the periodic cell-centred temperature field at a table angle [deg].
double sampleFieldPeriodic(const std::vector<double>& T, int N,
                           double delta_a_rad, double angle_deg);

/// Extract the stable-cycle peak of a probe: average the last
/// `stable_cycles` heated cycles phase-aligned, then parabolic sub-sample.
ProbePeak stablePeak(const RunResult& res, const ProbeSpec& probe,
                     const SeamSpec& seam, double mount_deg);

/// Peak of a single cycle's trace (circular parabolic interpolation).
ProbePeak cyclePeak(const RunResult& res, const ProbeSpec& probe, int cycle,
                    const SeamSpec& seam, double mount_deg);

/// Relative closure imbalance of a ledger row.
double ledgerImbalance(const CycleLedger& l);

}  // namespace thermal
