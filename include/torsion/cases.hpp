// JSON case description and output for the torsion calculator.
#ifndef TORSION_CASES_HPP
#define TORSION_CASES_HPP

#include "torsion/geometry.hpp"
#include "torsion/mesh.hpp"
#include "torsion/solver.hpp"

#include "json.hpp"

#include <string>
#include <vector>

namespace torsion {

struct CaseSlit {
    std::string name;
    Polyline path;
    double width = 0.0;
};

struct CaseGeometry {
    std::string name;
    std::string kind;  // "circle", "annulus", "polygon", "slit_annulus"
    Loop outer;
    std::vector<Loop> holes;
    std::vector<Slit> slits;
    std::vector<MaterialRegion> materials;
    double defaultG = 1.0;
    // Reference analytic rigidity, if the case has one.
    double jReference = 0.0;
    std::string jReferenceFormula;
};

// Parse a case from JSON:
// {
//   "name": "...",
//   "outer": {"type": "circle", "r": 1.0, "segments": 256},
//   "holes": [{"type": "circle", "r": 0.4, "segments": 192, "center": [0,0]}],
//   "slits": [{"path": [[0.4,0],[1,0]], "width": 0.002}],
//   "materials": [{"name": "steel", "G": 79e9, "loops": [[[...]]]}],
//   "defaultG": 79e9
// }
CaseGeometry parseCase(const nlohmann::json& j);

// Build the geometry object (throws std::runtime_error on malformed input).
SectionGeometry buildGeometry(const CaseGeometry& c);

// Run one case at one refinement level.
struct CaseRun {
    bool ok = false;
    std::string message;
    std::string caseName;
    std::string levelName;
    MeshBuildReport meshReport;
    TriMesh mesh;
    SolveResult solve;
    double jReference = 0.0;
    double jError = 0.0;  // (J - Jref)/Jref, 0 if no reference
};

CaseRun runCase(const CaseGeometry& c, const MeshOptions& options, const std::string& levelName,
                const SolveOptions& solveOptions);

// Serialise a run to JSON.
nlohmann::json runToJson(const CaseRun& run, bool includeStressSamples);

// The standard built-in case set.
std::vector<CaseGeometry> builtinCases();

// Write a case to JSON (round-trippable).
nlohmann::json caseToJson(const CaseGeometry& c);

// Built-in acceptance battery; returns 0 when every check passes.
int verifyBattery();

}  // namespace torsion

#endif
