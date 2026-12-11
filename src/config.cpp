#include "filtersand/config.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <sstream>

namespace fs {

double Isotherm::value(double c) const {
    if (c <= 0.0) return 0.0;
    switch (type) {
        case IsothermType::Linear:
            return kd * c;
        case IsothermType::Langmuir:
            return qmax * b * c / (1.0 + b * c);
    }
    return 0.0;
}

double Isotherm::derivative(double c) const {
    if (c <= 0.0) {
        return type == IsothermType::Linear ? kd : qmax * b;
    }
    switch (type) {
        case IsothermType::Linear:
            return kd;
        case IsothermType::Langmuir: {
            const double denom = 1.0 + b * c;
            return qmax * b / (denom * denom);
        }
    }
    return 0.0;
}

bool Isotherm::isZero() const {
    if (type == IsothermType::Linear) return kd == 0.0;
    return qmax == 0.0 || b == 0.0;
}

namespace {

[[noreturn]] void bad(const std::string& where, const std::string& what) {
    throw ConfigError(where + ": " + what);
}

void expectFinite(double v, const std::string& where, const std::string& what) {
    if (!std::isfinite(v)) bad(where, what + " must be finite");
}

Isotherm parseIsotherm(const Json& j, const std::string& where) {
    Isotherm iso;
    const std::string kind = j.stringOr("type", "linear");
    if (kind == "linear") {
        iso.type = IsothermType::Linear;
        iso.kd = j.numberOr("kd", 0.0);
        if (!j.contains("kd") && j.numberOr("Kd", std::numeric_limits<double>::quiet_NaN()) ==
                                     j.numberOr("Kd", std::numeric_limits<double>::quiet_NaN())) {
            // accept "Kd" spelling
            if (j.contains("Kd")) iso.kd = j["Kd"].asNumber();
            else bad(where, "linear isotherm needs 'kd'");
        } else if (j.contains("Kd")) {
            iso.kd = j["Kd"].asNumber();
        }
        if (iso.kd < 0.0) bad(where, "kd must be non-negative");
        expectFinite(iso.kd, where, "kd");
    } else if (kind == "langmuir") {
        iso.type = IsothermType::Langmuir;
        iso.qmax = j.require("qmax", where).asNumber();
        iso.b = j.require("b", where).asNumber();
        if (iso.qmax < 0.0 || iso.b < 0.0) bad(where, "qmax and b must be non-negative");
        expectFinite(iso.qmax, where, "qmax");
        expectFinite(iso.b, where, "b");
    } else {
        bad(where, "unknown isotherm type '" + kind + "'");
    }
    return iso;
}

LayerConfig parseLayer(const Json& j, const std::string& where, int default_cells) {
    LayerConfig layer;
    layer.name = j.stringOr("name", where);
    layer.length = j.require("length", where).asNumber();
    layer.cells = static_cast<int>(j.numberOr("cells", default_cells));
    layer.porosity = j.require("porosity", where).asNumber();
    layer.bulk_density = j.numberOr("bulk_density", 0.0);
    layer.dispersivity = j.numberOr("dispersivity", 0.0);
    layer.molecular_diffusivity = j.numberOr("molecular_diffusivity", 0.0);
    layer.area = j.numberOr("area", 0.0);

    if (j.contains("initial_water")) {
        layer.initial_water = j["initial_water"].asNumber();
        layer.has_initial_water = true;
    }
    if (j.contains("initial_slow")) {
        layer.initial_slow = j["initial_slow"].asNumber();
        layer.has_initial_slow = true;
    }

    if (j.contains("fast")) layer.fast = parseIsotherm(j["fast"], where + ".fast");
    if (j.contains("slow")) layer.slow = parseIsotherm(j["slow"], where + ".slow");
    layer.slow_rate = j.numberOr("slow_rate", 0.0);

    if (!(layer.length > 0.0)) bad(where, "length must be positive");
    if (layer.cells < 1) bad(where, "cells must be positive");
    if (!(layer.porosity > 0.0) || layer.porosity > 1.0) bad(where, "porosity must be in (0,1]");
    if (layer.bulk_density < 0.0) bad(where, "bulk_density must be non-negative");
    if (layer.dispersivity < 0.0) bad(where, "dispersivity must be non-negative");
    if (layer.molecular_diffusivity < 0.0) bad(where, "molecular_diffusivity must be non-negative");
    if (layer.area < 0.0) bad(where, "area must be non-negative");
    if (layer.slow_rate < 0.0) bad(where, "slow_rate must be non-negative");
    if (layer.initial_water < 0.0) bad(where, "initial_water must be non-negative");
    if (layer.initial_slow < 0.0) bad(where, "initial_slow must be non-negative");
    expectFinite(layer.length, where, "length");
    expectFinite(layer.porosity, where, "porosity");
    expectFinite(layer.bulk_density, where, "bulk_density");
    expectFinite(layer.dispersivity, where, "dispersivity");
    expectFinite(layer.molecular_diffusivity, where, "molecular_diffusivity");
    expectFinite(layer.slow_rate, where, "slow_rate");
    return layer;
}

}  // namespace

Config parseConfig(const Json& root) {
    if (!root.isObject()) throw ConfigError("configuration root must be an object");
    Config cfg;
    cfg.end_time = root.require("end_time", "config").asNumber();
    cfg.max_step = root.numberOr("max_step", 0.0);
    cfg.cfl = root.numberOr("cfl", 1.0);
    cfg.diffusion_cfl = root.numberOr("diffusion_cfl", 5.0);
    cfg.time_tolerance = root.numberOr("time_tolerance", 1e-4);
    cfg.max_step_growth = root.numberOr("max_step_growth", 4.0);
    cfg.spatial_order = static_cast<int>(root.numberOr("spatial_order", 2));
    cfg.adaptive_time = root.boolOr("adaptive_time", true);
    cfg.newton_max_iterations = static_cast<int>(root.numberOr("newton_max_iterations", 40));
    cfg.newton_relative_tolerance = root.numberOr("newton_relative_tolerance", 1e-12);
    cfg.verbose = root.boolOr("verbose", false);

    if (!(cfg.end_time > 0.0)) bad("config", "end_time must be positive");
    if (!(cfg.cfl > 0.0)) bad("config", "cfl must be positive");
    if (!(cfg.diffusion_cfl > 0.0)) bad("config", "diffusion_cfl must be positive");
    if (!(cfg.time_tolerance > 0.0)) bad("config", "time_tolerance must be positive");
    if (!(cfg.max_step_growth >= 1.0)) bad("config", "max_step_growth must be at least 1");
    if (cfg.spatial_order != 1 && cfg.spatial_order != 2) bad("config", "spatial_order must be 1 or 2");
    if (cfg.max_step < 0.0) bad("config", "max_step must be non-negative");
    if (cfg.newton_max_iterations < 1) bad("config", "newton_max_iterations must be positive");
    if (!(cfg.newton_relative_tolerance > 0.0)) bad("config", "newton_relative_tolerance must be positive");

    const Json& layers = root.require("layers", "config");
    if (!layers.isArray() || layers.size() == 0) bad("layers", "must be a non-empty array");
    int default_cells = static_cast<int>(root.numberOr("default_cells", 100));
    if (default_cells < 1) bad("config", "default_cells must be positive");
    for (std::size_t i = 0; i < layers.size(); ++i) {
        cfg.layers.push_back(parseLayer(layers[i], "layers[" + std::to_string(i) + "]", default_cells));
    }

    const Json& schedule = root.require("schedule", "config");
    if (!schedule.isArray() || schedule.size() == 0) bad("schedule", "must be a non-empty array");
    for (std::size_t i = 0; i < schedule.size(); ++i) {
        const std::string where = "schedule[" + std::to_string(i) + "]";
        SchedulePoint p;
        p.time = schedule[i].require("time", where).asNumber();
        p.flow = schedule[i].require("flow", where).asNumber();
        p.inlet_concentration = schedule[i].numberOr("inlet_concentration", 0.0);
        if (p.time < 0.0) bad(where, "time must be non-negative");
        if (p.flow < 0.0) bad(where, "flow must be non-negative");
        if (p.inlet_concentration < 0.0) bad(where, "inlet_concentration must be non-negative");
        expectFinite(p.time, where, "time");
        expectFinite(p.flow, where, "flow");
        expectFinite(p.inlet_concentration, where, "inlet_concentration");
        if (!cfg.schedule.empty() && p.time <= cfg.schedule.back().time) {
            bad(where, "schedule times must be strictly increasing");
        }
        cfg.schedule.push_back(p);
    }
    if (cfg.schedule.front().time > 0.0) bad("schedule", "first entry must start at time 0");

    if (root.contains("output")) {
        const Json& out = root["output"];
        cfg.output.count = static_cast<int>(out.numberOr("count", 0));
        if (out.contains("times")) {
            for (const Json& t : out["times"].array()) cfg.output.times.push_back(t.asNumber());
        }
        if (out.contains("profile_times")) {
            for (const Json& t : out["profile_times"].array()) {
                cfg.output.profile_times.push_back(t.asNumber());
            }
        }
        if (cfg.output.count < 0) bad("output", "count must be non-negative");
        for (double t : cfg.output.times) {
            if (!std::isfinite(t) || t < 0.0) bad("output.times", "times must be finite and non-negative");
        }
        for (double t : cfg.output.profile_times) {
            if (!std::isfinite(t) || t < 0.0) bad("output.profile_times", "times must be finite and non-negative");
        }
    }

    return cfg;
}

Config loadConfigFile(const std::string& path) { return parseConfig(Json::parseFile(path)); }

DiscretisationSummary summarize(const Config& config) {
    DiscretisationSummary summary;
    for (const auto& layer : config.layers) {
        summary.cells += layer.cells;
        summary.total_length += layer.length;
        const double dx = layer.length / static_cast<double>(layer.cells);
        if (summary.min_spacing == 0.0 || dx < summary.min_spacing) summary.min_spacing = dx;
    }
    return summary;
}

double minimumAdvectiveStep(const Config& config) {
    double peak_flow = 0.0;
    for (const auto& p : config.schedule) peak_flow = std::max(peak_flow, p.flow);
    if (peak_flow <= 0.0) return std::numeric_limits<double>::infinity();
    double dt = std::numeric_limits<double>::infinity();
    for (const auto& layer : config.layers) {
        const double area = layer.area > 0.0 ? layer.area : 1.0;
        const double dx = layer.length / static_cast<double>(layer.cells);
        dt = std::min(dt, config.cfl * dx * area / peak_flow);
    }
    return dt;
}

}  // namespace fs
