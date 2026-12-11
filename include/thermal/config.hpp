#pragma once

#include <string>
#include <vector>
#include <map>
#include <optional>

namespace thermal {

// ---------------------------------------------------------------------------
// Configuration data model.  All angles are degrees on [0,360) unless the name
// says rad.  The computational coordinate is the table-attached angle `a`
// (the encoder/table angle numbering); the heater and the lab-fixed pickup
// probes live in the lab frame and are related by mount + rotation.
// ---------------------------------------------------------------------------

struct MaterialProps {
    std::string name = "A";
    double rho = 3100.0;   // kg/m^3
    double cp = 760.0;     // J/(kg K)
    double k = 2.6;        // W/(m K)
};

struct Region {
    double start_deg = 0.0;
    double end_deg = 360.0;   // interval [start,end) increasing; start>end wraps
    std::string material = "A";
};

struct SeamSpec {
    bool enabled = false;
    double center_deg = 0.0;   // may sit at/across the angle origin
    double width_deg = 6.0;    // full angular width of the narrow joint strip
    std::string material = "seam";
    double contact_resistance = 0.0;  // extra interface R'' [m^2 K/W] at strip edges
};

struct ProbeSpec {
    std::string name;
    double angle_deg = 0.0;
    std::string frame = "lab";  // "lab": fixed pickup; "table": attached point
    std::string group;          // prescribed measurement-point group id
};

struct BeltSpec {
    double center_deg = 90.0;
    double half_width_deg = 12.0;
    double flux_w_m2 = 2.0e4;  // peak/constant heat flux on the belt surface
    std::string surface = "outer";  // outer cylindrical rim | top annular face
    std::string shape = "tophat";    // tophat | cosine
};

struct LossSpec {
    double h_conv = 15.0;        // convective coefficient on every exposed face
    double emissivity = 0.0;     // >0 enables nonlinear radiation eps sigma T^4
    double t_ambient_K = 300.0;
};

struct SimConfig {
    std::string name = "case";
    std::string source_path;

    // Geometry of the annular table (inner hole!).
    double r_in_m = 0.03;
    double r_out_m = 0.12;
    double thickness_m = 0.015;

    // Time discretisation / run length.
    double period_s = 20.0;       // one full revolution
    int cycles = 160;             // heated revolutions
    int steps_per_cycle = 512;    // time steps per revolution (M)
    int theta_cells = 128;        // angular finite-volume cells (N)
    int cooldown_cycles = 0;      // extra revolutions with the belt switched off
    double t_init_K = 300.0;

    // Stop heated marching early once the cycle-boundary stored energy drifts
    // by less than this relative amount (0 disables the early stop).
    double steady_drift_tol = 1.0e-8;
    int max_cycles = 400;

    // Output / analysis.
    // Number of heated revolutions whose per-step probe sequences are kept in
    // memory / written to traces CSV.  0 => use stable_cycles; -1 => all
    // heated revolutions (large outputs on fine grids).
    int trace_cycles = 0;
    int stable_cycles = 4;        // number of final cycles averaged for peaks
    double angle_origin_deg = 0.0;  // label-only zero shift for numbered output
    double mount_deg = 0.0;       // lab angle of table angle 0 at t = 0

    // Material layout.
    std::vector<MaterialProps> materials;
    std::vector<Region> regions;          // explicit tiling (optional)
    SeamSpec seam;                        // convenience narrow seam carve-out
    double interface_resistance = 0.0;   // global extra R'' at material changes

    BeltSpec belt;
    LossSpec loss;
    std::vector<ProbeSpec> probes;

    // Resolved material map (filled by buildMaterialMap): per cell center the
    // index into `materials`.
    std::vector<int> material_index;

    const MaterialProps& material(const std::string& name) const;
    const MaterialProps& cellMaterial(int j) const;
};

/// Parse the line-oriented configuration format. Raises std::runtime_error
/// with a line number on malformed input.
SimConfig loadConfig(const std::string& path);

/// Parse from an in-memory string (used by the built-in presets/tests).
SimConfig parseConfigText(const std::string& text, const std::string& source = "<text>");

/// Validate geometry/parameters and resolve the per-cell material map.
/// Throws std::runtime_error on inconsistent configuration.
void prepareConfig(SimConfig& cfg);

/// Built-in prescribed scenarios. `level` is "coarse" | "medium" | "fine"
/// and only changes resolution / run length while keeping the physical
/// experiment identical.
enum class Preset { Uniform, SeamOrigin, Acceptance, TwoMaterial, Cooldown };
SimConfig makePreset(Preset preset, const std::string& level = "coarse");

const char* presetName(Preset p);
std::optional<Preset> parsePresetName(const std::string& s);

}  // namespace thermal
