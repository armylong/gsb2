// Shared helpers for the verification executables.
#pragma once

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <functional>
#include <string>
#include <vector>

#include "filtersand/config.hpp"
#include "filtersand/solver.hpp"

namespace test {

struct Checker {
    int failures = 0;
    int checks = 0;
    std::string context;

    void ok(bool condition, const std::string& what) {
        ++checks;
        if (!condition) {
            ++failures;
            std::fprintf(stderr, "FAIL [%s] %s\n", context.c_str(), what.c_str());
        }
    }
    void near(double actual, double expected, double rel_tol, const std::string& what) {
        ++checks;
        const double scale = std::max(std::fabs(expected), 1e-300);
        const double rel = std::fabs(actual - expected) / scale;
        if (!(rel <= rel_tol)) {
            ++failures;
            std::fprintf(stderr, "FAIL [%s] %s: actual=%.17g expected=%.17g rel=%.3e tol=%.3e\n",
                         context.c_str(), what.c_str(), actual, expected, rel, rel_tol);
        }
    }
    void lessEqual(double actual, double bound, const std::string& what) {
        ++checks;
        if (!(actual <= bound)) {
            ++failures;
            std::fprintf(stderr, "FAIL [%s] %s: %.17g > %.17g\n", context.c_str(), what.c_str(), actual,
                         bound);
        }
    }
    void greaterEqual(double actual, double bound, const std::string& what) {
        ++checks;
        if (!(actual >= bound)) {
            ++failures;
            std::fprintf(stderr, "FAIL [%s] %s: %.17g < %.17g\n", context.c_str(), what.c_str(), actual,
                         bound);
        }
    }
    int report(const char* name) const {
        std::printf("%s: %d checks, %d failures\n", name, checks, failures);
        return failures == 0 ? 0 : 1;
    }
};

inline fs::LayerConfig linearLayer(double length, int cells, double porosity, double bulk_density,
                                   double retardation) {
    fs::LayerConfig layer;
    layer.name = "layer";
    layer.length = length;
    layer.cells = cells;
    layer.area = 1.0;
    layer.porosity = porosity;
    layer.bulk_density = bulk_density;
    layer.fast.type = fs::IsothermType::Linear;
    layer.fast.kd =
        bulk_density > 0.0 ? (retardation - 1.0) * porosity / bulk_density : 0.0;
    layer.slow.type = fs::IsothermType::Linear;
    layer.slow.kd = 0.0;
    layer.slow_rate = 0.0;
    return layer;
}

inline fs::Config singleLayer(const fs::LayerConfig& layer, double end_time, double flow,
                              double inlet, int output_count) {
    fs::Config cfg;
    cfg.end_time = end_time;
    cfg.cfl = 1.0;
    cfg.layers.push_back(layer);
    fs::SchedulePoint p;
    p.time = 0.0;
    p.flow = flow;
    p.inlet_concentration = inlet;
    cfg.schedule.push_back(p);
    cfg.output.count = output_count;
    return cfg;
}

// Linearly interpolated time at which the effluent first crosses `level`.
inline bool crossingTime(const std::vector<fs::Snapshot>& snaps, double level, double* out) {
    for (std::size_t i = 0; i < snaps.size(); ++i) {
        if (snaps[i].effluent_concentration >= level) {
            if (i == 0) {
                *out = snaps[i].time;
                return true;
            }
            const double c0 = snaps[i - 1].effluent_concentration;
            const double c1 = snaps[i].effluent_concentration;
            const double t0 = snaps[i - 1].time;
            const double t1 = snaps[i].time;
            *out = c1 != c0 ? t0 + (level - c0) * (t1 - t0) / (c1 - c0) : t1;
            return true;
        }
    }
    return false;
}

// Complementary error function (Numerical Recipes erfcc, |error| < 1.2e-7).
inline double erfcApprox(double x) {
    const double z = std::fabs(x);
    const double t = 1.0 / (1.0 + 0.5 * z);
    const double poly =
        1.00002368 +
        t * (0.37409196 +
             t * (0.09678418 +
                  t * (-0.18628806 +
                       t * (0.27886807 +
                            t * (-1.13520398 +
                                 t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))));
    const double r = t * std::exp(-z * z - 1.26551223 + t * poly);
    return x >= 0.0 ? r : 2.0 - r;
}

// Ogata-Banks breakthrough time at c = 1/2 for a semi-infinite column with
// velocity v (pore velocity), retardation R, diffusion/dispersion D.
inline double ogataBanksHalfTime(double length, double phi, double retardation, double v, double D) {
    const double ve = v / (phi * retardation);
    const double De = D / (phi * retardation);
    double lo = 1e-12;
    double hi = 10.0 * length / ve;
    for (int i = 0; i < 200; ++i) {
        const double mid = 0.5 * (lo + hi);
        const double c = 0.5 * erfcApprox((length - ve * mid) / (2.0 * std::sqrt(De * mid)));
        if (c < 0.5) {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    return 0.5 * (lo + hi);
}

}  // namespace test
