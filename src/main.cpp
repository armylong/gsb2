// swe - 1D/2D shallow-water equation solver with well-balanced hydrostatic
// reconstruction, wet/dry handling, HLL/HLLC fluxes and SSP-RK3 time stepping.
//
// Usage:
//   swe <command> [options]
// Commands:
//   wb1d      1D lake-at-rest over bump / dry-island topography
//   wb2d      2D lake-at-rest over complex terrain with dry islands
//   db1d      1D dam break vs Ritter (dry) and Stoker (wet) analytic solutions
//   db2d      2D full-width dam break (vs Ritter) and partial breach
//   conv1d    1D smooth manufactured-wave convergence study
//   conv2d    2D smooth manufactured-wave convergence study
//   terrain2d 2D complex terrain with inflow and dry-island routing
//   bc1d      Boundary-condition checks (reflect / inflow / open)
//   all       Run every scenario (used by scripts/verify.py)
//   help      Print this help
//
// Common options:
//   --nx N --ny N   grid resolution (scenario defaults otherwise)
//   --T T           final time
//   --cfl C         CFL number (default 0.45; convergence studies use 0.35)
//   --limiter m     minmod (default) | vanleer | none (linear, 2nd order)
//   --riemann r     hll (default, positivity-safe) | hllc
//   --case c        scenario-specific case (e.g. wb1d: bump|island|all;
//                   db2d: fullwidth|breach)
//   --out DIR       write CSV/VTK snapshots into DIR
//   --quick         small/fast configuration for smoke tests
#include "swe/scenarios2d.hpp"

#include <cstdio>
#include <cstring>
#include <functional>
#include <string>

using namespace swe;

static void printHelp() {
  std::printf(
      "swe: 1D/2D shallow water solver (MUSCL + hydrostatic reconstruction +\n"
      "HLL/HLLC + SSP-RK3, well-balanced, wet/dry, mass conserving)\n\n"
      "Commands:\n"
      "  wb1d       lake at rest on bump / dry-island terrain (machine-precision WB)\n"
      "  wb2d       2D complex terrain with exposed dry islands\n"
      "  db1d       Ritter dry-bed + Stoker wet-bed dam break vs analytic\n"
      "  db2d       2D full-width dam break + partial dam breach\n"
      "  conv1d     1D manufactured smooth solution convergence\n"
      "  conv2d     2D manufactured smooth solution convergence\n"
      "  terrain2d  inflow over complex terrain with dry islands\n"
      "  bc1d       reflect / inflow / open boundary checks\n"
      "  all        run all scenarios\n"
      "  help       show this help\n\n"
      "Options: --nx N --ny N --T t --cfl c --limiter minmod|vanleer|none\n"
      "         --riemann hll|hllc --case name --out dir --quick\n");
}

int main(int argc, char** argv) {
  const Options o = parseArgs(argc, argv);
  const std::string& cmd = o.cmd;
  if (cmd.empty() || cmd == "help" || cmd == "-h" || cmd == "--help") {
    printHelp();
    return cmd.empty() ? 0 : 0;
  }

  int rc = 0;
  auto run = [&](const char* name, std::function<int(const Options&)> fn) {
    std::printf("\n======================================================================\n"
                "SCENARIO %s\n"
                "======================================================================\n",
                name);
    int r = fn(o);
    if (r != 0) rc = 1;
  };

  if (cmd == "wb1d") rc = scenarioWB1D(o);
  else if (cmd == "wb2d") rc = scenarioWB2D(o);
  else if (cmd == "db1d") rc = scenarioDB1D(o);
  else if (cmd == "db2d") rc = scenarioDB2D(o);
  else if (cmd == "conv1d") rc = scenarioConv1D(o);
  else if (cmd == "conv2d") rc = scenarioConv2D(o);
  else if (cmd == "terrain2d") rc = scenarioTerrain2D(o);
  else if (cmd == "bc1d") rc = scenarioBC1D(o);
  else if (cmd == "all") {
    run("wb1d", scenarioWB1D);
    run("wb2d", scenarioWB2D);
    run("db1d", scenarioDB1D);
    run("db2d", scenarioDB2D);
    run("conv1d", scenarioConv1D);
    run("conv2d", scenarioConv2D);
    run("terrain2d", scenarioTerrain2D);
    run("bc1d", scenarioBC1D);
    std::printf("\nALL SCENARIOS DONE, overall rc=%d\n", rc);
  } else {
    std::fprintf(stderr, "unknown command: %s (try 'swe help')\n", cmd.c_str());
    return 2;
  }
  return rc;
}
