// Cross-checks against independently computable references: finite-column
// advection-dispersion (image series), pure diffusion, and the long-time
// equilibrium of a closed system with Langmuir sorption.
#include <algorithm>
#include <cmath>
#include <cstdio>

#include "filtersand/solver.hpp"
#include "test_util.hpp"

namespace {

using test::Checker;

}  // namespace

int main() {
    Checker c;

    // Pure diffusion in a closed cell: the slow-site inventory must relax to
    // its equilibrium value and the total must be conserved.
    {
        c.context = "closed-equilibrium";
        fs::Config cfg;
        const double L = 0.01;
        const double D = 1e-7;
        cfg.end_time = 200.0 * L * L / D;
        fs::LayerConfig layer;
        layer.length = L;
        layer.cells = 80;
        layer.area = 1.0;
        layer.porosity = 0.4;
        layer.bulk_density = 1600.0;
        layer.molecular_diffusivity = D;
        layer.fast.type = fs::IsothermType::Langmuir;
        layer.fast.qmax = 0.001;
        layer.fast.b = 100.0;
        layer.slow.type = fs::IsothermType::Linear;
        layer.slow.kd = 5e-5;
        layer.slow_rate = 0.5;  // 500 s time scale, reached many times over
        layer.initial_water = 0.5;
        layer.initial_slow = 0.0;
        cfg.layers.push_back(layer);
        cfg.schedule = {{0.0, 0.0, 0.0}};
        cfg.output.times = {0.0, 1.0, 60.0, 1e5};
        fs::ColumnSolver solver(cfg);
        solver.run();
        const auto& s = solver.snapshots();
        c.near(s.back().total_mass, s.front().total_mass, 1e-9, "closed-cell mass");
        // By 1e5 s the water and slow phases are near equilibrium
        // q_slow ~ kd * c.  Check against the water inventory.
        const double ratio = s.back().layers[0].slow / s.back().layers[0].water;
        const double expected = 1600.0 * 5e-5 / 0.4;
        c.near(ratio, expected, 0.02, "slow site approaches equilibrium");
        // Langmuir fast site must be positive and below saturation.  The
        // fast mass is rho_b * L * A * q(c) and q <= qmax.
        const double qfast = s.back().layers[0].fast / (1600.0 * 0.01);
        c.greaterEqual(qfast, 0.0, "fast sorbed non-negative");
        c.lessEqual(qfast, 0.001 * 1.0001, "fast site below saturation");
    }

    // Early breakthrough of a dispersive column matches the semi-infinite
    // Ogata-Banks curve before the front reaches the far boundary.
    {
        c.context = "semi-infinite";
        const double phi = 0.4;
        const double D = 2e-5;
        fs::LayerConfig layer;
        layer.length = 2.0;
        layer.cells = 400;
        layer.area = 1.0;
        layer.porosity = phi;
        layer.bulk_density = 0.0;
        layer.molecular_diffusivity = D;
        fs::Config cfg;
        cfg.end_time = 1.6;
        cfg.layers.push_back(layer);
        cfg.schedule = {{0.0, 1.0, 1.0}};
        cfg.output.count = 1600;
        fs::ColumnSolver solver(cfg);
        solver.run();
        // Column is finite (length 2) but observations below 1.6 s sample only
        // the part of the front still inside it.  Compare at the exit of the
        // first half (x = 1) is not available directly, so compare the
        // 50%-crossing of the outlet at x = 2 (front arrives near t = 0.8).
        double t50 = 0.0;
        if (test::crossingTime(solver.snapshots(), 0.5, &t50)) {
            // Ogata-Banks for the 2 m column: v_pore = Q/(A phi) = 2.5.
            const double exact = test::ogataBanksHalfTime(2.0, phi, 1.0, 1.0, D);
            c.near(t50, exact, 0.01, "semi-infinite t50");
        } else {
            c.ok(false, "breakthrough reached");
        }
    }

    // Reproducibility under a different but equivalent decomposition: one
    // 200-cell layer versus two 100-cell layers with identical properties
    // must agree to discretisation tolerance on the breakthrough curve.
    {
        c.context = "layer-equivalence";
        auto build = [](int layers) {
            fs::Config cfg;
            cfg.end_time = 1.2;
            cfg.output.count = 600;
            for (int i = 0; i < layers; ++i) {
                fs::LayerConfig l = test::linearLayer(1.0 / layers, 200 / layers, 0.4, 1600.0, 1.5);
                l.slow.type = fs::IsothermType::Linear;
                l.slow.kd = 1e-5;
                l.slow_rate = 0.03;
                l.dispersivity = 2e-3;
                cfg.layers.push_back(l);
            }
            cfg.schedule = {{0.0, 1.0, 1.0}};
            return cfg;
        };
        fs::ColumnSolver one(build(1));
        one.run();
        fs::ColumnSolver two(build(2));
        two.run();
        double worst = 0.0;
        for (std::size_t i = 0; i < one.snapshots().size() && i < two.snapshots().size(); ++i) {
            const double a = one.snapshots()[i].effluent_concentration;
            const double b = two.snapshots()[i].effluent_concentration;
            worst = std::max(worst, std::fabs(a - b));
        }
        c.lessEqual(worst, 5e-3, "equivalent layer decompositions agree");
    }

    return c.report("reference_tests");
}
