// Finite-volume solver for one-dimensional transport of a sorbing dye through a
// layered sand column.
//
// Model
// -----
// For every control volume the mass balance is
//
//   d/dt [ A dx ( phi c + rho_b q_fast(c) + rho_b q_slow ) ]
//       = Q (c_up - c) + G_up (c_up - c) - G_down (c - c_down)
//
// with Q the volumetric flow rate, A the cross-sectional area, phi the mobile
// porosity, rho_b the bulk density, G the face conductance for Fickian
// dispersion/diffusion (G = 0 when the coefficient vanishes), and
//
//   q_fast = isotherm evaluated at the local concentration (instantaneous),
//   dq_slow/dt = k (q_slow_eq(c) - q_slow)                     (rate limited).
//
// The rate-limited site is integrated with the integrating factor of the
// locally linearised two-site exchange,
//
//   lambda = k (1 + rho_b K'_slow / (phi + rho_b K'_fast)),
//   q_slow^{n+1} = e^{-lambda h} q_slow^n + (1 - e^{-lambda h}) q_slow_eq(c^{n+1}),
//
// which is exact for linear isotherms and remains stable and non-negative for
// rates spanning many orders of magnitude.  The remaining implicit (backward
// Euler) step is solved with a positivity-preserving Newton iteration on a
// tridiagonal Jacobian.  A step-doubling controller adapts the time step, so
// long quiescent periods (overnight shutdowns) use large steps while abrupt
// flow changes are resolved at the advective time scale.
//
// Every face flux is accumulated, so the discrete inventory, the cumulative
// inlet/outlet masses and the mass crossing every layer interface satisfy the
// balance identity exactly (up to the nonlinear solve tolerance).
#pragma once

#include <cstddef>
#include <functional>
#include <vector>

#include "filtersand/config.hpp"

namespace fs {

struct LayerInventory {
    double water = 0.0;  // dissolved mass [mass]
    double fast = 0.0;   // instantaneous sorbed mass [mass]
    double slow = 0.0;   // rate-limited sorbed mass [mass]
    double total() const { return water + fast + slow; }
};

struct Snapshot {
    double time = 0.0;
    double effluent_concentration = 0.0;  // concentration at the outlet cell
    double outlet_mass_rate = 0.0;        // actual advective mass flow [mass/s]
    double flow = 0.0;
    double cumulative_in = 0.0;   // mass admitted through the inlet
    double cumulative_out = 0.0;  // mass leaving through the outlet
    double inlet_volume = 0.0;    // cumulative admitted water volume
    double outlet_volume = 0.0;   // cumulative produced water volume
    double total_water = 0.0;
    double total_fast = 0.0;
    double total_slow = 0.0;
    double total_mass = 0.0;
    double balance_error = 0.0;  // relative inventory/flow discrepancy
    std::vector<LayerInventory> layers;
    // Mass that has crossed each layer interface since t=0: index 0 is the
    // inlet plane, index k (1..n-1) the boundary between layer k-1 and k, and
    // index n the outlet.  Successive differences give the net accumulation of
    // every layer.
    std::vector<double> interface_cumulative;
    // Optional profiles, only filled for snapshots requested via profile_times
    // or delivered to a profile callback.
    bool has_profiles = false;
    std::vector<double> x;
    std::vector<double> water_concentration;
    std::vector<double> fast_sorbed;
    std::vector<double> slow_sorbed;
};

struct RunStats {
    long long steps = 0;
    long long rejected_steps = 0;
    long long newton_iterations = 0;
    long long newton_failures = 0;
    double min_concentration = 0.0;
    double min_slow_sorbed = 0.0;
    double max_balance_error = 0.0;
    double min_time_step = 0.0;
    double max_time_step = 0.0;
    double min_relative_time_error = 0.0;
    double max_relative_time_error = 0.0;
};

// Callbacks let a caller stream data that must not be retained in memory.
using SnapshotCallback = std::function<void(const Snapshot&)>;
using ProfileCallback = std::function<void(const Snapshot&)>;

class ColumnSolver {
public:
    explicit ColumnSolver(const Config& config);
    ~ColumnSolver();

    ColumnSolver(const ColumnSolver&) = delete;
    ColumnSolver& operator=(const ColumnSolver&) = delete;

    // Called for every output time.  The snapshot is fully populated (layer
    // inventories and interface masses) but carries no profiles.
    void setSnapshotCallback(SnapshotCallback callback);
    // Called for every output time with the full spatial profiles attached.
    // Intended for streaming the spatially resolved output to disk; the solver
    // does not retain these profiles.
    void setProfileCallback(ProfileCallback callback);

    // Advance the simulation to config.end_time.  Repeated construction with
    // the same configuration reproduces the same results bit for bit.
    void run();

    const std::vector<Snapshot>& snapshots() const noexcept;
    const RunStats& stats() const noexcept;
    const Config& config() const noexcept;

    int cells() const noexcept;
    double initialMass() const noexcept;
    double currentMass() const noexcept;
    double massScale() const noexcept;
    double balanceError() const noexcept;
    // Bytes occupied by the persistent solver state and workspace (not
    // counting retained snapshots).
    std::size_t workspaceBytes() const noexcept;

private:
    struct Impl;
    Impl* impl_;
};

// Characteristic molecular diffusion time L^2/D of the least diffusive layer
// (infinity when no molecular diffusion is configured).
double diffusionTime(const Config& config);

}  // namespace fs
