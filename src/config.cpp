#include "thermal/config.hpp"
#include "thermal/angle.hpp"

#include <cctype>
#include <fstream>
#include <sstream>
#include <stdexcept>
#include <unordered_map>

namespace thermal {

const MaterialProps& SimConfig::material(const std::string& matName) const {
    for (const auto& m : materials)
        if (m.name == matName) return m;
    throw std::runtime_error("unknown material: " + matName);
}

const MaterialProps& SimConfig::cellMaterial(int j) const {
    return materials.at(material_index[static_cast<size_t>(j)]);
}

namespace {

std::string trim(const std::string& s) {
    size_t a = 0, b = s.size();
    while (a < b && std::isspace(static_cast<unsigned char>(s[a]))) ++a;
    while (b > a && std::isspace(static_cast<unsigned char>(s[b - 1]))) --b;
    return s.substr(a, b - a);
}

double num(const std::string& s, const std::string& what) {
    try { return std::stod(trim(s)); }
    catch (...) { throw std::runtime_error("expected number for " + what + ": '" + s + "'"); }
}

bool boolean(const std::string& s) {
    std::string t = trim(s);
    for (auto& ch : t) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
    if (t == "1" || t == "true" || t == "yes" || t == "on") return true;
    if (t == "0" || t == "false" || t == "no" || t == "off") return false;
    throw std::runtime_error("expected boolean (true/false/1/0): '" + s + "'");
}

std::vector<std::string> splitComma(const std::string& s) {
    std::vector<std::string> out;
    std::string cur;
    for (char ch : s) {
        if (ch == ',') { out.push_back(trim(cur)); cur.clear(); }
        else cur.push_back(ch);
    }
    out.push_back(trim(cur));
    return out;
}

void applyKeyValue(SimConfig& cfg, const std::string& section,
                   const std::string& key, const std::string& raw, int lineNo) {
    const std::string v = trim(raw);
    auto need = [&](const std::string& k) {
        if (key != k) throw std::runtime_error("line " + std::to_string(lineNo) +
                                               ": unknown key '" + key + "' in [" + section + "]");
    };

    if (section.empty() && key == "name") { cfg.name = v; return; }

    if (section == "geometry") {
        if (key == "r_in_m") cfg.r_in_m = num(v, key);
        else if (key == "r_out_m") cfg.r_out_m = num(v, key);
        else if (key == "thickness_m") cfg.thickness_m = num(v, key);
        else need(key);
        return;
    }
    if (section == "time") {
        if (key == "period_s") cfg.period_s = num(v, key);
        else if (key == "cycles") cfg.cycles = static_cast<int>(num(v, key));
        else if (key == "steps_per_cycle") cfg.steps_per_cycle = static_cast<int>(num(v, key));
        else if (key == "cooldown_cycles") cfg.cooldown_cycles = static_cast<int>(num(v, key));
        else if (key == "t_init_K") cfg.t_init_K = num(v, key);
        else if (key == "steady_drift_tol") cfg.steady_drift_tol = num(v, key);
        else if (key == "max_cycles") cfg.max_cycles = static_cast<int>(num(v, key));
        else need(key);
        return;
    }
    if (section == "grid") {
        if (key == "theta_cells") cfg.theta_cells = static_cast<int>(num(v, key));
        else if (key == "stable_cycles") cfg.stable_cycles = static_cast<int>(num(v, key));
        else if (key == "trace_cycles") cfg.trace_cycles = static_cast<int>(num(v, key));
        else need(key);
        return;
    }
    if (section == "coordinates") {
        if (key == "angle_origin_deg") cfg.angle_origin_deg = num(v, key);
        else if (key == "mount_deg") cfg.mount_deg = num(v, key);
        else need(key);
        return;
    }
    if (section == "belt") {
        if (key == "center_deg") cfg.belt.center_deg = num(v, key);
        else if (key == "half_width_deg") cfg.belt.half_width_deg = num(v, key);
        else if (key == "flux_w_m2") cfg.belt.flux_w_m2 = num(v, key);
        else if (key == "surface") cfg.belt.surface = v;
        else if (key == "shape") cfg.belt.shape = v;
        else need(key);
        return;
    }
    if (section == "loss") {
        if (key == "h_conv") cfg.loss.h_conv = num(v, key);
        else if (key == "emissivity") cfg.loss.emissivity = num(v, key);
        else if (key == "t_ambient_K") cfg.loss.t_ambient_K = num(v, key);
        else need(key);
        return;
    }
    if (section == "seam") {
        if (key == "enabled") cfg.seam.enabled = boolean(v);
        else if (key == "center_deg") cfg.seam.center_deg = num(v, key);
        else if (key == "width_deg") cfg.seam.width_deg = num(v, key);
        else if (key == "material") cfg.seam.material = v;
        else if (key == "contact_resistance") cfg.seam.contact_resistance = num(v, key);
        else need(key);
        return;
    }
    if (section == "materials" && key == "material") {
        auto f = splitComma(v);
        if (f.size() < 4) throw std::runtime_error("line " + std::to_string(lineNo) +
                                                    ": material needs name,rho,cp,k");
        cfg.materials.push_back({f[0], num(f[1], "rho"), num(f[2], "cp"), num(f[3], "k")});
        return;
    }
    if (section == "regions" && key == "region") {
        auto f = splitComma(v);
        if (f.size() < 3) throw std::runtime_error("line " + std::to_string(lineNo) +
                                                    ": region needs start,end,material");
        cfg.regions.push_back({num(f[0], "start"), num(f[1], "end"), f[2]});
        return;
    }
    if (section == "probes" && key == "probe") {
        auto f = splitComma(v);
        if (f.size() < 3) throw std::runtime_error("line " + std::to_string(lineNo) +
                                                    ": probe needs name,angle,frame[,group]");
        ProbeSpec p;
        p.name = f[0];
        p.angle_deg = num(f[1], "probe angle");
        p.frame = f[2];
        if (f.size() >= 4) p.group = f[3];
        cfg.probes.push_back(p);
        return;
    }
    if (key == "interface_resistance") {
        cfg.interface_resistance = num(v, key);
        return;
    }
    throw std::runtime_error("line " + std::to_string(lineNo) + ": unknown key '" + key +
                             "' (section [" + section + "])");
}

SimConfig parseText(const std::string& text, const std::string& source) {
    SimConfig cfg;
    cfg.source_path = source;
    std::istringstream in(text);
    std::string line;
    std::string section;
    int lineNo = 0;
    while (std::getline(in, line)) {
        ++lineNo;
        // Strip comments (values never contain '#').
        if (auto h = line.find('#'); h != std::string::npos) line.erase(h);
        line = trim(line);
        if (line.empty()) continue;
        if (line[0] == '[') {
            if (line.back() != ']')
                throw std::runtime_error(source + ":" + std::to_string(lineNo) + ": bad section");
            section = trim(line.substr(1, line.size() - 2));
            continue;
        }
        auto eq = line.find('=');
        if (eq == std::string::npos)
            throw std::runtime_error(source + ":" + std::to_string(lineNo) + ": expected key=value");
        std::string key = trim(line.substr(0, eq));
        std::string val = line.substr(eq + 1);
        applyKeyValue(cfg, section, key, val, lineNo);
    }
    prepareConfig(cfg);
    return cfg;
}

}  // namespace

SimConfig loadConfig(const std::string& path) {
    std::ifstream f(path);
    if (!f) throw std::runtime_error("cannot open config: " + path);
    std::ostringstream ss;
    ss << f.rdbuf();
    return parseText(ss.str(), path);
}

SimConfig parseConfigText(const std::string& text, const std::string& source) {
    return parseText(text, source);
}

void prepareConfig(SimConfig& cfg) {
    if (cfg.r_in_m <= 0 || cfg.r_out_m <= cfg.r_in_m || cfg.thickness_m <= 0)
        throw std::runtime_error("geometry must satisfy 0 < r_in < r_out and thickness > 0");
    if (cfg.period_s <= 0 || cfg.cycles < 1 || cfg.steps_per_cycle < 4 || cfg.theta_cells < 4)
        throw std::runtime_error("time/grid parameters out of range");
    if (cfg.belt.half_width_deg <= 0 || cfg.belt.half_width_deg >= 180)
        throw std::runtime_error("belt half-width must be in (0,180) degrees");
    if (cfg.loss.t_ambient_K <= 0 || cfg.t_init_K <= 0)
        throw std::runtime_error("temperatures must be positive Kelvin");
    if (cfg.materials.empty())
        cfg.materials.push_back({"A", 3100.0, 760.0, 2.6});

    // Resolve material names referenced by layout.
    auto indexOf = [&](const std::string& name) {
        for (size_t i = 0; i < cfg.materials.size(); ++i)
            if (cfg.materials[i].name == name) return static_cast<int>(i);
        throw std::runtime_error("layout references unknown material '" + name + "'");
    };

    cfg.material_index.assign(cfg.theta_cells, 0);

    if (!cfg.regions.empty()) {
        for (int j = 0; j < cfg.theta_cells; ++j) {
            const double a = norm360((j + 0.5) * 360.0 / cfg.theta_cells);
            int found = -1;
            for (const auto& rg : cfg.regions) {
                bool inside;
                if (rg.start_deg <= rg.end_deg)
                    inside = a >= rg.start_deg && a < rg.end_deg;
                else  // interval crosses the 0/360 origin
                    inside = a >= rg.start_deg || a < rg.end_deg;
                if (inside) {
                    if (found >= 0)
                        throw std::runtime_error("overlapping regions at cell angle " +
                                                 std::to_string(a));
                    found = indexOf(rg.material);
                }
            }
            if (found < 0)
                throw std::runtime_error("no region covers cell centre at angle " +
                                         std::to_string(a));
            cfg.material_index[j] = found;
        }
    }

    if (cfg.seam.enabled) {
        const int seamIdx = indexOf(cfg.seam.material);
        const double hw = cfg.seam.width_deg / 2.0;
        for (int j = 0; j < cfg.theta_cells; ++j) {
            const double a = norm360((j + 0.5) * 360.0 / cfg.theta_cells);
            if (inPeriodicArc(a, cfg.seam.center_deg, hw))
                cfg.material_index[j] = seamIdx;
        }
    }

    for (const auto& p : cfg.probes) {
        if (p.frame != "lab" && p.frame != "table")
            throw std::runtime_error("probe " + p.name + " frame must be lab or table");
    }
}

// ---------------------------------------------------------------------------
// Prescribed scenarios.  These encode the task's fixed experiment: the same
// physical rig at three resolutions for the refinement study, the independent
// uniform-material case, and the extreme seam-at-origin case.
// ---------------------------------------------------------------------------

namespace {

SimConfig basePreset(const std::string& name, const std::string& level) {
    SimConfig c;
    c.name = name;
    c.r_in_m = 0.03;
    c.r_out_m = 0.12;
    c.thickness_m = 0.010;
    c.period_s = 20.0;
    c.cycles = 160;
    c.stable_cycles = 6;
    c.t_init_K = 300.0;
    c.steady_drift_tol = 0.0;
    c.belt.center_deg = 90.0;
    c.belt.half_width_deg = 12.0;
    c.belt.flux_w_m2 = 2.4e5;
    c.belt.surface = "outer";
    c.belt.shape = "tophat";
    c.loss.h_conv = 45.0;   // effective linearised heat-loss coefficient
    c.loss.emissivity = 0.0;
    c.loss.t_ambient_K = 300.0;
    c.mount_deg = 0.0;
    c.angle_origin_deg = 0.0;

    // Three-level study ladder.  `coarse` is the prescribed production
    // setting whose gates must pass; `medium` is one refinement; `fine` is
    // the high-accuracy reference used to score the two deviations.
    if (level == "coarse") { c.theta_cells = 384; c.steps_per_cycle = 768; }
    else if (level == "medium") { c.theta_cells = 768; c.steps_per_cycle = 1536; }
    else if (level == "fine") { c.theta_cells = 1024; c.steps_per_cycle = 2048; }
    else throw std::runtime_error("unknown resolution level: " + level);
    return c;
}

// The two prescribed measurement-point groups: dense angular arrays of
// thermocouples fixed to the rotating table (12 points each, the second group
// interleaved by half a spacing).  As each point rides through the stationary
// belt its trace shows one stable heating peak; converting the peak sweep
// angle back to the lab frame recovers the same thermal-ridge angle from every
// point, so the two independent groups cross-check each other to sub-degree
// accuracy and the estimate converges under refinement.
std::vector<ProbeSpec> prescribedProbes() {
    std::vector<ProbeSpec> probes;
    for (int i = 0; i < 12; ++i) {
        probes.push_back({"G1-" + std::to_string(i), norm360(30.0 * i),
                          "table", "G1"});
        probes.push_back({"G2-" + std::to_string(i), norm360(15.0 + 30.0 * i),
                          "table", "G2"});
    }
    return probes;
}

}  // namespace

SimConfig makePreset(Preset preset, const std::string& level) {
    switch (preset) {
    case Preset::Uniform: {
        SimConfig c = basePreset("uniform-" + level, level);
        c.materials.push_back({"A", 3100.0, 760.0, 2.6});
        c.probes = prescribedProbes();
        return c;
    }
    case Preset::SeamOrigin: {
        SimConfig c = basePreset("seam-origin-" + level, level);
        c.materials.push_back({"A", 3100.0, 760.0, 2.6});
        c.materials.push_back({"seam", 1900.0, 900.0, 0.05});
        c.seam.enabled = true;
        c.seam.center_deg = 0.0;     // narrow joint sits on the angle start
        c.seam.width_deg = 6.0;
        c.seam.material = "seam";
        c.loss.h_conv = 35.0;
        c.belt.flux_w_m2 = 3.0e5;
        c.probes = prescribedProbes();
        return c;
    }
    case Preset::Acceptance: {
        SimConfig c = basePreset("acceptance-" + level, level);
        c.materials.push_back({"A", 3100.0, 760.0, 2.6});
        c.materials.push_back({"seam", 1900.0, 900.0, 0.08});
        c.seam.enabled = true;
        c.seam.center_deg = 0.0;     // seam straddles the angle origin
        c.seam.width_deg = 8.0;
        c.seam.material = "seam";
        c.probes = prescribedProbes();
        return c;
    }
    case Preset::TwoMaterial: {
        SimConfig c = basePreset("two-material-" + level, level);
        c.materials.push_back({"A", 3100.0, 760.0, 2.6});
        c.materials.push_back({"B", 2400.0, 850.0, 0.35});
        // Two ceramics joined along radial seams at 0 (crossing the origin)
        // and 180 degrees.
        c.regions.push_back({0.0, 180.0, "A"});
        c.regions.push_back({180.0, 360.0, "B"});
        c.probes = prescribedProbes();
        return c;
    }
    case Preset::Cooldown: {
        SimConfig c = basePreset("cooldown-" + level, level);
        c.materials.push_back({"A", 3100.0, 760.0, 2.6});
        c.materials.push_back({"seam", 1900.0, 900.0, 0.08});
        c.seam.enabled = true;
        c.seam.center_deg = 0.0;
        c.seam.width_deg = 8.0;
        c.seam.material = "seam";
        c.cycles = 120;
        c.cooldown_cycles = 80;
        c.loss.h_conv = 12.0;
        c.loss.emissivity = 0.85;
        c.belt.flux_w_m2 = 1.6e5;
        c.probes = prescribedProbes();
        return c;
    }
    }
    throw std::runtime_error("unknown preset");
}

const char* presetName(Preset p) {
    switch (p) {
        case Preset::Uniform: return "uniform";
        case Preset::SeamOrigin: return "seam-origin";
        case Preset::Acceptance: return "acceptance";
        case Preset::TwoMaterial: return "two-material";
        case Preset::Cooldown: return "cooldown";
    }
    return "?";
}

std::optional<Preset> parsePresetName(const std::string& s) {
    if (s == "uniform") return Preset::Uniform;
    if (s == "seam-origin") return Preset::SeamOrigin;
    if (s == "acceptance") return Preset::Acceptance;
    if (s == "two-material") return Preset::TwoMaterial;
    if (s == "cooldown") return Preset::Cooldown;
    return std::nullopt;
}

}  // namespace thermal
