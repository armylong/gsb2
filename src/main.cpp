// Command line driver: reads a JSON description of the column and writes the
// breakthrough curve, the phase inventories and the mass balance to disk.
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

#include "filtersand/config.hpp"
#include "filtersand/json.hpp"
#include "filtersand/solver.hpp"

namespace {

std::string usage() {
    return "usage: filtersand_cli <config.json> [--csv out.csv] [--profiles out.csv]\n"
           "       filtersand_cli --print-example\n";
}

std::string example() {
    return R"JSON({
  "end_time": 20.0,
  "max_step": 0.02,
  "cfl": 1.0,
  "diffusion_cfl": 2.0,
  "layers": [
    {
      "name": "fine sand",
      "length": 0.10,
      "cells": 40,
      "area": 0.002,
      "porosity": 0.38,
      "bulk_density": 1500.0,
      "dispersivity": 0.001,
      "molecular_diffusivity": 1e-9,
      "fast": {"type": "langmuir", "qmax": 0.004, "b": 12.0},
      "slow": {"type": "linear", "kd": 1.2e-5},
      "slow_rate": 0.002
    },
    {
      "name": "coarse sand",
      "length": 0.15,
      "cells": 30,
      "area": 0.002,
      "porosity": 0.42,
      "bulk_density": 1500.0,
      "dispersivity": 0.002,
      "molecular_diffusivity": 1e-9,
      "fast": {"type": "linear", "kd": 3.0e-6},
      "slow": {"type": "linear", "kd": 5.0e-6},
      "slow_rate": 0.0005
    }
  ],
  "schedule": [
    {"time": 0.0,   "flow": 1.0e-6, "inlet_concentration": 1.0},
    {"time": 5.0,   "flow": 1.0e-6, "inlet_concentration": 0.0},
    {"time": 8.0,   "flow": 0.0,    "inlet_concentration": 0.0},
    {"time": 12.0,  "flow": 1.0e-6, "inlet_concentration": 0.0},
    {"time": 14.0,  "flow": 1.0e-6, "inlet_concentration": 1.0}
  ],
  "output": {"count": 200, "profile_times": [5.0, 12.0, 20.0]}
}
)JSON";
}

}  // namespace

int main(int argc, char** argv) {
    std::string config_path;
    std::string csv_path;
    std::string profile_path;
    for (int i = 1; i < argc; ++i) {
        const std::string arg = argv[i];
        if (arg == "--print-example") {
            std::cout << example();
            return 0;
        } else if (arg == "--help" || arg == "-h") {
            std::cout << usage();
            return 0;
        } else if (arg == "--csv" && i + 1 < argc) {
            csv_path = argv[++i];
        } else if (arg == "--profiles" && i + 1 < argc) {
            profile_path = argv[++i];
        } else if (!arg.empty() && arg[0] == '-') {
            std::cerr << "unknown option '" << arg << "'\n" << usage();
            return 2;
        } else if (config_path.empty()) {
            config_path = arg;
        } else {
            std::cerr << "unexpected argument '" << arg << "'\n" << usage();
            return 2;
        }
    }
    if (config_path.empty()) {
        std::cerr << usage();
        return 2;
    }

    try {
        const fs::Config cfg = fs::loadConfigFile(config_path);
        fs::ColumnSolver solver(cfg);
        // Stream to disk instead of retaining every snapshot and profile.
        std::ofstream csv;
        std::ofstream prof;
        std::size_t csv_rows = 0;
        std::size_t profile_rows = 0;
        if (!csv_path.empty()) {
            csv.open(csv_path);
            if (!csv) throw std::runtime_error("cannot open " + csv_path);
            csv << "time,effluent_concentration,outlet_mass_rate,flow,cumulative_in,cumulative_out,"
                   "inlet_volume,outlet_volume,total_water,total_fast,total_slow,total_mass,balance_error";
            for (std::size_t li = 0; li < cfg.layers.size(); ++li) {
                csv << ",layer" << li << "_water,layer" << li << "_fast,layer" << li << "_slow";
            }
            csv << "\n";
            csv << std::setprecision(17);
        }
        if (!profile_path.empty()) {
            prof.open(profile_path);
            if (!prof) throw std::runtime_error("cannot open " + profile_path);
            prof << "time,x,water_concentration,fast_sorbed,slow_sorbed\n";
            prof << std::setprecision(17);
        }
        solver.setSnapshotCallback([&](const fs::Snapshot& s) {
            if (!csv.is_open()) return;
            csv << s.time << ',' << s.effluent_concentration << ',' << s.outlet_mass_rate << ',' << s.flow
                << ',' << s.cumulative_in << ',' << s.cumulative_out << ',' << s.inlet_volume << ','
                << s.outlet_volume << ',' << s.total_water << ',' << s.total_fast << ',' << s.total_slow
                << ',' << s.total_mass << ',' << s.balance_error;
            for (const auto& layer : s.layers) {
                csv << ',' << layer.water << ',' << layer.fast << ',' << layer.slow;
            }
            csv << "\n";
            ++csv_rows;
        });
        if (!profile_path.empty()) {
            solver.setProfileCallback([&](const fs::Snapshot& s) {
                for (std::size_t i = 0; i < s.x.size(); ++i) {
                    prof << s.time << ',' << s.x[i] << ',' << s.water_concentration[i] << ','
                         << s.fast_sorbed[i] << ',' << s.slow_sorbed[i] << "\n";
                    ++profile_rows;
                }
            });
        }
        solver.run();
        const auto& snaps = solver.snapshots();

        double max_balance = 0.0;
        double min_c = 0.0;
        for (const auto& s : snaps) {
            max_balance = std::max(max_balance, s.balance_error);
            min_c = std::min(min_c, s.effluent_concentration);
        }
        const auto& st = solver.stats();
        std::printf("cells=%d snapshots=%zu steps=%lld balance_error=%.3e min_effluent=%.3e "
                    "newton=%lld failures=%lld rejected=%lld\n",
                    solver.cells(), snaps.size(), st.steps, max_balance, min_c, st.newton_iterations,
                    st.newton_failures, st.rejected_steps);
        std::printf("time_step_range=[%.3e, %.3e] relative_step_error=[%.3e, %.3e]\n",
                    st.min_time_step, st.max_time_step, st.min_relative_time_error,
                    st.max_relative_time_error);
        std::printf("mass_initial=%.17g mass_final=%.17g cumulative_in=%.17g cumulative_out=%.17g\n",
                    solver.initialMass(), solver.currentMass(), snaps.back().cumulative_in,
                    snaps.back().cumulative_out);
        if (csv.is_open()) csv.close();
        if (prof.is_open()) prof.close();
        if (!csv_path.empty()) std::printf("wrote %zu rows to %s\n", csv_rows, csv_path.c_str());
        if (!profile_path.empty()) std::printf("wrote %zu profile rows to %s\n", profile_rows, profile_path.c_str());
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "error: " << e.what() << "\n";
        return 1;
    }
}
