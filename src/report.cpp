#include "thermal/report.hpp"
#include "thermal/reference.hpp"

#include <cmath>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <sstream>

namespace thermal {

std::string jsonEscape(const std::string& s) {
    std::string out;
    out.reserve(s.size() + 8);
    for (char ch : s) {
        switch (ch) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\n': out += "\\n"; break;
            case '\t': out += "\\t"; break;
            default:
                if (static_cast<unsigned char>(ch) < 32) {
                    char buf[8];
                    std::snprintf(buf, sizeof(buf), "\\u%04x", ch);
                    out += buf;
                } else out += ch;
        }
    }
    return out;
}

namespace {

std::string num(double x, int prec = 12) {
    std::ostringstream o;
    o << std::setprecision(prec) << x;
    return o.str();
}

}  // namespace

std::string writeRunOutputs(const RunResult& res, const std::string& out_dir,
                            const std::string& tag) {
    namespace fs = std::filesystem;
    fs::create_directories(out_dir);

    const SimConfig& c = res.cfg;

    // ---- ledger CSV -------------------------------------------------------
    {
        std::ofstream f(out_dir + "/ledger_" + tag + ".csv");
        f << "cycle,heated,Q_in_J,Q_out_J,U_start_J,U_end_J,dU_J,"
             "closure_J,imbalance_rel,Tmax_K,Tmin_K\n";
        f << std::scientific << std::setprecision(10);
        for (const auto& l : res.ledger) {
            f << l.cycle << ',' << (l.heated ? 1 : 0) << ','
              << l.Q_in_J << ',' << l.Q_out_J << ',' << l.U_start_J << ','
              << l.U_end_J << ',' << l.dU_J << ',' << l.closure_J << ','
              << l.imbalance_rel << ',' << l.Tmax_K << ',' << l.Tmin_K << '\n';
        }
    }

    // ---- traces CSV (long format) ---------------------------------------
    {
        std::ofstream f(out_dir + "/traces_" + tag + ".csv");
        f << "probe,group,cycle,step,t_s,sweep_deg,table_coord_deg,T_K,T_C\n";
        f << std::fixed << std::setprecision(6);
        for (const auto& p : c.probes) {
            const auto it = res.traces.find(p.name);
            if (it == res.traces.end()) continue;
            for (const auto& s : it->second) {
                f << p.name << ',' << p.group << ',' << s.cycle << ',' << s.step << ','
                  << s.t_s << ',' << s.sweep_deg << ',' << s.table_coord_deg << ','
                  << s.T_K << ',' << (s.T_K - 273.15) << '\n';
            }
        }
    }

    // ---- summary JSON -----------------------------------------------------
    std::ostringstream j;
    j << "{\n";
    j << "  \"tag\": \"" << jsonEscape(tag) << "\",\n";
    j << "  \"name\": \"" << jsonEscape(c.name) << "\",\n";
    j << "  \"config\": {\n";
    j << "    \"r_in_m\": " << num(c.r_in_m) << ", \"r_out_m\": " << num(c.r_out_m)
      << ", \"thickness_m\": " << num(c.thickness_m) << ",\n";
    j << "    \"period_s\": " << num(c.period_s) << ", \"cycles\": " << c.cycles
      << ", \"cooldown_cycles\": " << c.cooldown_cycles << ",\n";
    j << "    \"theta_cells\": " << c.theta_cells << ", \"steps_per_cycle\": "
      << c.steps_per_cycle << ", \"stable_cycles\": " << c.stable_cycles << ",\n";
    j << "    \"angle_origin_deg\": " << num(c.angle_origin_deg)
      << ", \"mount_deg\": " << num(c.mount_deg) << ",\n";
    j << "    \"belt\": {\"center_deg\": " << num(c.belt.center_deg)
      << ", \"half_width_deg\": " << num(c.belt.half_width_deg)
      << ", \"flux_w_m2\": " << num(c.belt.flux_w_m2)
      << ", \"surface\": \"" << c.belt.surface << "\", \"shape\": \"" << c.belt.shape << "\"},\n";
    j << "    \"loss\": {\"h_conv\": " << num(c.loss.h_conv)
      << ", \"emissivity\": " << num(c.loss.emissivity)
      << ", \"t_ambient_K\": " << num(c.loss.t_ambient_K) << "},\n";
    j << "    \"seam\": {\"enabled\": " << (c.seam.enabled ? "true" : "false")
      << ", \"center_deg\": " << num(c.seam.center_deg)
      << ", \"width_deg\": " << num(c.seam.width_deg)
      << ", \"material\": \"" << jsonEscape(c.seam.material) << "\"},\n";
    j << "    \"materials\": [";
    for (size_t i = 0; i < c.materials.size(); ++i) {
        const auto& m = c.materials[i];
        if (i) j << ", ";
        j << "{\"name\": \"" << jsonEscape(m.name) << "\", \"rho\": " << num(m.rho)
          << ", \"cp\": " << num(m.cp) << ", \"k\": " << num(m.k) << "}";
    }
    j << "]\n  },\n";

    // Ledger aggregates over the last six heated cycles.
    const int heated = c.cycles;
    int win = std::min(6, heated);
    double sumIn = 0, sumOut = 0, maxImb = 0, maxClosure = 0, maxDrift = 0;
    for (int i = heated - win; i < heated; ++i) {
        const auto& l = res.ledger[i];
        sumIn += l.Q_in_J;
        sumOut += l.Q_out_J;
        maxImb = std::max(maxImb, l.imbalance_rel);
        maxClosure = std::max(maxClosure, std::fabs(l.closure_J));
        if (i > 0) maxDrift = std::max(maxDrift, std::fabs(l.dU_J) / std::max(l.Q_in_J, 1.0));
    }
    j << "  \"last_cycles_aggregate\": {\n";
    j << "    \"window\": " << win << ",\n";
    j << "    \"Q_in_mean_J\": " << num(sumIn / win) << ",\n";
    j << "    \"Q_out_mean_J\": " << num(sumOut / win) << ",\n";
    j << "    \"max_closure_rel\": " << num(maxImb, 6) << ",\n";
    j << "    \"max_closure_abs_J\": " << num(maxClosure, 6) << ",\n";
    j << "    \"max_cycle_dU_rel\": " << num(maxDrift, 6) << "\n";
    j << "  },\n";

    j << "  \"peaks\": [\n";
    for (size_t pi = 0; pi < c.probes.size(); ++pi) {
        const auto& p = c.probes[pi];
        ProbePeak sp = stablePeak(res, p, c.seam, c.mount_deg);
        ProbePeak lp = cyclePeak(res, p, heated - 1, c.seam, c.mount_deg);
        if (pi) j << ",\n";
        j << "    {\"probe\": \"" << jsonEscape(p.name) << "\", \"group\": \""
          << jsonEscape(p.group) << "\", \"frame\": \"" << p.frame << "\",\n";
        j << "     \"stable_peak_sweep_deg\": " << num(sp.peak_sweep_deg, 8)
          << ", \"stable_peak_T_K\": " << num(sp.T_peak_K, 6)
          << ", \"stable_peak_table_coord_deg\": " << num(sp.peak_table_coord_deg, 8)
          << ", \"stable_peak_event_lab_deg\": " << num(sp.peak_event_lab_deg, 8)
          << ", \"peak_offset_from_seam_deg\": " << num(sp.peak_offset_from_seam_deg, 8) << ",\n";
        j << "     \"last_cycle_peak_sweep_deg\": " << num(lp.peak_sweep_deg, 8)
          << ", \"last_cycle_peak_event_lab_deg\": " << num(lp.peak_event_lab_deg, 8)
          << ", \"last_cycle_peak_T_K\": " << num(lp.T_peak_K, 6) << "}\n";
    }
    j << "  ]\n}\n";

    const std::string path = out_dir + "/summary_" + tag + ".json";
    {
        std::ofstream f(path);
        f << j.str();
    }
    return j.str();
}

}  // namespace thermal
