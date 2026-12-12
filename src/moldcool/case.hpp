#pragma once

#include "moldcool/geom.hpp"
#include "moldcool/json.hpp"

#include <map>
#include <string>
#include <vector>

namespace moldcool {

struct Material {
    std::string id;
    double k = 40.0;      // thermal conductivity W/(m*K)
    double rho = 7800.0;  // density kg/m^3
    double cp = 480.0;    // specific heat J/(kg*K)
};

enum class BcType { Dirichlet, Robin, Flux, Adiabatic };

struct BcSpec {
    BcType type = BcType::Adiabatic;
    double temperature = 0.0; // prescribed wall temperature, degC (Dirichlet)
    double h = 0.0;           // convection coefficient W/(m^2*K)
    double ambient = 0.0;     // ambient/coolant temperature, degC (Robin)
    double flux = 0.0;        // prescribed outward heat flux W/m^2 (positive out)
};

struct BcEvent {
    double time = 0.0; // seconds
    BcSpec bc;
};

// Piecewise condition: `baseline` holds from t=0 until the first event;
// each event replaces the whole boundary condition at its time.
struct Condition {
    BcSpec baseline;
    std::vector<BcEvent> events;

    BcSpec at(double t) const;
    double lastEventTime() const;
    int changeCount() const { return static_cast<int>(events.size()); }
};

struct BcGroup {
    std::string id;
    std::vector<std::string> edges;
    Condition condition;
    bool outer = true; // classified at load: edge chain lies on the outer loop
};

struct Piece {
    std::string id;
    std::string material; // Material::id
    Vec2 seed;            // interior seed for mesh region labeling, SI meters
    bool isInsert = false;
    double maxArea = 0.0; // optional per-region max triangle area, m^2
};

struct Probe {
    std::string id;
    std::string group;
    Vec2 p; // SI meters
};

struct PolarRefSpec {
    bool enabled = false;
    double R = 0.1;              // outer radius m
    double interfaceR = 0.0;     // material interface radius m (0 = uniform)
    int N = 1600;                // radial cells
    double dtMax = 0.05;         // reference time step s
    double theta = 0.5;
    std::string materialId = "steel";   // uniform case material
    std::string innerMaterial;           // two-material case: r < interfaceR
    std::string outerMaterial;           // two-material case: r > interfaceR
};

struct Case {
    std::string format = "moldcool-case/1";
    std::string name = "case";
    double coordScale = 0.001;   // meters per input coordinate unit
    double tInitial = 200.0;     // degC

    std::vector<Material> materials;
    std::map<std::string, int> materialIndex;

    Geometry geometry;
    std::string outerLoop;
    struct Hole { std::string loop; Vec2 seed; };
    std::vector<Hole> holes;

    std::vector<BcGroup> groups;
    std::vector<Piece> pieces;
    std::vector<Probe> probes;
    std::vector<double> times;

    double meshMaxEdge = 0.0016; // m
    double meshSag = 2.0e-5;     // m
    double areaCap = 0.0;        // m^2; 0 -> 0.4330127*meshMaxEdge^2
    double dtMax = 1.0;          // s
    double theta = 0.5;
    double cgTol = 1e-11;
    int cgMaxIter = 4000;

    PolarRefSpec polar;

    int materialIndexOf(const std::string& id) const;
    const Material& material(const std::string& id) const;
};

Case parseCase(const Json& root, const std::string& sourceName = "<json>");
Case loadCase(const std::string& path);

// Parse a BC spec object ({"type": ..., ...}).
BcSpec parseBcSpec(const Json& j);

} // namespace moldcool
