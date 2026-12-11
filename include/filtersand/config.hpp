// Column configuration: layered sand properties, inlet schedule and output
// requests.  All quantities are in a consistent unit system chosen by the
// caller (SI is recommended: m, m^2, m^3/s, s, kg/m^3, mass/m^3 ...).
#pragma once

#include <stdexcept>
#include <string>
#include <vector>

#include "filtersand/json.hpp"

namespace fs {

class ConfigError : public std::runtime_error {
public:
    explicit ConfigError(const std::string& what) : std::runtime_error(what) {}
};

enum class IsothermType { Linear, Langmuir };

// Equilibrium sorbed concentration q = K(c) per unit solid mass.
struct Isotherm {
    IsothermType type = IsothermType::Linear;
    double kd = 0.0;    // linear partition coefficient [volume/mass]
    double qmax = 0.0;  // Langmuir saturation [mass/mass]
    double b = 0.0;     // Langmuir affinity [volume/mass]

    double value(double c) const;
    double derivative(double c) const;
    bool isZero() const;
};

struct LayerConfig {
    std::string name;
    double length = 0.0;             // [m]
    int cells = 0;                   // number of finite volumes
    double area = 0.0;               // [m^2]
    double porosity = 0.0;           // mobile water fraction (0,1]
    double bulk_density = 0.0;       // [mass of solid / m^3 of bed]
    double dispersivity = 0.0;       // [m], mechanical dispersion = alpha * |u|
    double molecular_diffusivity = 0.0;  // [m^2/s]
    Isotherm fast;                   // instantaneous equilibrium site
    Isotherm slow;                   // rate-limited site
    double slow_rate = 0.0;          // first-order approach rate [1/s]
    double initial_water = 0.0;      // optional per-layer initial concentration
    bool has_initial_water = false;
    double initial_slow = 0.0;       // optional per-layer initial sorbed amount
    bool has_initial_slow = false;
};

struct SchedulePoint {
    double time = 0.0;
    double flow = 0.0;                 // volumetric flow rate [m^3/s], >= 0
    double inlet_concentration = 0.0;  // feed concentration, >= 0
};

struct OutputConfig {
    int count = 0;                    // uniform series count, 0 = use times
    std::vector<double> times;        // explicit output times
    std::vector<double> profile_times;  // times at which full profiles are emitted
};

struct Config {
    double end_time = 0.0;
    double max_step = 0.0;      // 0 = unlimited
    double cfl = 1.0;           // advective Courant target
    double diffusion_cfl = 5.0; // max dt * D / dx^2 target (implicit, accuracy)
    double time_tolerance = 1e-4;  // step-doubling relative error target
    double max_step_growth = 4.0;  // maximum step growth per accepted step
    bool adaptive_time = true;     // step-doubling time-step control
    int spatial_order = 2;         // 1 = first-order upwind, 2 = MUSCL limited
    int newton_max_iterations = 40;
    double newton_relative_tolerance = 1e-12;
    bool verbose = false;
    std::vector<LayerConfig> layers;
    std::vector<SchedulePoint> schedule;
    OutputConfig output;
};

Config parseConfig(const Json& root);
Config loadConfigFile(const std::string& path);

// Human-readable summary of the discretisation (cells, time step estimate).
struct DiscretisationSummary {
    int cells = 0;
    double min_spacing = 0.0;
    double total_length = 0.0;
};
DiscretisationSummary summarize(const Config& config);

// Smallest advective Courant time step implied by the schedule's peak flow
// (infinity if the column never flows).
double minimumAdvectiveStep(const Config& config);

}  // namespace fs
