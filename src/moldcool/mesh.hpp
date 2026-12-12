#pragma once

#include "moldcool/case.hpp"

#include <array>
#include <memory>
#include <vector>

namespace moldcool {

struct Mesh {
    int nNodes = 0;
    std::vector<Vec2> pos;          // SI metres
    std::vector<std::array<int, 3>> tri;
    std::vector<int> triMat;        // material index per triangle
    std::vector<double> triArea;    // m^2
    std::vector<std::array<double, 3>> dNdx; // dN_local/dx per triangle
    std::vector<std::array<double, 3>> dNdy;

    struct BEdge {
        int a = -1, b = -1;   // node indices
        int group = -1;       // index into Case::groups
        int loop = -1;        // index into boundary loop list (outer first)
        int tri = -1;         // adjacent triangle
        int la = 0, lb = 1;   // local corner indices of a,b in that triangle
        double len = 0.0;     // m
        Vec2 nOut{0.0, 1.0};  // outward unit normal from solid
    };
    std::vector<BEdge> bedge;

    double snapTol = 1e-4; // m, boundary probe snapping tolerance

    // Uniform-grid acceleration for point location.
    double gridCell = 1.0;
    Vec2 gridOrigin{0.0, 0.0};
    int gridNx = 0, gridNy = 0;
    std::vector<std::vector<int>> gridCells; // row-major [iy*nx+ix]

    struct Location {
        enum Kind { Void, Triangle, Boundary } kind = Void;
        int tri = -1;
        std::array<double, 3> w{0.0, 0.0, 0.0};
        int bedge = -1;
        double wa = 0.0, wb = 0.0;
    };

    Location locate(const Vec2& p) const;
    double eval(const std::vector<double>& T, const Location& loc) const;
};

// Build a conforming quality triangular mesh for the case via Triangle.
Mesh buildMesh(const Case& c);

// Peak resident set size of this process in KiB (best effort, portable).
long long peakRssKiB();

} // namespace moldcool
