#pragma once

#include "moldcool/case.hpp"
#include "moldcool/json.hpp"
#include "moldcool/mesh.hpp"

#include <string>
#include <vector>

namespace moldcool {

struct RunOptions {
    std::vector<double> times;          // override case output times (seconds)
    double meshMaxEdge = -1.0;         // metres; <0 keeps case value
    double dtMax = -1.0;                // seconds; <0 keeps case value
    double theta = -1.0;                // <0 keeps case value
    double cgTol = -1.0;                // <0 keeps case value
    int cgMaxIter = -1;                 // <0 keeps case value
};

struct GroupSeries {
    std::string id;
    bool outer = false;
    double length = 0.0; // m of boundary chain represented
    std::vector<double> rate;       // W/m (outward-positive), one per output time
    std::vector<double> cumulative; // J/m integrated up to each output time
};

struct EnergyReport {
    double U0 = 0.0;          // J/m (per unit depth)
    double U1 = 0.0;
    double deltaU = 0.0;
    double qAllCum = 0.0;     // J/m, sum over every bc group
    double residual = 0.0;     // deltaU + qAllCum (should be ~0)
    double relativeResidual = 0.0;
};

struct RunDiagnostics {
    int nodes = 0;
    int triangles = 0;
    int boundaryEdges = 0;
    int intervals = 0;
    int steps = 0;
    long long cgIterations = 0;
    int cgMaxIterUsed = 0;
    double solveSeconds = 0.0;
    long long peakRssKiB = -1;
    std::vector<int> probeStatus; // 0 = located, 1 = void (inside a hole/outside)
};

struct Result {
    std::string name;
    std::vector<double> times;
    std::vector<std::string> probeIds;
    std::vector<std::string> probeGroups;
    // temperatures[timeIndex][probeIndex]; NaN for void probes
    std::vector<std::vector<double>> temperatures;
    std::vector<double> outerRate;
    std::vector<double> outerCumulative;
    std::vector<GroupSeries> groups;
    EnergyReport energy;
    RunDiagnostics diag;
};

Result runSimulation(const Case& c, const RunOptions& opt = {});

// Outward heat rate (W/m, per unit depth) of one bc group at state T.
double groupHeatRate(const Case& c, const Mesh& m, int groupIndex,
                     const std::vector<double>& T, const BcSpec& bc);

double internalEnergy(const Case& c, const Mesh& m, const std::vector<double>& T);

Json resultToJson(const Case& c, const Result& r);
void writeResultJson(const std::string& path, const Case& c, const Result& r);

} // namespace moldcool
