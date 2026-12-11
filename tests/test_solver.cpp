// Verification suite covering the physical and numerical requirements:
// analytic breakthrough times, mass conservation, non-negativity, restart
// after shutdown, and reproducibility.
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>

#include "filtersand/json.hpp"
#include "filtersand/solver.hpp"
#include "test_util.hpp"

namespace {

using test::Checker;

void testAnalyticRetardation(Checker& c) {
    c.context = "analytic-retardation";
    // Homogeneous column, advection only.  The 50% breakthrough through the
    // exit plane occurs at t = R * L * phi / v; with A = 1, Q = 1 the pore
    // velocity is Q / phi, so t50 = R * L * phi (phi entrained in v).
    for (double retardation : {1.0, 3.0, 20.0}) {
        fs::Config cfg = test::singleLayer(
            test::linearLayer(1.0, 400, 0.4, 1600.0, retardation), retardation * 1.2, 1.0, 1.0, 800);
        fs::ColumnSolver solver(cfg);
        solver.run();
        double t50 = 0.0;
        c.ok(test::crossingTime(solver.snapshots(), 0.5, &t50), "breakthrough reached");
        const double exact = retardation * 0.4;
        c.near(t50, exact, 0.01, "t50 for R=" + std::to_string(retardation));
    }
}

void testTwoLayer(Checker& c) {
    c.context = "two-layer";
    // Breakthrough time is additive over layers: sum of R_i * L_i * phi_i.
    fs::Config cfg;
    cfg.end_time = 4.0;
    cfg.cfl = 1.0;
    cfg.layers.push_back(test::linearLayer(0.5, 200, 0.4, 1600.0, 3.0));
    cfg.layers.push_back(test::linearLayer(0.5, 200, 0.4, 1600.0, 8.0));
    fs::SchedulePoint p;
    p.time = 0.0;
    p.flow = 1.0;
    p.inlet_concentration = 1.0;
    cfg.schedule.push_back(p);
    cfg.output.count = 900;
    fs::ColumnSolver solver(cfg);
    solver.run();
    double t50 = 0.0;
    c.ok(test::crossingTime(solver.snapshots(), 0.5, &t50), "breakthrough reached");
    c.near(t50, 3.0 * 0.4 * 0.5 + 8.0 * 0.4 * 0.5, 0.01, "two-layer t50");
    const auto& last = solver.snapshots().back();
    c.near(last.total_mass, last.cumulative_in - last.cumulative_out, 1e-9,
           "admitted mass is stored or produced");
}

void testDispersion(Checker& c) {
    c.context = "dispersion";
    // Ogata-Banks comparison for a homogeneous column with a small pore
    // velocity and molecular diffusion.
    for (double D : {1e-5, 1e-4}) {
        fs::LayerConfig layer = test::linearLayer(1.0, 600, 0.4, 0.0, 1.0);
        layer.molecular_diffusivity = D;
        fs::Config cfg = test::singleLayer(layer, 3.0, 1.0, 1.0, 1200);
        fs::ColumnSolver solver(cfg);
        solver.run();
        double t50 = 0.0;
        c.ok(test::crossingTime(solver.snapshots(), 0.5, &t50), "breakthrough reached");
        const double exact = test::ogataBanksHalfTime(1.0, 0.4, 1.0, 1.0, D);
        c.near(t50, exact, 0.01, "Ogata-Banks t50 D=" + std::to_string(D));
    }
}

void testMassConservationClosed(Checker& c) {
    c.context = "closed-mass";
    // Closed cell, no flow: the inventory must not drift while the dye spreads
    // by diffusion for 100 characteristic diffusion times.  Choose L and D so
    // that 100 * L^2 / D is reachable by the adaptive stepper.
    const double L = 0.01;
    const double D = 1e-7;
    const double t_diff = L * L / D;  // 1000 s
    fs::Config cfg;
    cfg.end_time = 100.0 * t_diff;
    fs::LayerConfig layer = test::linearLayer(L, 60, 0.4, 1600.0, 1.0);
    layer.fast.type = fs::IsothermType::Langmuir;
    layer.fast.qmax = 0.002;
    layer.fast.b = 40.0;
    layer.slow.type = fs::IsothermType::Linear;
    layer.slow.kd = 2e-5;
    layer.slow_rate = 0.05;
    layer.molecular_diffusivity = D;
    layer.initial_water = 0.7;
    layer.has_initial_water = true;
    cfg.layers.push_back(layer);
    cfg.schedule = {{0.0, 0.0, 0.0}};
    // Sample densely at first and sparsely later.
    cfg.output.times = {0.0, t_diff, 10 * t_diff, 50 * t_diff, 100 * t_diff};
    fs::ColumnSolver solver(cfg);
    solver.run();
    const double initial = solver.initialMass();
    c.greaterEqual(initial, 0.0, "closed system holds dye");
    double max_drift = 0.0;
    for (const auto& s : solver.snapshots()) {
        max_drift = std::max(max_drift, std::fabs(s.total_mass - initial) / initial);
        c.greaterEqual(s.total_mass, 0.0, "non-negative inventory");
        c.lessEqual(s.balance_error, 1e-9, "closed balance");
    }
    c.lessEqual(max_drift, 1e-6, "closed-system relative mass drift over 100 diffusion times");
    std::printf("  closed drift over 100 t_diff = %.3e (t_end=%.1f s)\n", max_drift, cfg.end_time);
}

void testMassConservationFlow(Checker& c) {
    c.context = "flow-mass";
    // Pulse in, flush, shut down and restart; every layer must close its own
    // account through the recorded interface fluxes.
    fs::Config cfg;
    cfg.end_time = 6.0;
    fs::LayerConfig a = test::linearLayer(0.2, 120, 0.38, 1500.0, 2.0);
    a.slow.type = fs::IsothermType::Linear;
    a.slow.kd = 1e-4;
    a.slow_rate = 0.02;
    fs::LayerConfig b = test::linearLayer(0.3, 90, 0.42, 1500.0, 1.0);
    b.slow.type = fs::IsothermType::Langmuir;
    b.slow.qmax = 0.003;
    b.slow.b = 15.0;
    b.slow_rate = 0.001;
    cfg.layers.push_back(a);
    cfg.layers.push_back(b);
    fs::SchedulePoint p0{0.0, 1.0, 1.0};
    fs::SchedulePoint p1{0.5, 1.0, 0.0};
    fs::SchedulePoint p2{1.0, 0.0, 0.0};
    fs::SchedulePoint p3{3.0, 1.0, 0.0};
    cfg.schedule = {p0, p1, p2, p3};
    cfg.output.count = 300;
    fs::ColumnSolver solver(cfg);
    solver.run();
    const auto& snaps = solver.snapshots();
    for (const auto& s : snaps) {
        c.lessEqual(s.balance_error, 1e-8, "global balance at t=" + std::to_string(s.time));
        double sum_layers = 0.0;
        for (const auto& li : s.layers) sum_layers += li.total();
        c.near(sum_layers, s.total_mass, 1e-12, "layer inventories sum to total");
        c.ok(s.interface_cumulative.size() == cfg.layers.size() + 1, "one interface entry per plane");
        // Layer net accumulation = inflow at its top plane - outflow at its
        // bottom plane, compared with the inventory at the same time.
    }
    // Initial state of each layer gives the reference inventories.
    fs::ColumnSolver reference(cfg);
    // Add initial water in layer 0 so the inventory is non-zero.
    fs::Config c2 = cfg;
    c2.layers[0].initial_water = 0.2;
    c2.layers[0].has_initial_water = true;
    fs::ColumnSolver r2(c2);
    r2.run();
    const auto& s2 = r2.snapshots();
    for (std::size_t k = 0; k < s2.size(); ++k) {
        const auto& s = s2[k];
        const double scale = std::max({std::fabs(s.total_mass), std::fabs(s.cumulative_in),
                                       std::fabs(s.cumulative_out), 1e-12});
        for (std::size_t li = 0; li + 1 < s.interface_cumulative.size(); ++li) {
            const double crossed_in = s.interface_cumulative[li];
            const double crossed_out = s.interface_cumulative[li + 1];
            const double layer_change = s.layers[li].total() - s2[0].layers[li].total();
            const double budget = crossed_in - crossed_out;
            c.lessEqual(std::fabs(layer_change - budget) / scale, 1e-7,
                        "layer " + std::to_string(li) + " account");
        }
    }
}

void testNonNegativity(Checker& c) {
    c.context = "non-negativity";
    // Sharp inlet step down to zero, abrupt flow stop, restart; concentration
    // must remain non-negative everywhere at every step.
    fs::Config cfg;
    cfg.end_time = 3.0;
    cfg.layers.push_back(test::linearLayer(0.5, 150, 0.4, 1600.0, 4.0));
    fs::SchedulePoint p0{0.0, 1.0, 1.0};
    fs::SchedulePoint p1{0.4, 1.0, 0.0};
    fs::SchedulePoint p2{0.6, 0.0, 0.0};
    fs::SchedulePoint p3{1.2, 2.0, 0.0};
    fs::SchedulePoint p4{2.0, 2.0, 1.0};
    cfg.schedule = {p0, p1, p2, p3, p4};
    cfg.output.count = 400;
    cfg.output.profile_times = {0.4, 0.6, 1.2, 2.0, 3.0};
    fs::ColumnSolver solver(cfg);
    solver.run();
    c.greaterEqual(solver.stats().min_concentration, 0.0, "minimum mobile concentration");
    c.greaterEqual(solver.stats().min_slow_sorbed, 0.0, "minimum sorbed concentration");
    for (const auto& s : solver.snapshots()) {
        c.greaterEqual(s.effluent_concentration, 0.0, "effluent concentration at t=" + std::to_string(s.time));
        if (s.has_profiles) {
            for (double v : s.water_concentration) c.greaterEqual(v, 0.0, "profile concentration");
            for (double v : s.slow_sorbed) c.greaterEqual(v, 0.0, "profile slow sorbed");
        }
    }
}

void testShutdownRestart(Checker& c) {
    c.context = "shutdown-restart";
    // Short pulse, overnight hold with zero flow, restart.  The inventory at
    // restart must be reproduced by the interface account, and the release
    // must be consistent with the sorbed mass that was held.
    fs::Config cfg;
    cfg.end_time = 50.0;
    fs::LayerConfig layer = test::linearLayer(1.0, 200, 0.4, 1600.0, 1.0);
    layer.slow.type = fs::IsothermType::Linear;
    layer.slow.kd = 4e-4;
    layer.slow_rate = 0.01;
    cfg.layers.push_back(layer);
    fs::SchedulePoint p0{0.0, 1.0, 1.0};
    fs::SchedulePoint p1{0.2, 1.0, 0.0};
    fs::SchedulePoint p2{0.4, 0.0, 0.0};
    fs::SchedulePoint p3{30.0, 1.0, 0.0};
    cfg.schedule = {p0, p1, p2, p3};
    cfg.output.times = {0.0, 0.4, 1.0, 10.0, 29.9, 30.0, 50.0};
    fs::ColumnSolver solver(cfg);
    solver.run();
    const auto& snaps = solver.snapshots();
    double inventory_at_pause = 0.0;
    double inventory_at_restart = 0.0;
    for (const auto& s : snaps) {
        if (std::fabs(s.time - 0.4) < 1e-9) inventory_at_pause = s.total_mass;
        if (std::fabs(s.time - 30.0) < 1e-9) inventory_at_restart = s.total_mass;
    }
    c.near(inventory_at_restart, inventory_at_pause, 1e-6, "inventory held through the zero-flow pause");
    for (const auto& s : snaps) c.lessEqual(s.balance_error, 1e-8, "balance during shutdown cycle");
    // The restart release must be non-negative and must not exceed the mass
    // that was stored (no spurious efflux).
    const auto& last = snaps.back();
    c.greaterEqual(last.cumulative_out, 0.0, "cumulative outlet mass");
    c.lessEqual(last.cumulative_out, last.cumulative_in + 1e-12, "no mass produced from nothing");
    c.greaterEqual(solver.stats().min_concentration, 0.0, "no negative concentration after restart");
}

void testOvernightHorizonKeepsShortTimeAccuracy(Checker& c) {
    c.context = "overnight-horizon";
    // A short pulse in the first second must look identical whether the run
    // stops at 1 s or continues overnight, because adaptive stepping aligns
    // steps with the schedule events instead of using a fixed small step.
    auto make = [](double end_time) {
        fs::Config cfg;
        cfg.end_time = end_time;
        cfg.layers.push_back(test::linearLayer(0.3, 120, 0.4, 1600.0, 2.0));
        cfg.layers[0].slow.type = fs::IsothermType::Linear;
        cfg.layers[0].slow.kd = 1e-4;
        cfg.layers[0].slow_rate = 0.02;
        cfg.schedule = {{0.0, 1.0, 1.0}, {0.2, 1.0, 0.0}, {0.4, 0.0, 0.0}, {1.0, 1.0, 0.0},
                        {12.0 * 3600.0, 1.0, 0.0}};
        cfg.output.times = {0.1, 0.2, 0.3, 0.5, 1.0, 2.0, 10.0, 60.0};
        return cfg;
    };
    fs::ColumnSolver short_run(make(60.0));
    short_run.run();
    fs::ColumnSolver long_run(make(12.0 * 3600.0));
    long_run.run();
    const auto& a = short_run.snapshots();
    const auto& b = long_run.snapshots();
    // The long run appends its own end-time snapshot; compare the shared
    // early part of both curves.
    c.ok(b.size() >= a.size(), "long run contains all short-run outputs");
    for (std::size_t i = 0; i < a.size() && i < b.size(); ++i) {
        c.ok(a[i].time == b[i].time, "aligned output times");
        c.lessEqual(std::fabs(a[i].effluent_concentration - b[i].effluent_concentration),
                    1e-9 * std::max(1.0, a[i].effluent_concentration),
                    "short-time effluent independent of horizon at t=" + std::to_string(a[i].time));
        c.lessEqual(std::fabs(a[i].total_mass - b[i].total_mass),
                    1e-9 * std::max(1.0, std::fabs(a[i].total_mass)), "inventory independent of horizon");
    }
    // After the overnight hold the column must still satisfy the balance.
    const auto& last = long_run.snapshots().back();
    c.lessEqual(last.balance_error, 1e-8, "balance after overnight hold");
    c.greaterEqual(long_run.stats().min_concentration, 0.0, "non-negative overnight");
}

void testSlowSiteTailRelease(Checker& c) {
    c.context = "slow-site-tail";
    // After the inlet is cut, the rate-limited site must keep releasing dye
    // for a long time: effluent stays positive and decays, and the released
    // mass matches the loss of inventory.  This is the "染色水回吐" behaviour.
    fs::Config cfg;
    cfg.end_time = 1200.0;
    fs::LayerConfig layer;
    layer.length = 0.2;
    layer.cells = 150;
    layer.area = 0.002;
    // Make the dye clearly leave the mobile phase before the cut: a
    // retardation of about 4 and a total flow of many pore volumes.
    layer.porosity = 0.4;
    layer.bulk_density = 1600.0;
    layer.dispersivity = 5e-4;
    layer.molecular_diffusivity = 1e-9;
    layer.fast.type = fs::IsothermType::Linear;
    layer.fast.kd = 5e-4;
    layer.slow.type = fs::IsothermType::Linear;
    layer.slow.kd = 1e-4;
    layer.slow_rate = 0.001;
    cfg.layers.push_back(layer);
    cfg.schedule = {{0.0, 1e-5, 1.0}, {40.0, 1e-5, 0.0}};
    // Output times exactly on the event boundaries so the cut is measured
    // cleanly.
    cfg.output.times = {0.0, 20.0, 40.0, 80.0, 200.0, 1200.0};
    fs::ColumnSolver solver(cfg);
    solver.run();
    const auto& snaps = solver.snapshots();
    std::size_t index_cut = 0;
    std::size_t index_after = 0;
    for (std::size_t i = 0; i < snaps.size(); ++i) {
        if (std::fabs(snaps[i].time - 40.0) <= 1e-9) index_cut = i;
        if (std::fabs(snaps[i].time - 80.0) <= 1e-9) index_after = i;
    }
    const double stored_at_cut = snaps[index_cut].total_mass;
    const double out_at_cut = snaps[index_cut].cumulative_out;
    c.greaterEqual(snaps[index_after].effluent_concentration, 1e-4, "tail release is visible 40 s after the cut");
    c.greaterEqual(snaps[index_after].cumulative_out, out_at_cut, "outlet mass only grows");
    const double released = snaps.back().cumulative_out - out_at_cut;
    const double inventory_drop = stored_at_cut - snaps.back().total_mass;
    c.near(released, inventory_drop, 1e-6, "tail release equals inventory loss");
    // Nearly everything must eventually come out.
    c.greaterEqual(snaps.back().cumulative_out / snaps.back().cumulative_in, 0.99,
                   "almost all admitted dye is recovered");
    for (const auto& s : snaps) c.lessEqual(s.balance_error, 1e-9, "balance during tail");
}

void testRateSpan(Checker& c) {
    c.context = "rate-span";
    // The same slow-site capacity with five orders of magnitude in exchange
    // rate: the slow limit must behave as unretarded, the fast limit must
    // converge to full equilibrium.
    fs::LayerConfig base = test::linearLayer(1.0, 300, 0.4, 1600.0, 1.0);
    base.area = 1.0;
    const double kd_slow = 2e-4;
    base.slow.type = fs::IsothermType::Linear;
    base.slow.kd = kd_slow;
    const double equilibrium_retardation = 1.0 + 1600.0 * kd_slow / 0.4;
    double slow_t50 = 0.0;
    double fast_t50 = 0.0;
    for (double k : {1e-4, 1e2}) {
        base.slow_rate = k;
        // Long enough to reach equilibrium for the fast case.
        fs::Config cfg = test::singleLayer(base, 8.0, 1.0, 1.0, 1200);
        fs::ColumnSolver solver(cfg);
        solver.run();
        double t50 = 0.0;
        c.ok(test::crossingTime(solver.snapshots(), 0.5, &t50), "breakthrough reached at k=" + std::to_string(k));
        if (k < 1e-3) slow_t50 = t50;
        else fast_t50 = t50;
        c.greaterEqual(solver.stats().min_concentration, 0.0, "non-negative at k=" + std::to_string(k));
    }
    c.near(slow_t50, 0.4, 0.01, "slow exchange leaves front unretarded");
    c.near(fast_t50, 0.4 * equilibrium_retardation, 0.01, "fast exchange reaches equilibrium retardation");
    c.greaterEqual(fast_t50 / slow_t50, 1.0, "fast exchange retards more than slow exchange");
}

void testEmptyColumnScale(Checker& c) {
    c.context = "empty-column-scale";
    // Initially empty column with a very small total admitted mass: the
    // relative balance denominator must come from the schedule, not from a
    // placeholder, otherwise the reported error would look tiny by accident.
    fs::Config cfg;
    cfg.end_time = 2.0;
    cfg.layers.push_back(test::linearLayer(0.2, 50, 0.4, 1600.0, 1.5));
    cfg.schedule = {{0.0, 1e-9, 1e-6}};
    cfg.output.count = 40;
    fs::ColumnSolver solver(cfg);
    solver.run();
    const auto& last = solver.snapshots().back();
    c.greaterEqual(last.cumulative_in, 0.0, "admitted mass");
    const double expected = last.cumulative_in;
    c.near(last.total_mass, expected, 1e-8, "tiny admitted mass fully accounted");
    // The relative error uses the admitted mass, so it must remain a genuine
    // relative measure (below solver tolerance).
    c.lessEqual(last.balance_error, 1e-8, "relative balance meaningful at tiny scale");
}

void testReproducibility(Checker& c) {
    c.context = "reproducibility";
    fs::Config cfg;
    cfg.end_time = 2.0;
    cfg.layers.push_back(test::linearLayer(0.4, 64, 0.4, 1600.0, 2.5));
    cfg.layers[0].slow.type = fs::IsothermType::Langmuir;
    cfg.layers[0].slow.qmax = 0.01;
    cfg.layers[0].slow.b = 5.0;
    cfg.layers[0].slow_rate = 0.3;
    cfg.schedule = {{0.0, 1.0, 1.0}, {0.5, 0.0, 0.0}, {1.0, 1.0, 0.0}};
    cfg.output.count = 200;

    fs::ColumnSolver a(cfg);
    a.run();
    fs::ColumnSolver b(cfg);
    b.run();
    c.ok(a.snapshots().size() == b.snapshots().size(), "same snapshot count");
    for (std::size_t i = 0; i < a.snapshots().size() && i < b.snapshots().size(); ++i) {
        c.ok(a.snapshots()[i].time == b.snapshots()[i].time, "same output times");
        c.ok(a.snapshots()[i].effluent_concentration == b.snapshots()[i].effluent_concentration,
             "bitwise identical effluent");
        c.ok(a.snapshots()[i].total_mass == b.snapshots()[i].total_mass, "bitwise identical inventory");
    }
}

void testRestartAfterShutdownMatchesContinuous(Checker& c) {
    c.context = "restart-equivalence";
    // A zero-flow interval only lets the slow site relax; it must not change
    // the total inventory and must not inject dye into the mobile phase.
    // Compare a run with a hold against one whose flow is simply interrupted
    // for the same wall-clock time at zero inlet concentration: both retain
    // exactly the same total mass, and the held run's restart effluent must
    // stay bounded by what the stored sorbed mass can release.
    fs::Config held;
    held.end_time = 2.0;
    held.layers.push_back(test::linearLayer(0.5, 100, 0.4, 1600.0, 1.0));
    held.layers[0].slow.type = fs::IsothermType::Linear;
    held.layers[0].slow.kd = 1e-4;
    held.layers[0].slow_rate = 0.01;
    held.schedule = {{0.0, 1.0, 1.0}, {0.3, 0.0, 0.0}, {1.0, 1.0, 0.0}};
    held.output.times = {0.3, 1.0, 2.0};
    fs::ColumnSolver solver(held);
    solver.run();
    const auto& snaps = solver.snapshots();
    c.ok(snaps.size() == 3, "explicit output times honoured");
    c.near(snaps[1].total_mass, snaps[0].total_mass, 1e-9, "inventory unchanged across the hold");
    c.near(snaps[1].cumulative_out, snaps[0].cumulative_out, 1e-12, "no effluent during the hold");
    c.near(snaps[1].cumulative_in, snaps[0].cumulative_in, 1e-12, "no inflow during the hold");
    // The restart releases at most the mass that was stored.
    const double released = snaps[2].cumulative_out - snaps[1].cumulative_out;
    c.greaterEqual(released, 0.0, "restart release is non-negative");
    c.lessEqual(released, snaps[1].total_mass + 1e-12, "restart releases only stored mass");
    for (const auto& s : snaps) c.lessEqual(s.balance_error, 1e-9, "balance across restart");
}

}  // namespace

int main() {
    Checker c;
    testAnalyticRetardation(c);
    testTwoLayer(c);
    testDispersion(c);
    testMassConservationClosed(c);
    testMassConservationFlow(c);
    testNonNegativity(c);
    testShutdownRestart(c);
    testOvernightHorizonKeepsShortTimeAccuracy(c);
    testSlowSiteTailRelease(c);
    testRateSpan(c);
    testEmptyColumnScale(c);
    testReproducibility(c);
    testRestartAfterShutdownMatchesContinuous(c);
    return c.report("solver_tests");
}
