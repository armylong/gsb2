// swe2d-run: run one shallow-water case and write snapshots plus a mass
// budget log.
//
//   swe2d-run --case case.txt --out DIR [--every T] [--format csv|binary]
//            [--budget-every N] [--quiet]
//
// Output files are snap_<t>.csv (or .bin) at multiples of --every and a
// budget.csv with one row per output (or every N steps with --budget-every).
// Exit status is 0 on success, 1 on a solver/input error (the message and,
// for a field error, the cell index go to stderr), 2 on bad arguments.
#include <cstdio>
#include <exception>
#include <filesystem>
#include <iostream>
#include <string>
#include <vector>

#include "swe2d/simulation.hpp"

namespace {

void usage() {
  std::cerr <<
      "usage: swe2d-run --case FILE --out DIR [options]\n"
      "  --every T         snapshot interval in seconds (default: end only)\n"
      "  --format F        csv (default) or binary\n"
      "  --budget-every N  append a budget row every N steps\n"
      "  --quiet           no progress on stderr\n";
}

std::string format_time(double t) {
  char buf[64];
  std::snprintf(buf, sizeof(buf), "%012.4f", t);
  std::string s(buf);
  for (char& c : s) {
    if (c == '.') c = '_';
  }
  return s;
}

}  // namespace

int main(int argc, char** argv) {
  std::string case_path, out_dir, format = "csv";
  double every = 0.0;
  int budget_every = 0;
  bool quiet = false;

  for (int i = 1; i < argc; ++i) {
    const std::string a = argv[i];
    auto next = [&](const char* name) -> std::string {
      if (i + 1 >= argc) {
        std::cerr << "error: " << name << " needs a value\n";
        std::exit(2);
      }
      return argv[++i];
    };
    if (a == "--case") case_path = next("--case");
    else if (a == "--out") out_dir = next("--out");
    else if (a == "--every") {
      const std::string v = next("--every");
      try {
        every = std::stod(v);
      } catch (const std::exception&) {
        std::cerr << "error: --every needs a number, got '" << v << "'\n";
        return 2;
      }
    }
    else if (a == "--format") format = next("--format");
    else if (a == "--budget-every") {
      const std::string v = next("--budget-every");
      try {
        budget_every = std::stoi(v);
      } catch (const std::exception&) {
        std::cerr << "error: --budget-every needs an integer, got '" << v
                  << "'\n";
        return 2;
      }
    }
    else if (a == "--quiet") quiet = true;
    else if (a == "-h" || a == "--help") {
      usage();
      return 0;
    } else {
      std::cerr << "error: unknown argument '" << a << "'\n";
      usage();
      return 2;
    }
  }
  if (case_path.empty() || out_dir.empty()) {
    usage();
    return 2;
  }
  if (format != "csv" && format != "binary") {
    std::cerr << "error: --format must be csv or binary\n";
    return 2;
  }

  try {
    // Create the output directory (and parents) so a fresh run just works.
    std::error_code ec;
    std::filesystem::create_directories(out_dir, ec);
    if (ec) {
      std::cerr << "error: cannot create output directory '" << out_dir
                << "': " << ec.message() << "\n";
      return 1;
    }
    swe2d::Simulation sim(swe2d::load_case(case_path));
    const std::string budget = out_dir + "/budget.csv";
    std::remove(budget.c_str());
    swe2d::append_budget_csv(sim, budget, true);

    const int nx = sim.nx(), ny = sim.ny();
    if (!quiet) {
      std::cerr << "grid " << nx << "x" << ny << ", cells " << nx * ny
                << ", end " << sim.config().end_time << " s\n";
    }

    auto write = [&](const swe2d::Simulation& s) {
      const std::string stem = out_dir + "/snap_" + format_time(s.time());
      const std::string path = stem + (format == "csv" ? ".csv" : ".bin");
      if (format == "csv") {
        swe2d::write_snapshot_csv(s, path);
      } else {
        swe2d::write_snapshot_binary(s, path);
      }
      swe2d::append_budget_csv(s, budget, true);
      if (!quiet) {
        const auto& d = s.diagnostics();
        std::cerr << "t=" << d.time << " dt=" << d.dt
                  << " vol=" << d.volume << " budget_err=" << d.budget_error
                  << " min_h=" << d.min_depth << " wet=" << d.wet_cells
                  << " steps=" << d.steps << "\n";
      }
    };

    if (budget_every > 0) {
      // Step manually so a budget row can be written every N steps, while
      // snapshots still land on the regular grid.
      double next_snap = every > 0.0 ? std::min(every, sim.config().end_time)
                                     : sim.config().end_time;
      int steps = 0;
      while (sim.time() < sim.config().end_time) {
        if (every > 0.0) {
          sim.advance_to(next_snap);
          if (sim.time() >= next_snap) {
            write(sim);
            if (next_snap >= sim.config().end_time) break;
            next_snap = std::min(next_snap + every, sim.config().end_time);
          }
        } else {
          if (!sim.step()) break;
        }
        if (++steps % budget_every == 0) {
          swe2d::append_budget_csv(sim, budget, true);
        }
      }
      if (every <= 0.0) write(sim);
    } else {
      sim.run(every, write);
    }
    if (!quiet) {
      const auto& d = sim.diagnostics();
      std::cerr << "done: " << d.steps << " steps, final t=" << d.time
                << ", relative budget error "
                << (d.volume_initial > 0.0
                        ? std::abs(d.budget_error) / d.volume_initial
                        : std::abs(d.budget_error))
                << "\n";
    }
  } catch (const swe2d::SweError& e) {
    std::cerr << "error: " << e.what();
    if (e.has_location) std::cerr << " at i=" << e.i << " j=" << e.j;
    std::cerr << "\n";
    return 1;
  } catch (const std::exception& e) {
    std::cerr << "error: " << e.what() << "\n";
    return 1;
  }
  return 0;
}
