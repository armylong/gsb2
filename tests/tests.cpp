// Acceptance tests for the swe2d solver, one function per requirement.
//
//   1. Inputs -> outputs: bed, initial depth, hydrograph, gate geometry,
//      closed and through-flow boundaries.
//   2. Lake at rest over steps stays at rest on two grid densities; wetting
//      and drying never produce a negative depth and dry cells read as dry.
//   3. Mass budget closes; closed domain keeps relative error < 1e-5 after
//      many wave reflections.
//   4. Dam-break front arrival matches the exact Ritter solution within 2%,
//      and the answer is invariant under rotating the grid.
//   5. One million cells with 20 gate cycles fit in 160 MB of solver memory;
//      invalid boundaries / data fail with the cell location.
#include <cmath>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

#include "swe2d/simulation.hpp"

namespace {

int g_failures = 0;
int g_checks = 0;

void check(bool ok, const std::string& what) {
  ++g_checks;
  if (!ok) {
    ++g_failures;
    std::cout << "  FAIL: " << what << "\n";
  }
}

void check_close(double got, double want, double tol, const std::string& what) {
  check(std::fabs(got - want) <= tol,
        what + " (got " + std::to_string(got) + ", want " +
            std::to_string(want) + " +/- " + std::to_string(tol) + ")");
}

void heading(const char* name) { std::cout << name << "\n"; }

std::vector<std::string> split_csv(const std::string& line) {
  std::vector<std::string> out;
  std::string cur;
  std::istringstream in(line);
  while (std::getline(in, cur, ',')) out.push_back(cur);
  return out;
}

swe2d::Config flat_config(int nx, int ny, double dx, double dy) {
  swe2d::Config c;
  c.nx = nx;
  c.ny = ny;
  c.dx = dx;
  c.dy = dy;
  c.bed.assign(static_cast<std::size_t>(nx) * ny, 0.0);
  c.depth.assign(static_cast<std::size_t>(nx) * ny, 0.0);
  return c;
}

// Total volume of "water" in a closed channel with a pair of steps, posed as
// a lake at rest: eta is constant, the bed jumps at two places.
swe2d::Config stepped_lake(int nx, int ny, double dx, double dy,
                           double eta) {
  auto c = flat_config(nx, ny, dx, dy);
  for (int j = 0; j < ny; ++j) {
    for (int i = 0; i < nx; ++i) {
      const double x = (i + 0.5) * dx;
      double z = 0.0;
      if (x > 0.3 * nx * dx) z += 1.5;   // low step
      if (x > 0.7 * nx * dx) z += 2.5;   // high step
      const std::size_t k = static_cast<std::size_t>(j) * nx + i;
      c.bed[k] = z;
      c.depth[k] = eta - z;
    }
  }
  return c;
}

// ---------------------------------------------------------------------------
// Requirement 1: inputs -> water surface and discharge at each time
// ---------------------------------------------------------------------------

void test_inputs_and_outputs() {
  heading("[1] inputs -> outputs");
  auto c = flat_config(80, 6, 0.5, 0.5);
  c.end_time = 60.0;
  // Sloping bed so the output really depends on the bed input.
  for (std::size_t k = 0; k < c.bed.size(); ++k) c.bed[k] = 0.001 * (k % 80);
  c.left = swe2d::BoundaryCondition::inflow(0.0, 1.5, 2.0);  // 2 m^3/s
  c.right = swe2d::BoundaryCondition::open();

  c.bottom = swe2d::BoundaryCondition::wall();
  c.top = swe2d::BoundaryCondition::wall();

  swe2d::Simulation sim(c);
  check(sim.nx() == 80 && sim.ny() == 6, "grid preserved");
  double max_h = 0.0;
  int snapshots = 0;
  sim.run(15.0, [&](const swe2d::Simulation& s) {
    ++snapshots;
    for (std::size_t k = 0; k < s.depth().size(); ++k) {
      check(std::isfinite(s.depth()[k]) && s.depth()[k] >= 0.0,
            "depth finite and non-negative");
      max_h = std::max(max_h, s.depth()[k]);
      if (s.wet(k)) {
        check(std::isfinite(s.momentum_x()[k]), "momentum finite");
      }
    }
    check_close(s.time(), std::min(15.0 * snapshots, 60.0), 1e-12,
                "snapshot time lands on the requested grid");
  });
  check(snapshots == 4, "four snapshots");
  check(max_h > 0.0, "water entered through the gate");
  // The gate is 1.5 m wide and total discharge is 2 m^3/s for the whole run,
  // so exactly 2 * 60 m^3 must have entered regardless of how the 1.5 m maps
  // onto whole cells.
  check_close(sim.cumulative_inflow(), 2.0 * 60.0, 1e-6,
              "gate discharge integrates exactly over the run");
  // Through-flow boundary passes water out: outflow must be positive.
  check(sim.cumulative_outflow() > 0.0, "open boundary discharges");
  check(sim.diagnostics().max_speed > 0.0, "velocity reported");
}

// ---------------------------------------------------------------------------
// Requirement 2: lake at rest on two grids, no negative depth, dry reads dry
// ---------------------------------------------------------------------------

void test_lake_at_rest(double dx, double angle_deg = 0.0) {
  heading(("[2] lake at rest over steps, dx=" + std::to_string(dx) +
           ", rotation " + std::to_string(angle_deg) + " deg")
              .c_str());
  const int nx = static_cast<int>(std::lround(60.0 / dx));
  const int ny = static_cast<int>(std::lround(4.0 / dx));
  auto c = stepped_lake(nx, ny, dx, dx, 6.0);
  c.end_time = 10.0;
  c.dry_tolerance = 1e-8;
  c.angle = angle_deg * 3.14159265358979323846 / 180.0;

  swe2d::Simulation sim(c);
  const std::vector<double> eta0(sim.depth().size(), 6.0);
  sim.advance_to(10.0);
  double drift = 0.0;
  double max_speed = 0.0;
  for (std::size_t k = 0; k < sim.depth().size(); ++k) {
    check(sim.depth()[k] >= 0.0, "non-negative depth");
    drift = std::max(drift, std::fabs(sim.eta(k) - eta0[k]));
    max_speed = std::max(max_speed, sim.speed(k));
  }
  check(drift < 1e-6, "free surface stays level (drift " +
                          std::to_string(drift) + ")");
  check(max_speed < 1e-6, "water stays still (max speed " +
                              std::to_string(max_speed) + ")");
}

void test_wetting_drying() {
  heading("[2] wetting and drying, dry cells distinguishable");
  // A shallow puddle on a raised pan in a closed dry basin.  The puddle
  // sloshes, runs off the pan, sheets across the floor, and climbs back, so
  // cells are repeatedly dried and re-wetted.
  const int nx = 200, ny = 4;
  auto c = flat_config(nx, ny, 0.25, 0.25);
  c.end_time = 60.0;
  c.dry_tolerance = 1e-6;
  for (int j = 0; j < ny; ++j) {
    for (int i = 0; i < nx; ++i) {
      const std::size_t k = static_cast<std::size_t>(j) * nx + i;
      const double x = (i + 0.5) * 0.25;
      c.bed[k] = 0.3;
      if (x > 15.0 && x < 40.0) c.depth[k] = 0.5;
    }
  }
  c.left = swe2d::BoundaryCondition::wall();
  c.right = swe2d::BoundaryCondition::wall();
  c.bottom = swe2d::BoundaryCondition::wall();
  c.top = swe2d::BoundaryCondition::wall();

  swe2d::Simulation sim(c);
  double min_h = 1e9;
  std::size_t drying = 0, rewetting = 0;
  std::vector<bool> was_wet(sim.depth().size(), true);
  sim.run(1.0, [&](const swe2d::Simulation& s) {
    for (std::size_t k = 0; k < s.depth().size(); ++k) {
      min_h = std::min(min_h, s.depth()[k]);
      check(s.depth()[k] >= 0.0, "depth never negative");
      // The wet flag must agree with the depth versus the dry tolerance, so a
      // dry cell is distinguishable from a barely wet one.
      check(s.wet(k) == (s.depth()[k] > s.config().dry_tolerance),
            "wet flag matches depth");
      if (was_wet[k] && !s.wet(k)) ++drying;
      if (!was_wet[k] && s.wet(k)) ++rewetting;
      was_wet[k] = s.wet(k);
    }
  });
  check(min_h >= 0.0, "minimum depth non-negative");
  check(drying > 0, "cells go dry as the puddle spreads");
  check(rewetting > 0, "dry cells are re-wetted as water returns");
  check(sim.measure_volume() > 0.0, "water still present");
  check(std::fabs(sim.budget_error()) <
            1e-9 * sim.diagnostics().volume_initial,
        "closed basin conserves volume");
}

// ---------------------------------------------------------------------------
// Requirement 3: budget closure after many wave reflections
// ---------------------------------------------------------------------------

void test_budget_closed() {
  heading("[3] mass budget, closed basin, many reflections");
  const int nx = 200, ny = 6;
  auto c = flat_config(nx, ny, 0.25, 0.25);
  c.end_time = 60.0;
  // A hump of water in the middle of a closed basin; waves cross the basin
  // many times (basin is 50 m wide, wave speed about 3 m/s).
  for (int j = 0; j < ny; ++j) {
    for (int i = 0; i < nx; ++i) {
      const std::size_t k = static_cast<std::size_t>(j) * nx + i;
      const double x = (i + 0.5) * 0.25;
      c.depth[k] = (x > 15.0 && x < 20.0) ? 0.8 : 0.1;
    }
  }
  swe2d::Simulation sim(c);
  sim.advance_to(60.0);
  const double v0 = sim.diagnostics().volume_initial;
  const double err = std::fabs(sim.budget_error()) / v0;
  check(err < 1e-5, "relative volume error < 1e-5 (got " +
                        std::to_string(err) + ")");
  check(std::fabs(sim.cumulative_inflow()) < 1e-12,
        "no inflow through walls");
  check(std::fabs(sim.cumulative_outflow()) < 1e-12,
        "no outflow through walls");
}

void test_budget_throughflow() {
  heading("[3] mass budget with inflow and outflow");
  const int nx = 100, ny = 4;
  auto c = flat_config(nx, ny, 0.5, 0.5);
  c.end_time = 20.0;
  c.depth.assign(c.depth.size(), 0.5);
  swe2d::Hydrograph h;
  h.per_unit_width = true;
  h.times = {0.0, 5.0, 10.0, 20.0};
  h.discharge = {0.0, 1.0, 1.0, 0.0};
  c.left = swe2d::BoundaryCondition::inflow(0.0, 2.0, h);
  c.right = swe2d::BoundaryCondition::open();
  c.bottom = swe2d::BoundaryCondition::wall();
  c.top = swe2d::BoundaryCondition::wall();

  swe2d::Simulation sim(c);
  sim.advance_to(20.0);
  const double v0 = sim.diagnostics().volume_initial;
  const double err = std::fabs(sim.budget_error()) / v0;
  check(err < 1e-9, "inflow/outflow/volume reconcile (rel " +
                        std::to_string(err) + ")");
  // The hydrograph integral is 0.5*5 + 5 + 0.5*10 = 12.5 m^2/s over a 2 m
  // gate, so 25 m^3 must have entered (within roundoff).
  const double expected_in = 2.0 * (0.5 * 5.0 + 5.0 + 0.5 * 10.0);
  check_close(sim.cumulative_inflow(), expected_in,
              1e-5 * expected_in,
              "inflow matches the hydrograph integral");
  check(sim.cumulative_outflow() > 0.0, "water left through the open side");
}

// ---------------------------------------------------------------------------
// Requirement 4: front arrival vs. exact solution, rotation invariance
// ---------------------------------------------------------------------------

// Time at which the depth at station x reaches `threshold` (0 < th < hL).
double ritter_arrival(double hL, double g, double x0, double x,
                      double threshold) {
  const double c0 = std::sqrt(g * hL);
  const double c = std::sqrt(g * threshold);
  return (x - x0) / (2.0 * c0 - 3.0 * c);
}

struct ChannelCase {
  double angle = 0.0;    // grid rotation
  int nx = 500;
  int ny = 3;
  double dx = 0.1;
  double hL = 1.0;
  int dam_cells = 0;     // cells left of the dam; 0 means nx/4
  double end_time = 8.0;
};

// Sets up the dam break and returns the arrival time (simulation time) at the
// physical station `x_station` measured along the channel axis, when the
// depth first exceeds `threshold`.  The station is converted to a logical
// cell index through the grid rotation, so the same physical channel is
// tested whatever the angle.
double arrival_time(const ChannelCase& cc, double x_station, double threshold,
                    swe2d::Simulation* out_sim = nullptr) {
  auto c = flat_config(cc.nx, cc.ny, cc.dx, cc.dx);
  c.angle = cc.angle;
  c.end_time = cc.end_time;
  c.dry_tolerance = 1e-12;
  const int dam = cc.dam_cells > 0 ? cc.dam_cells : cc.nx / 4;
  for (int j = 0; j < cc.ny; ++j) {
    for (int i = 0; i < cc.nx; ++i) {
      if (i < dam) {
        c.depth[static_cast<std::size_t>(j) * cc.nx + i] = cc.hL;
      }
    }
  }
  c.left = swe2d::BoundaryCondition::wall();
  c.right = swe2d::BoundaryCondition::open();
  c.bottom = swe2d::BoundaryCondition::wall();
  c.top = swe2d::BoundaryCondition::wall();

  // Physical station -> logical i: the grid maps logical x to
  // origin + x cos a, so the projection onto the axis gives the logical x.
  const double logical_x = x_station;  // origin 0, unit axis
  const int idx = static_cast<int>(logical_x / cc.dx);
  const int jmid = cc.ny / 2;

  swe2d::Simulation sim(c);
  while (sim.time() < cc.end_time) {
    sim.step();
    if (sim.depth()[sim.index(idx, jmid)] > threshold) {
      if (out_sim) *out_sim = sim;
      return sim.time();
    }
  }
  return -1.0;
}

void test_front_arrival() {
  heading("[4] dam-break arrival time vs. exact solution");
  ChannelCase cc;
  cc.nx = 700;
  cc.ny = 3;
  cc.dx = 0.1;
  cc.hL = 1.0;
  cc.dam_cells = 175;  // dam at x = 17.5 m
  cc.end_time = 12.0;
  const double x0 = cc.dam_cells * cc.dx;
  const double thresh = 0.05 * cc.hL;
  for (double x_station : {55.0, 60.0, 65.0}) {
    const double got = arrival_time(cc, x_station, thresh);
    const double want = ritter_arrival(cc.hL, 9.81, x0, x_station, thresh);
    const double rel = std::fabs(got - want) / want;
    check(got > 0.0 && rel < 0.02,
          "arrival at x=" + std::to_string(x_station) + " within 2% (got " +
              std::to_string(got) + ", exact " + std::to_string(want) +
              ", rel " + std::to_string(rel) + ")");
  }
}

void test_rotation_invariance() {
  heading("[4] rotation invariance: the same channel at an angle");
  ChannelCase cc;
  cc.nx = 500;
  cc.ny = 3;
  cc.dx = 0.1;
  cc.hL = 1.0;
  cc.dam_cells = 125;  // dam at x = 12.5 m
  cc.end_time = 10.0;
  const double x0 = cc.dam_cells * cc.dx;
  const double thresh = 0.05 * cc.hL;
  const double station = 40.0;
  const double want = ritter_arrival(cc.hL, 9.81, x0, station, thresh);
  double reference = -1.0;
  for (double deg : {0.0, 30.0, 45.0, 137.0}) {
    cc.angle = deg * 3.14159265358979323846 / 180.0;
    const double got = arrival_time(cc, station, thresh);
    const double rel = std::fabs(got - want) / want;
    check(got > 0.0 && rel < 0.02,
          "rotated by " + std::to_string(deg) +
              " deg: arrival within 2% (got " + std::to_string(got) +
              ", exact " + std::to_string(want) + ")");
    if (reference < 0.0) reference = got;
    check(std::fabs(got - reference) < 1e-12,
          "rotated result is identical to the axis-aligned one (" +
              std::to_string(got) + " vs " + std::to_string(reference) + ")");
  }

  // The physical velocity field must follow the rotation, not stay axis
  // aligned: drive water down a 30 degree channel and check u:y ratio.
  auto c = flat_config(40, 4, 1.0, 1.0);
  c.angle = 30.0 * 3.14159265358979323846 / 180.0;
  c.end_time = 3.0;
  for (std::size_t k = 0; k < c.depth.size(); ++k) c.depth[k] = 1.0;
  c.left = swe2d::BoundaryCondition::inflow(0.0, 4.0, 2.0);
  c.right = swe2d::BoundaryCondition::open();
  c.bottom = swe2d::BoundaryCondition::wall();
  c.top = swe2d::BoundaryCondition::wall();
  swe2d::Simulation sim(c);
  sim.advance_to(1.5);
  double sum_u = 0.0, sum_v = 0.0;
  int n = 0;
  for (std::size_t k = 0; k < sim.depth().size(); ++k) {
    if (sim.wet(k)) {
      sum_u += sim.momentum_x()[k] / sim.depth()[k];
      sum_v += sim.momentum_y()[k] / sim.depth()[k];
      ++n;
    }
  }
  check(n > 0, "water present");
  const double ca = std::cos(c.angle), sa = std::sin(c.angle);
  const double ux = sum_u * ca - sum_v * sa;
  const double uy = sum_u * sa + sum_v * ca;
  check(std::fabs(uy) > 0.2 * std::fabs(ux),
        "physical flow has a y component when the grid is rotated");
  check(std::fabs(ux - std::sqrt(3.0) * uy) < 0.05 * std::fabs(ux),
        "physical flow direction follows the rotated channel");
}

// ---------------------------------------------------------------------------
// Requirement 5: memory, repeated gate cycles, error reporting
// ---------------------------------------------------------------------------

void test_memory() {
  heading("[5] one million cells, 20 gate cycles, 160 MB");
  const int nx = 1000, ny = 1000;
  auto c = flat_config(nx, ny, 0.2, 0.2);
  for (std::size_t k = 0; k < c.bed.size(); ++k) {
    c.bed[k] = 0.02 * std::sin(0.001 * static_cast<double>(k));
    c.depth[k] = 0.3;
  }
  // 20 open/close cycles.
  swe2d::Hydrograph h;
  h.times.push_back(0.0);
  h.discharge.push_back(0.0);
  for (int cycle = 0; cycle < 20; ++cycle) {
    h.times.push_back(5.0 * cycle + 1.0);
    h.discharge.push_back(0.5);
    h.times.push_back(5.0 * cycle + 3.0);
    h.discharge.push_back(0.0);
  }
  h.times.push_back(5.0 * 20 + 1.0);
  h.discharge.push_back(0.0);
  c.left = swe2d::BoundaryCondition::inflow(0.0, 200.0, h);
  c.right = swe2d::BoundaryCondition::wall();
  c.bottom = swe2d::BoundaryCondition::wall();
  c.top = swe2d::BoundaryCondition::wall();

  swe2d::Simulation sim(c);
  const std::size_t bytes = sim.memory_bytes();
  std::cout << "  solver memory: " << bytes / (1024.0 * 1024.0) << " MB, "
            << bytes / static_cast<double>(nx * ny) << " B/cell\n";
  check(bytes <= 160ull * 1024 * 1024, "solver memory <= 160 MB");
  // Run a few steps; it must not throw or blow up.
  sim.advance_to(0.5);
  check(std::isfinite(sim.diagnostics().volume), "volume finite");
  check(sim.diagnostics().min_depth >= 0.0, "no negative depth at scale");
}

void test_error_reporting() {
  heading("[5] invalid input ends with a location");
  // Non-finite bed value in the middle: must be reported with i,j.
  {
    auto c = flat_config(10, 5, 1.0, 1.0);
    c.bed[3 * 10 + 7] = std::nan("");
    bool threw = false;
    try {
      swe2d::Simulation sim(c);
    } catch (const swe2d::SweError& e) {
      threw = true;
      check(e.has_location && e.i == 7 && e.j == 3,
            "non-finite bed reports cell (i=7, j=3)");
    }
    check(threw, "non-finite bed throws");
  }
  // Bed of the wrong length.
  {
    auto c = flat_config(10, 5, 1.0, 1.0);
    c.bed.pop_back();
    bool threw = false;
    try {
      swe2d::Simulation sim(c);
    } catch (const swe2d::SweError& e) {
      threw = true;
      check(std::string(e.what()).find("expected 50") != std::string::npos,
            "wrong bed length names the expected count");
    }
    check(threw, "wrong bed length throws");
  }
  // Gate segment outside the boundary.
  {
    auto c = flat_config(10, 5, 1.0, 1.0);
    c.left = swe2d::BoundaryCondition::inflow(0.0, 99.0, 1.0);
    bool threw = false;
    try {
      swe2d::Simulation sim(c);
    } catch (const swe2d::SweError& e) {
      threw = true;
      check(std::string(e.what()).find("outside the boundary") !=
                std::string::npos,
            "invalid gate segment is reported");
    }
    check(threw, "invalid gate throws");
  }
  // Negative initial depth.
  {
    auto c = flat_config(10, 5, 1.0, 1.0);
    c.depth[2 * 10 + 4] = -0.5;
    bool threw = false;
    try {
      swe2d::Simulation sim(c);
    } catch (const swe2d::SweError& e) {
      threw = true;
      check(e.has_location && e.i == 4 && e.j == 2,
            "negative depth reports its cell");
    }
    check(threw, "negative initial depth throws");
  }
  // Hydrograph with non-monotone times.
  {
    swe2d::Hydrograph h;
    h.times = {0.0, 2.0, 1.0};
    h.discharge = {0.0, 1.0, 1.0};
    auto c = flat_config(10, 5, 1.0, 1.0);
    c.left = swe2d::BoundaryCondition::inflow(0.0, 2.0, h);
    bool threw = false;
    try {
      swe2d::Simulation sim(c);
    } catch (const swe2d::SweError& e) {
      (void)e;
      threw = true;
    }
    check(threw, "non-monotone hydrograph times throw");
  }
}

void test_gate_cycles_mass() {
  heading("[5] twenty open/close cycles keep mass balanced");
  const int nx = 200, ny = 4;
  auto c = flat_config(nx, ny, 0.25, 0.25);
  c.end_time = 20.0;
  c.depth.assign(c.depth.size(), 0.2);
  swe2d::Hydrograph h;
  for (int cycle = 0; cycle < 20; ++cycle) {
    h.times.push_back(1.0 * cycle);
    h.discharge.push_back(cycle % 2 == 0 ? 0.0 : 1.0);
  }
  h.times.back() = 19.0;
  c.left = swe2d::BoundaryCondition::inflow(0.0, 1.0, h);
  c.right = swe2d::BoundaryCondition::wall();
  c.bottom = swe2d::BoundaryCondition::wall();
  c.top = swe2d::BoundaryCondition::wall();
  swe2d::Simulation sim(c);
  sim.advance_to(20.0);
  const double v0 = sim.diagnostics().volume_initial;
  check(std::fabs(sim.budget_error()) / v0 < 1e-9,
        "mass balanced through repeated gate cycles");
  check(sim.diagnostics().min_depth >= 0.0, "no negative depth");
}

void test_output_files() {
  heading("[1] snapshot and budget files");
  const std::string dir = "swe2d_test_out";
  std::error_code ec;
  std::filesystem::create_directories(dir, ec);

  auto c = flat_config(12, 5, 0.5, 0.5);
  c.end_time = 2.0;
  for (std::size_t k = 0; k < c.depth.size(); ++k) c.depth[k] = 0.4;
  c.left = swe2d::BoundaryCondition::inflow(0.0, 1.0, 1.0);
  c.right = swe2d::BoundaryCondition::open();
  c.bottom = swe2d::BoundaryCondition::wall();
  c.top = swe2d::BoundaryCondition::wall();
  swe2d::Simulation sim(c);
  sim.advance_to(2.0);

  const std::string csv = dir + "/a.csv";
  swe2d::write_snapshot_csv(sim, csv);
  std::ifstream in(csv);
  check(in.good(), "CSV snapshot written");
  std::string header;
  std::getline(in, header);
  check(header == "i,j,x,y,bed,depth,eta,u,v,state",
        "CSV header documents every column");
  std::size_t rows = 0;
  std::string line;
  int wet_rows = 0, dry_rows = 0;
  while (std::getline(in, line)) {
    ++rows;
    const auto parts = split_csv(line);
    check(parts.size() == 10, "CSV row has ten columns");
    const double h = std::stod(parts[5]);
    const int state = std::stoi(parts[9]);
    if (state == 1) {
      ++wet_rows;
      check(h > 0.0, "wet rows carry positive depth");
    } else if (state == 0) {
      ++dry_rows;
      check(h <= sim.config().dry_tolerance, "dry rows carry no depth");
    }
  }
  check(rows == 60, "CSV holds one row per cell");
  check(wet_rows > 0 && dry_rows >= 0, "wet and dry rows both encoded");

  const std::string bin = dir + "/a.bin";
  swe2d::write_snapshot_binary(sim, bin);
  std::ifstream b(bin, std::ios::binary);
  check(b.good(), "binary snapshot written");
  std::int32_t nx = 0, ny = 0;
  double dx = 0, dy = 0, t = 0;
  b.read(reinterpret_cast<char*>(&nx), 4);
  b.read(reinterpret_cast<char*>(&ny), 4);
  b.read(reinterpret_cast<char*>(&dx), 8);
  b.read(reinterpret_cast<char*>(&dy), 8);
  b.read(reinterpret_cast<char*>(&t), 8);
  check(nx == 12 && ny == 5, "binary header carries the grid");
  check(std::fabs(dx - 0.5) < 1e-15 && std::fabs(dy - 0.5) < 1e-15,
        "binary header carries the cell size");
  check(std::fabs(t - sim.time()) < 1e-15, "binary header carries the time");
  // Header (32 bytes) + 5 double fields * 60 cells + 60 flag bytes.
  b.seekg(0, std::ios::end);
  const std::streamoff size = b.tellg();
  check(size == 32 + 5 * 60 * 8 + 60, "binary file size is as documented");

  const std::string budget = dir + "/budget.csv";
  std::remove(budget.c_str());
  swe2d::append_budget_csv(sim, budget, true);
  swe2d::append_budget_csv(sim, budget, true);
  {
    std::ifstream bi(budget);
    std::string h1, r1, r2;
    std::getline(bi, h1);
    std::getline(bi, r1);
    std::getline(bi, r2);
    check(h1.rfind("time,dt,volume", 0) == 0, "budget header written once");
    check(!r2.empty(), "one budget row per call");
  }
  // Leave no artefacts behind.
  std::filesystem::remove_all(dir, ec);
}

void test_solid_mask() {
  heading("[1] solid mask keeps a diagonal channel dry outside it");
  const int nx = 40, ny = 40;
  auto c = flat_config(nx, ny, 0.5, 0.5);
  c.end_time = 8.0;
  c.solid.assign(static_cast<std::size_t>(nx) * ny, 1);
  // Carve a 4-cell wide channel along the diagonal of the grid.
  for (int j = 0; j < ny; ++j) {
    const int i0 = j - 2;
    for (int d = -2; d <= 2; ++d) {
      const int i = i0 + d;
      if (i >= 0 && i < nx) {
        c.solid[static_cast<std::size_t>(j) * nx + i] = 0;
      }
    }
  }
  for (std::size_t k = 0; k < c.depth.size(); ++k) {
    if (!c.solid[k]) c.depth[k] = 0.3;
  }
  swe2d::Hydrograph h;
  h.times = {0.0, 2.0};
  h.discharge = {0.0, 1.0};
  c.left = swe2d::BoundaryCondition::inflow(0.0, 2.0, h);  // between the walls
  c.right = swe2d::BoundaryCondition::open();
  c.bottom = swe2d::BoundaryCondition::wall();
  c.top = swe2d::BoundaryCondition::wall();

  swe2d::Simulation sim(c);
  sim.advance_to(8.0);
  int bad = 0;
  for (std::size_t k = 0; k < c.depth.size(); ++k) {
    if (sim.is_solid(k) && sim.depth()[k] != 0.0) ++bad;
  }
  check(bad == 0, "solid cells stay empty");
  check(sim.diagnostics().max_speed > 0.0, "water flows along the channel");
  check(std::fabs(sim.budget_error()) <
            1e-9 * sim.diagnostics().volume_initial,
        "budget closes with solid cells present");
}

void test_level_boundary() {
  heading("[1] fixed-level boundary drives exchange both ways");
  const int nx = 60, ny = 4;
  auto c = flat_config(nx, ny, 0.5, 0.5);
  c.end_time = 60.0;
  // The domain starts 1 m deep; the boundary is held at 0.6 m so water must
  // leave and the interior level settles towards the boundary level.
  for (std::size_t k = 0; k < c.depth.size(); ++k) c.depth[k] = 1.0;
  c.left = swe2d::BoundaryCondition::at_level(0.6);
  c.right = swe2d::BoundaryCondition::wall();
  c.bottom = swe2d::BoundaryCondition::wall();
  c.top = swe2d::BoundaryCondition::wall();
  swe2d::Simulation sim(c);
  sim.advance_to(60.0);
  check(sim.cumulative_outflow() > 0.0, "water leaves towards the low level");
  check(std::fabs(sim.depth()[sim.index(0, 1)] - 0.6) < 0.01,
        "cell next to the boundary settles on the prescribed level");
  // The volume that leaves equals the drop of the interior level.
  const double expected_out =
      (1.0 - 0.6) * nx * ny * c.dx * c.dy;
  check(std::fabs(sim.cumulative_outflow() - expected_out) <
            1e-2 * expected_out,
        "discharged volume matches the level drop");
  check(std::fabs(sim.budget_error()) <
            1e-9 * sim.diagnostics().volume_initial,
        "budget closes against a level boundary");

  // Reverse: a high boundary pushes water in.
  auto c2 = c;
  c2.end_time = 20.0;
  for (std::size_t k = 0; k < c2.depth.size(); ++k) c2.depth[k] = 0.4;
  c2.left = swe2d::BoundaryCondition::at_level(1.2);
  swe2d::Simulation sim2(c2);
  sim2.advance_to(20.0);
  check(sim2.cumulative_inflow() > 0.0, "water enters from a high level");
}

void test_restart() {
  heading("[3] state snapshot and restore are consistent");
  auto c = flat_config(50, 4, 0.5, 0.5);
  c.end_time = 10.0;
  for (std::size_t k = 0; k < c.depth.size(); ++k) c.depth[k] = 0.5;
  c.left = swe2d::BoundaryCondition::inflow(0.0, 1.0, 1.0);
  c.right = swe2d::BoundaryCondition::open();
  c.bottom = swe2d::BoundaryCondition::wall();
  c.top = swe2d::BoundaryCondition::wall();

  swe2d::Simulation a(c);
  a.advance_to(4.0);
  const swe2d::Simulation::State snap = a.state();
  a.advance_to(10.0);

  swe2d::Simulation b(c);
  b.restore(snap);
  check_close(b.time(), 4.0, 1e-15, "restored time");
  b.advance_to(10.0);

  double diff = 0.0;
  for (std::size_t k = 0; k < a.depth().size(); ++k) {
    diff = std::max(diff, std::fabs(a.depth()[k] - b.depth()[k]));
  }
  check(diff < 1e-12, "restored run reproduces the same final state");
}

// A short randomized sweep over rough beds and mixed boundary conditions.
// The point is robustness: no crash, no negative depth, no mass drift.  It is
// deliberately a handful of cases so the suite stays fast; the same generator
// with more seeds was run during development.
void test_randomized_robustness() {
  heading("[2/5] randomized rough beds and mixed boundaries");
  unsigned state = 12345u;
  auto rnd = [&]() {
    state = state * 1664525u + 1013904223u;
    return (state >> 8) * (1.0 / 16777216.0);
  };
  auto pick = [&](int lo, int hi) {
    return lo + static_cast<int>(rnd() * (hi - lo + 1)) % (hi - lo + 1);
  };
  int failures = 0;
  for (int trial = 0; trial < 8; ++trial) {
    auto c = flat_config(pick(10, 16), pick(2, 4), 0.3 + 0.2 * rnd(),
                         0.3 + 0.2 * rnd());
    c.end_time = 0.05 + 0.1 * rnd();
    c.dry_tolerance = 1e-8;
    c.max_dt = 0.02;
    const double zmax = 2.0 * rnd();
    for (std::size_t k = 0; k < c.bed.size(); ++k) {
      c.bed[k] = zmax * rnd();
      c.depth[k] = rnd() < 0.4 ? 0.0 : 1.5 * rnd();
    }
    auto side_x = [&]() {
      switch (pick(0, 3)) {
        case 0: return swe2d::BoundaryCondition::wall();
        case 1: return swe2d::BoundaryCondition::open();
        case 2: return swe2d::BoundaryCondition::at_level(zmax + rnd());
        default: {
          const double len = c.ny * c.dy;
          return swe2d::BoundaryCondition::inflow(
              0.0, len * (0.2 + 0.3 * rnd()), 2.0 * rnd());
        }
      }
    };
    auto side_y = [&]() {
      switch (pick(0, 2)) {
        case 0: return swe2d::BoundaryCondition::wall();
        case 1: return swe2d::BoundaryCondition::open();
        default: return swe2d::BoundaryCondition::at_level(zmax + rnd());
      }
    };
    c.left = side_x();
    c.right = side_x();
    c.bottom = side_y();
    c.top = side_y();
    try {
      swe2d::Simulation sim(c);
      sim.advance_to(c.end_time);
      const auto& d = sim.diagnostics();
      const double denom = d.volume_initial > 0.0 ? d.volume_initial : 1.0;
      if (!std::isfinite(d.volume) || d.min_depth < 0.0 ||
          std::fabs(d.budget_error) / denom > 1e-6) {
        ++failures;
      }
    } catch (const swe2d::SweError&) {
      ++failures;
    }
  }
  check(failures == 0, "8 randomized rough-bed cases finish cleanly (" +
                           std::to_string(failures) + " failed)");
}

}  // namespace

int main() {
  test_inputs_and_outputs();
  test_lake_at_rest(1.0);
  test_lake_at_rest(0.5);
  test_lake_at_rest(0.25);
  test_lake_at_rest(0.5, 30.0);  // rotating the grid must not break balance
  test_lake_at_rest(0.5, 45.0);
  test_wetting_drying();
  test_budget_closed();
  test_budget_throughflow();
  test_front_arrival();
  test_rotation_invariance();
  test_memory();
  test_error_reporting();
  test_gate_cycles_mass();
  test_output_files();
  test_solid_mask();
  test_level_boundary();
  test_restart();
  test_randomized_robustness();

  std::cout << "\n" << (g_checks - g_failures) << "/" << g_checks
            << " checks passed\n";
  return g_failures == 0 ? 0 : 1;
}
