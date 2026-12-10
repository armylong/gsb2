#pragma once
// models.hpp — configurable 2D nonlinear reaction models for R-D simulations.
// Every model exposes its reaction R(u,x,y,t) and analytic Jacobian dR/du
// (row-major ns*ns) so the stiff Newton solves converge in one or two
// iterations even when reaction rates are orders of magnitude above the
// explicit stability limit.
#include "grid.hpp"
#include <memory>

namespace rd {

struct Model {
    std::string name = "model";
    int ns = 2;
    std::vector<std::string> species = {"u", "v"};
    virtual ~Model() = default;

    // Diffusion coefficient for each species (size ns).
    virtual Vec diffusivity() const = 0;

    // Reaction kinetics at one cell. u/f are length ns.
    virtual void reaction(const double* u, double t, double x, double y,
                          double* f) const = 0;

    // Analytic Jacobian d f_i / d u_j, row-major, length ns*ns.
    virtual void reactionJac(const double* u, double t, double x, double y,
                            double* J) const = 0;

    // Fill the interleaved state u (size grid.nNodes()*ns) with the initial
    // condition selected by config key `init`.
    virtual void initialize(const Grid& g, const Config& cfg, Vec& u) const = 0;
};

// Factory: config key `case` selects the model; all coefficients are read from
// the same Config (see configs/*.cfg for examples).
std::unique_ptr<Model> makeModel(const Config& cfg);

// Initial-condition helpers shared by models / experiments.
void fillRandomNoise(Vec& u, const Grid& g, int ns, double amp, uint64_t seed,
                     double lo = 0.0, double hi = 1.0);

} // namespace rd
