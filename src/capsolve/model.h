// Input model for the 2D capacitance probe cross-section solver.
#pragma once

#include <string>
#include <vector>

#include "capsolve/json.h"

namespace capsolve {

struct Rect {
    double x0 = 0, y0 = 0, x1 = 0, y1 = 0;
};

struct MaterialRegion {
    Rect rect;
    double eps_r = 1.0;
    std::string id;
};

struct Conductor {
    std::string id;
    Rect rect;            // cartesian geometry
    double r0 = 0, r1 = 0;  // polar geometry
    bool fixed = true;
    double potential = 0.0;
    double charge = 0.0;
    bool charge_given = false;
};

struct PolarLayer {
    double r0 = 0, r1 = 0;
    double eps_r = 1.0;
    std::string id;
};

struct BoundaryCondition {
    bool fixed = false;
    double potential = 0.0;
};

struct CartesianBoundary {
    BoundaryCondition left, right, bottom, top;
};

struct PolarBoundary {
    BoundaryCondition inner, outer;
};

enum class GeometryType { Cartesian, Polar };

struct MeshSpec {
    bool has_max_cell = false;
    double max_cell = 0.0;
    bool has_nx = false;
    int nx = 0;
    bool has_ny = false;
    int ny = 0;
    bool has_nr = false;
    int nr = 0;
    bool has_ntheta = false;
    int ntheta = 0;
};

struct SampleSpec {
    // Exactly one of the following is used.
    bool grid_cartesian = false;
    bool grid_polar = false;
    bool points = false;

    double x0 = 0, x1 = 0, y0 = 0, y1 = 0;
    int nx = 0, ny = 0;

    double r0 = 0, r1 = 0, theta0 = 0, theta1 = 0;
    int nr = 0, ntheta = 0;

    std::vector<std::pair<double, double>> point_list;  // cartesian x,y
};

struct Problem {
    GeometryType geometry = GeometryType::Cartesian;

    // Cartesian domain
    Rect domain;
    double background_eps_r = 1.0;

    // Polar domain
    double polar_r0 = 0.0;
    double polar_r1 = 0.0;
    double polar_background_eps_r = 1.0;

    std::vector<MaterialRegion> regions;
    std::vector<PolarLayer> layers;
    std::vector<Conductor> conductors;

    CartesianBoundary cartesian_boundary;
    PolarBoundary polar_boundary;

    MeshSpec mesh;
    SampleSpec samples;

    double vacuum_permittivity = 8.8541878128e-12;
};

// Parses and validates the problem. On error returns false and fills error.
// Conductors are sorted by id so that later stages do not depend on the
// order in which they were typed into the input file.
bool parse_problem(const json::ValuePtr& root, Problem* out, std::string* error);

}  // namespace capsolve
