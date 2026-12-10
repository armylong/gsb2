#pragma once
// grid.hpp — uniform node-centered 2D grid, boundary conditions, discrete
// operators and physical diagnostics.
//
// The grid has nx*ny nodes including the boundary nodes; node (i,j) sits at
// (i*hx, j*hy) with hx = Lx/(nx-1). State layout for ns species is
//   u[(id)*ns + s],  id = i*ny + j  (j contiguous).
//
// Boundary conditions:
//   periodic  : wrap-around stencils and periodic face gradients.
//   neumann   : zero normal derivative via mirrored ghost node, which gives the
//               boundary stencil 2*(u_1-u_0)/h^2. Combined with trapezoidal
//               nodal weights (1/2 on boundary nodes, 1 in the interior) the
//               discrete Laplacian is exactly conservative and satisfies the
//               summation-by-parts identity <u,Lv>_w = -<grad u,grad v>_w.
//   dirichlet : boundary nodes hold prescribed values (pinned by the caller /
//               integrator); interior stencils read those values directly.
#include "rd_common.hpp"

namespace rd {

enum class BC { Periodic, Neumann, Dirichlet };

inline BC parseBC(const std::string& s) {
    std::string t = s;
    std::transform(t.begin(), t.end(), t.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    if (t == "periodic" || t == "periodicbc" || t == "p") return BC::Periodic;
    if (t == "neumann" || t == "no_flux" || t == "zero_flux" || t == "n")
        return BC::Neumann;
    if (t == "dirichlet" || t == "fixed" || t == "d") return BC::Dirichlet;
    fail("unknown boundary condition: '" + s +
         "' (expected periodic | neumann | dirichlet)");
}

inline const char* bcName(BC b) {
    switch (b) {
        case BC::Periodic:  return "periodic";
        case BC::Neumann:   return "neumann";
        case BC::Dirichlet: return "dirichlet";
    }
    return "?";
}

struct Grid {
    int nx = 0, ny = 0;
    double Lx = 1.0, Ly = 1.0;
    double hx = 1.0, hy = 1.0;
    BC bcx = BC::Neumann, bcy = BC::Neumann;

    Grid() = default;
    Grid(int nx_, int ny_, double Lx_, double Ly_, BC bx, BC by)
        : nx(nx_), ny(ny_), Lx(Lx_), Ly(Ly_), bcx(bx), bcy(by) {
        require(nx >= 3 && ny >= 3, "grid needs at least 3 nodes per direction");
        require(Lx > 0.0 && Ly > 0.0, "domain lengths must be positive");
        hx = Lx / static_cast<double>(nx - 1);
        hy = Ly / static_cast<double>(ny - 1);
    }
    Grid(int n, double L, BC b) : Grid(n, n, L, L, b, b) {}

    int nNodes() const { return nx * ny; }
    int id(int i, int j) const { return i * ny + j; }
    void splitId(int idv, int& i, int& j) const {
        i = idv / ny;
        j = idv - i * ny;
    }
    double x(int i) const { return i * hx; }
    double y(int j) const { return j * hy; }

    // Trapezoidal quadrature weight for one coordinate (Neumann closure).
    double w1d(int idx, int n) const {
        bool boundary = (idx == 0 || idx == n - 1);
        return boundary ? 0.5 : 1.0;
    }
    double weight2D(int i, int j) const {
        double wx = (bcx == BC::Neumann) ? w1d(i, nx) : 1.0;
        double wy = (bcy == BC::Neumann) ? w1d(j, ny) : 1.0;
        return hx * hy * wx * wy;
    }

    // Apply pinned Dirichlet values to a interleaved multi-species state.
    void applyDirichlet(Vec& u, int ns, const Vec& g) const {
        if (bcx != BC::Dirichlet && bcy != BC::Dirichlet) return;
        for (int i = 0; i < nx; ++i) {
            for (int j = 0; j < ny; ++j) {
                bool onB = (i == 0 || i == nx - 1 || j == 0 || j == ny - 1);
                if (!onB) continue;
                int base = id(i, j) * ns;
                for (int s = 0; s < ns; ++s)
                    u[base + s] = g[std::min(s, static_cast<int>(g.size()) - 1)];
            }
        }
    }

    // 5-point centered Laplacian of a scalar field (size nNodes).
    void laplacian2(const Vec& u, Vec& lu) const {
        for (int i = 0; i < nx; ++i) {
            for (int j = 0; j < ny; ++j) {
                const int c = id(i, j);
                const double uc = u[c];
                double lx = 0.0, ly = 0.0;

                // --- x direction ---
                if (bcx == BC::Periodic) {
                    int im = (i - 1 + nx) % nx;
                    int ip = (i + 1) % nx;
                    lx = (u[id(ip, j)] - 2.0 * uc + u[id(im, j)]) / (hx * hx);
                } else if (bcx == BC::Neumann) {
                    if (i == 0) {
                        double u1 = u[id(1, j)]; // mirror ghost == node 1
                        lx = 2.0 * (u1 - uc) / (hx * hx);
                    } else if (i == nx - 1) {
                        double u1 = u[id(nx - 2, j)];
                        lx = 2.0 * (u1 - uc) / (hx * hx);
                    } else {
                        lx = (u[id(i + 1, j)] - 2.0 * uc + u[id(i - 1, j)]) /
                             (hx * hx);
                    }
                } else { // Dirichlet: boundary nodes are pinned; interior stencil
                    if (i == 0 || i == nx - 1) {
                        lx = 0.0;
                    } else {
                        lx = (u[id(i + 1, j)] - 2.0 * uc + u[id(i - 1, j)]) /
                             (hx * hx);
                    }
                }

                // --- y direction ---
                if (bcy == BC::Periodic) {
                    int jm = (j - 1 + ny) % ny;
                    int jp = (j + 1) % ny;
                    ly = (u[id(i, jp)] - 2.0 * uc + u[id(i, jm)]) / (hy * hy);
                } else if (bcy == BC::Neumann) {
                    if (j == 0) {
                        double u1 = u[id(i, 1)];
                        ly = 2.0 * (u1 - uc) / (hy * hy);
                    } else if (j == ny - 1) {
                        double u1 = u[id(i, ny - 2)];
                        ly = 2.0 * (u1 - uc) / (hy * hy);
                    } else {
                        ly = (u[id(i, j + 1)] - 2.0 * uc + u[id(i, j - 1)]) /
                             (hy * hy);
                    }
                } else {
                    if (j == 0 || j == ny - 1) {
                        ly = 0.0;
                    } else {
                        ly = (u[id(i, j + 1)] - 2.0 * uc + u[id(i, j - 1)]) /
                             (hy * hy);
                    }
                }
                lu[c] = lx + ly;
            }
        }
    }

    // Weighted discrete mass (trapezoidal for Neumann node grids).
    double mass(const Vec& u) const {
        double m = 0.0;
        for (int i = 0; i < nx; ++i)
            for (int j = 0; j < ny; ++j)
                m += weight2D(i, j) * u[id(i, j)];
        return m;
    }

    // Discrete gradient energy  hx hy * sum face |grad u|^2  with the same
    // weights/closure as laplacian2 (periodic seams included).
    double gradientEnergy(const Vec& u) const {
        double e = 0.0;
        // x-faces: between (i,j) and (i+1,j); for periodic include seam.
        int nxf = (bcx == BC::Periodic) ? nx : nx - 1;
        for (int j = 0; j < ny; ++j) {
            double wy = (bcy == BC::Neumann) ? w1d(j, ny) : 1.0;
            for (int f = 0; f < nxf; ++f) {
                int i1 = f;
                int i2 = (f + 1) % nx; // periodic seam wraps
                double g = (u[id(i2, j)] - u[id(i1, j)]) / hx;
                e += hx * hy * wy * g * g;
            }
        }
        int nyf = (bcy == BC::Periodic) ? ny : ny - 1;
        for (int i = 0; i < nx; ++i) {
            double wx = (bcx == BC::Neumann) ? w1d(i, nx) : 1.0;
            for (int f = 0; f < nyf; ++f) {
                int j1 = f;
                int j2 = (f + 1) % ny;
                double g = (u[id(i, j2)] - u[id(i, j1)]) / hy;
                e += hx * hy * wx * g * g;
            }
        }
        return e;
    }
};

// Interleaved multi-species helpers.
inline int stateIndex(const Grid& g, int i, int j, int s, int ns) {
    return g.id(i, j) * ns + s;
}

} // namespace rd
