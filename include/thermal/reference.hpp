#pragma once

#include "thermal/config.hpp"
#include "thermal/solver.hpp"
#include <vector>

namespace thermal {

struct FourierProfile {
    std::vector<double> theta_deg;  // dense lab-angle grid [0,360)
    std::vector<double> T_K;        // analytic periodic steady temperature
    double peak_angle_deg = 0.0;
    double peak_T_K = 0.0;
};

/// Independent reference for the UNIFORM-material rig: stationary lab-frame
/// advection-diffusion equation with a localised belt source and linear loss,
/// solved by a truncated Fourier series.  Only valid for a single material,
/// linearised loss (emissivity == 0) and a tophat belt.
FourierProfile solveFourierUniform(const SimConfig& cfg,
                                   int n_max = 600, int grid_points = 4000);

/// Peak angle / temperature of the solver's final field expressed in the lab
/// frame (used to cross-check the Fourier reference).
struct FieldPeak {
    double angle_deg = 0.0;
    double T_K = 0.0;
};
FieldPeak solverLabFieldPeak(const RunResult& res);

/// RMS and maximum temperature difference between the solver's final lab
/// profile and the Fourier profile on the Fourier grid (same angles).
struct ProfileCompare {
    double max_abs_T_K = 0.0;
    double rms_T_K = 0.0;
    double peak_angle_err_deg = 0.0;
    double peak_T_rel_err = 0.0;
};
ProfileCompare compareUniformProfiles(const RunResult& res,
                                      const FourierProfile& ref);

}  // namespace thermal
