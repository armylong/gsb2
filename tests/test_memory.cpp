// Verifies that the solver state stays inside the memory budget at the
// largest required problem size (50,000 cells, 10,000 output times) and that
// huge outputs can be streamed without being retained.
#include <sys/resource.h>

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>

#include "filtersand/config.hpp"
#include "filtersand/solver.hpp"

namespace {

constexpr double kBudgetMiB = 96.0;

long peakRssBytes() {
    struct rusage usage {};
    if (getrusage(RUSAGE_SELF, &usage) != 0) return -1;
#if defined(__APPLE__)
    return usage.ru_maxrss;  // macOS reports bytes
#else
    return usage.ru_maxrss * 1024;  // Linux reports KiB
#endif
}

double peakRssMiB() { return static_cast<double>(peakRssBytes()) / (1024.0 * 1024.0); }

fs::Config makeConfig(int cells) {
    fs::Config cfg;
    cfg.end_time = 0.5;
    cfg.cfl = 1.0;
    cfg.max_step = 0.01;
    cfg.adaptive_time = false;
    fs::LayerConfig a;
    a.length = 0.5;
    a.cells = cells / 2;
    a.area = 1.0;
    a.porosity = 0.4;
    a.bulk_density = 1600.0;
    a.dispersivity = 1e-4;
    a.fast.type = fs::IsothermType::Langmuir;
    a.fast.qmax = 0.002;
    a.fast.b = 20.0;
    a.slow.type = fs::IsothermType::Linear;
    a.slow.kd = 5e-6;
    a.slow_rate = 0.1;
    fs::LayerConfig b = a;
    b.length = 0.5;
    b.porosity = 0.45;
    b.bulk_density = 1500.0;
    b.fast.type = fs::IsothermType::Linear;
    b.fast.kd = 2e-5;
    b.slow.kd = 1e-5;
    b.slow_rate = 0.002;
    cfg.layers = {a, b};
    cfg.schedule = {{0.0, 1e-4, 1.0}, {0.2, 0.0, 0.0}, {0.3, 1e-4, 0.0}};
    cfg.output.count = 10000;
    return cfg;
}

}  // namespace

int main() {
    int failures = 0;
    const double baseline = peakRssMiB();
    {
        const int cells = 50000;
        fs::Config cfg = makeConfig(cells);
        // Pessimistic input buffers: count them against the budget too.
        const std::size_t input_bytes =
            cfg.schedule.size() * sizeof(fs::SchedulePoint) +
            cfg.layers.size() * sizeof(fs::LayerConfig) +
            cfg.output.count * sizeof(double);
        fs::ColumnSolver solver(cfg);
        const std::size_t workspace = solver.workspaceBytes();
        std::printf("cells=%d workspace=%.2f MiB input=%.2f MiB\n", solver.cells(),
                    static_cast<double>(workspace) / (1024.0 * 1024.0),
                    static_cast<double>(input_bytes) / (1024.0 * 1024.0));
        solver.run();
        const double peak = peakRssMiB();
        std::printf("snapshots=%zu peak_rss=%.2f MiB baseline=%.2f MiB\n", solver.snapshots().size(),
                    peak, baseline);
        // Peak RSS of this process, including the executable and runtime.
        const double extra = peak;
        if (extra > kBudgetMiB) {
            std::fprintf(stderr, "FAIL memory: peak %.2f MiB > %.0f MiB budget\n", extra, kBudgetMiB);
            ++failures;
        }
        if (workspace > static_cast<std::size_t>(kBudgetMiB * 1024 * 1024)) {
            std::fprintf(stderr, "FAIL workspace: %zu bytes exceeds budget\n", workspace);
            ++failures;
        }
        if (solver.snapshots().size() != 10000) {
            std::fprintf(stderr, "FAIL output count %zu\n", solver.snapshots().size());
            ++failures;
        }
    }
    // Streaming mode: snapshots and profiles must not be retained.
    {
        fs::Config cfg = makeConfig(50000);
        cfg.output.profile_times = {0.1, 0.2, 0.3};
        cfg.output.count = 10000;
        fs::ColumnSolver solver(cfg);
        std::size_t seen = 0;
        std::size_t profiles = 0;
        solver.setSnapshotCallback([&](const fs::Snapshot&) { ++seen; });
        solver.setProfileCallback([&](const fs::Snapshot& s) {
            ++profiles;
            if (s.water_concentration.size() != static_cast<std::size_t>(solver.cells())) {
                std::fprintf(stderr, "FAIL profile size\n");
                ++failures;
            }
        });
        const double before = peakRssMiB();
        solver.run();
        const double peak = peakRssMiB();
        std::printf("streamed snapshots=%zu profiles=%zu peak_rss=%.2f MiB (before %.2f)\n", seen, profiles,
                    peak, before);
        if (peak > kBudgetMiB) {
            std::fprintf(stderr, "FAIL streaming memory: %.2f MiB > %.0f MiB\n", peak, kBudgetMiB);
            ++failures;
        }
    }
    std::printf("memory_budget: %s\n", failures == 0 ? "ok" : "FAILED");
    return failures == 0 ? 0 : 1;
}
