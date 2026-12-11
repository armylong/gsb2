// Structured cell-centred grid used by the solver.
#pragma once

#include <string>
#include <vector>

#include "capsolve/model.h"

namespace capsolve {

// Cartesian: cell (ix,iy) spans [xl[ix],xl[ix+1]] x [yl[iy],yl[iy+1]].
// Polar: the domain is a full annulus; cell (ix,iy) spans
// angle [xl[ix],xl[ix+1]] and radius [yl[iy],yl[iy+1]].
struct Grid {
    bool polar = false;
    int nx = 0;  // cartesian: columns; polar: angular cells
    int ny = 0;  // cartesian: rows;    polar: radial cells

    std::vector<double> xl;  // nx+1 grid lines
    std::vector<double> yl;  // ny+1 grid lines

    std::vector<double> xc;  // cell centres, size nx
    std::vector<double> yc;  // cell centres, size ny

    std::vector<int> cell_conductor;  // -1 when the cell is dielectric
    std::vector<double> cell_eps;     // absolute permittivity

    int cell(int ix, int iy) const { return iy * nx + ix; }
    int size() const { return nx * ny; }

    double dx(int ix) const { return xl[ix + 1] - xl[ix]; }
    double dy(int iy) const { return yl[iy + 1] - yl[iy]; }

    bool cell_is_conductor(int c) const { return cell_conductor[c] >= 0; }

    // Closest cell centre index for a coordinate (used for sampling).
    int nearest_x(double x) const;
    int nearest_y(double y) const;

    // Interpolated potential at (x,y) cartesian or (r,theta) polar.
    // `values` is the cell potential array. theta is periodic.
    double sample(double a, double b, const std::vector<double>& values) const;
};

// Builds the grid and assigns each cell to a material / conductor.
bool build_grid(const Problem& problem, Grid* grid, std::string* error);

}  // namespace capsolve
