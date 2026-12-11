#include "config.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdlib>
#include <fstream>
#include <functional>
#include <sstream>
#include <stdexcept>

namespace {

std::string trim(const std::string &s) {
    size_t b = 0, e = s.size();
    while (b < e && std::isspace((unsigned char)s[b])) ++b;
    while (e > b && std::isspace((unsigned char)s[e - 1])) --e;
    return s.substr(b, e - b);
}

std::string lower(std::string s) {
    for (char &c : s) c = (char)std::tolower((unsigned char)c);
    return s;
}

double to_double(const std::string &key, const std::string &val, int line) {
    char *end = nullptr;
    double v = std::strtod(val.c_str(), &end);
    if (end == val.c_str() || *end != '\0')
        throw std::runtime_error("config line " + std::to_string(line) +
                                 ": bad number for " + key + ": '" + val + "'");
    return v;
}

int to_int(const std::string &key, const std::string &val, int line) {
    char *end = nullptr;
    long v = std::strtol(val.c_str(), &end, 10);
    if (end == val.c_str() || *end != '\0')
        throw std::runtime_error("config line " + std::to_string(line) +
                                 ": bad integer for " + key + ": '" + val + "'");
    return (int)v;
}

std::vector<std::string> split_words(const std::string &line) {
    std::vector<std::string> out;
    std::istringstream ss(line);
    std::string w;
    while (ss >> w) out.push_back(w);
    return out;
}

void apply_kv(const std::string &word, int line,
              const std::function<void(const std::string &, const std::string &, int)> &fn) {
    size_t eq = word.find('=');
    if (eq == std::string::npos)
        throw std::runtime_error("config line " + std::to_string(line) +
                                 ": expected key=value, got '" + word + "'");
    fn(word.substr(0, eq), word.substr(eq + 1), line);
}

} // namespace

const Layer *Config::layer_at(double z) const {
    for (const auto &l : layers) {
        if (z >= l.z0 && z <= l.z1) return &l;
    }
    if (!layers.empty()) {
        // Nearest layer by distance (used only outside covered range).
        const Layer *best = &layers.front();
        double bd = std::min(std::fabs(z - best->z0), std::fabs(z - best->z1));
        for (const auto &l : layers) {
            double d = std::min(std::fabs(z - l.z0), std::fabs(z - l.z1));
            if (d < bd) { bd = d; best = &l; }
        }
        return best;
    }
    return nullptr;
}

Config Config::load(const std::string &path) {
    std::ifstream in(path);
    if (!in) throw std::runtime_error("cannot open config: " + path);

    Config c;
    bool have_geometry = false;
    bool have_dt = false;

    std::string raw;
    int line = 0;
    while (std::getline(in, raw)) {
        ++line;
        size_t hash = raw.find('#');
        if (hash != std::string::npos) raw = raw.substr(0, hash);
        raw = trim(raw);
        if (raw.empty()) continue;

        auto words = split_words(raw);
        std::string cmd = lower(words[0]);

        if (cmd == "geometry") {
            have_geometry = true;
            for (size_t i = 1; i < words.size(); ++i)
                apply_kv(words[i], line, [&](const std::string &k, const std::string &v, int ln) {
                    std::string kk = lower(k);
                    if (kk == "lx") c.Lx = to_double(kk, v, ln);
                    else if (kk == "h") c.H = to_double(kk, v, ln);
                    else if (kk == "nx") c.nx = to_int(kk, v, ln);
                    else if (kk == "nz") c.nz = to_int(kk, v, ln);
                    else throw std::runtime_error("config line " + std::to_string(ln) +
                                                  ": unknown geometry key " + k);
                });
        } else if (cmd == "initial") {
            for (size_t i = 1; i < words.size(); ++i)
                apply_kv(words[i], line, [&](const std::string &k, const std::string &v, int ln) {
                    std::string kk = lower(k);
                    if (kk == "u0") c.U0 = to_double(kk, v, ln);
                    else if (kk == "v0") c.V0 = to_double(kk, v, ln);
                    else throw std::runtime_error("config line " + std::to_string(ln) +
                                                  ": unknown initial key " + k);
                });
        } else if (cmd == "layer") {
            Layer l;
            bool has_u = false, has_v = false;
            for (size_t i = 1; i < words.size(); ++i)
                apply_kv(words[i], line, [&](const std::string &k, const std::string &v, int ln) {
                    std::string kk = lower(k);
                    if (kk == "z0") l.z0 = to_double(kk, v, ln);
                    else if (kk == "z1") l.z1 = to_double(kk, v, ln);
                    else if (kk == "d") l.D = to_double(kk, v, ln);
                    else if (kk == "dx") l.Dx = to_double(kk, v, ln);
                    else if (kk == "kappa") l.kappa = to_double(kk, v, ln);
                    else if (kk == "kdark") l.kdark = to_double(kk, v, ln);
                    else if (kk == "alpha") l.alpha = to_double(kk, v, ln);
                    else if (kk == "u0") { l.U0 = to_double(kk, v, ln); has_u = true; }
                    else if (kk == "v0") { l.V0 = to_double(kk, v, ln); has_v = true; }
                    else if (kk == "x0") { l.x0 = to_double(kk, v, ln); l.has_xrange = true; }
                    else if (kk == "x1") { l.x1 = to_double(kk, v, ln); l.has_xrange = true; }
                    else if (kk == "cmode_amp") l.cx = to_double(kk, v, ln);
                    else if (kk == "cmode_n") l.cn = to_int(kk, v, ln);
                    else throw std::runtime_error("config line " + std::to_string(ln) +
                                                  ": unknown layer key " + k);
                });
            l.has_initial = has_u || has_v;
            if (l.has_xrange && l.x1 < l.x0) std::swap(l.x0, l.x1);
            c.layers.push_back(l);
        } else if (cmd == "aperture") {
            std::string surf;
            Aperture a;
            bool has_w = false;
            for (size_t i = 1; i < words.size(); ++i)
                apply_kv(words[i], line, [&](const std::string &k, const std::string &v, int ln) {
                    std::string kk = lower(k);
                    if (kk == "surf") surf = lower(v);
                    else if (kk == "xc") a.xc = to_double(kk, v, ln);
                    else if (kk == "w") { a.w = to_double(kk, v, ln); has_w = true; }
                    else if (kk == "sigma") a.sigma = to_double(kk, v, ln);
                    else throw std::runtime_error("config line " + std::to_string(ln) +
                                                  ": unknown aperture key " + k);
                });
            a.valid = true;
            if (!has_w) a.w = 0.0; // resolved after geometry is known
            if (surf == "top") c.top = a;
            else if (surf == "bottom") c.bottom = a;
            else throw std::runtime_error("config line " + std::to_string(line) +
                                          ": aperture surf must be top or bottom");
        } else if (cmd == "stage") {
            Stage s;
            bool has_dur = false;
            for (size_t i = 1; i < words.size(); ++i)
                apply_kv(words[i], line, [&](const std::string &k, const std::string &v, int ln) {
                    std::string kk = lower(k);
                    if (kk == "duration") { s.duration = to_double(kk, v, ln); has_dur = true; }
                    else if (kk == "itop") { s.itop0 = s.itop1 = to_double(kk, v, ln); }
                    else if (kk == "ibot") { s.ibot0 = s.ibot1 = to_double(kk, v, ln); }
                    else if (kk == "itop_end") s.itop1 = to_double(kk, v, ln);
                    else if (kk == "ibot_end") s.ibot1 = to_double(kk, v, ln);
                    else throw std::runtime_error("config line " + std::to_string(ln) +
                                                  ": unknown stage key " + k);
                });
            if (!has_dur) throw std::runtime_error("config line " + std::to_string(line) +
                                                   ": stage needs duration=");
            c.stages.push_back(s);
        } else if (cmd == "seed") {
            for (size_t i = 1; i < words.size(); ++i)
                apply_kv(words[i], line, [&](const std::string &k, const std::string &v, int ln) {
                    std::string kk = lower(k);
                    if (kk == "zc") c.seed.zc = to_double(kk, v, ln);
                    else if (kk == "sigma") c.seed.sigma = to_double(kk, v, ln);
                    else if (kk == "amp") c.seed.amp = to_double(kk, v, ln);
                    else throw std::runtime_error("config line " + std::to_string(ln) +
                                                  ": unknown seed key " + k);
                });
            c.seed.valid = true;
        } else if (cmd == "probe") {
            Probe p;
            for (size_t i = 1; i < words.size(); ++i)
                apply_kv(words[i], line, [&](const std::string &k, const std::string &v, int ln) {
                    std::string kk = lower(k);
                    if (kk == "x") p.x = to_double(kk, v, ln);
                    else if (kk == "z") p.z = to_double(kk, v, ln);
                    else throw std::runtime_error("config line " + std::to_string(ln) +
                                                  ": unknown probe key " + k);
                });
            c.probes.push_back(p);
        } else if (cmd == "profile") {
            FrontRequest fr;
            for (size_t i = 1; i < words.size(); ++i)
                apply_kv(words[i], line, [&](const std::string &k, const std::string &v, int ln) {
                    std::string kk = lower(k);
                    if (kk == "row") { fr.alongRow = true; fr.index = to_int(kk, v, ln); }
                    else if (kk == "col") { fr.alongRow = false; fr.index = to_int(kk, v, ln); }
                    else throw std::runtime_error("config line " + std::to_string(ln) +
                                                  ": unknown profile key " + k);
                });
            c.profiles.push_back(fr);
        } else if (cmd == "snapshot") {
            for (size_t i = 1; i < words.size(); ++i)
                apply_kv(words[i], line, [&](const std::string &k, const std::string &v, int ln) {
                    if (lower(k) == "t") c.snapshotTimes.push_back(to_double(k, v, ln));
                    else throw std::runtime_error("config line " + std::to_string(ln) +
                                                  ": unknown snapshot key " + k);
                });
        } else if (cmd == "interval") {
            for (size_t i = 1; i < words.size(); ++i)
                apply_kv(words[i], line, [&](const std::string &k, const std::string &v, int ln) {
                    if (lower(k) == "seconds") c.snapshotInterval = to_double(k, v, ln);
                    else throw std::runtime_error("config line " + std::to_string(ln) +
                                                  ": unknown interval key " + k);
                });
        } else if (cmd == "front") {
            for (size_t i = 1; i < words.size(); ++i)
                apply_kv(words[i], line, [&](const std::string &k, const std::string &v, int ln) {
                    if (lower(k) == "row") c.frontRow = to_int(k, v, ln);
                    else throw std::runtime_error("config line " + std::to_string(ln) +
                                                  ": unknown front key " + k);
                });
        } else if (cmd == "cure") {
            for (size_t i = 1; i < words.size(); ++i)
                apply_kv(words[i], line, [&](const std::string &k, const std::string &v, int ln) {
                    if (lower(k) == "threshold") c.cure_threshold = to_double(k, v, ln);
                    else throw std::runtime_error("config line " + std::to_string(ln) +
                                                  ": unknown cure key " + k);
                });
        } else if (cmd == "solver") {
            for (size_t i = 1; i < words.size(); ++i)
                apply_kv(words[i], line, [&](const std::string &k, const std::string &v, int ln) {
                    std::string kk = lower(k);
                    if (kk == "dt_max") { c.dt_max = to_double(kk, v, ln); have_dt = true; }
                    else if (kk == "min_steps") c.min_steps = to_int(kk, v, ln);
                    else if (kk == "max_steps") c.max_steps_per_stage = to_int(kk, v, ln);
                    else if (kk == "guard") c.positivity_guard = to_int(kk, v, ln) != 0;
                    else if (kk == "symmetry") c.symmetryProjection = to_int(kk, v, ln) != 0;
                    else throw std::runtime_error("config line " + std::to_string(ln) +
                                                  ": unknown solver key " + k);
                });
        } else if (cmd == "output") {
            for (size_t i = 1; i < words.size(); ++i)
                apply_kv(words[i], line, [&](const std::string &k, const std::string &v, int ln) {
                    if (lower(k) == "dir") c.outdir = v;
                    else throw std::runtime_error("config line " + std::to_string(ln) +
                                                  ": unknown output key " + k);
                });
        } else {
            throw std::runtime_error("config line " + std::to_string(line) +
                                     ": unknown directive '" + words[0] + "'");
        }
    }

    if (!have_geometry)
        throw std::runtime_error("config: missing geometry directive");
    if (c.layers.empty()) {
        Layer l;
        l.z0 = 0.0;
        l.z1 = c.H;
        l.U0 = c.U0;
        l.V0 = c.V0;
        l.has_initial = true;
        c.layers.push_back(l);
    }
    // Fill layer defaults from the global initial directive and resolve
    // apertures that were given without a width.
    for (auto &l : c.layers) {
        if (!l.has_initial) { l.U0 = c.U0; l.V0 = c.V0; }
        if (l.z1 < l.z0) std::swap(l.z0, l.z1);
        if (l.Dx < 0.0) l.Dx = l.D;
    }
    for (Aperture *a : {&c.top, &c.bottom}) {
        if (a->valid && a->w <= 0.0) a->w = c.Lx;
    }
    if (!c.bottom.valid) { c.bottom.valid = true; c.bottom.xc = 0.5 * c.Lx; c.bottom.w = c.Lx; }
    if (!c.top.valid)    { c.top.valid = true;    c.top.xc = 0.5 * c.Lx;    c.top.w = c.Lx; }
    if (c.stages.empty())
        throw std::runtime_error("config: at least one stage is required");
    if (!have_dt || c.dt_max <= 0.0) {
        // A conservative default.  The diffusion solver is implicit, so the
        // step is not stability-limited; choose one that resolves the fastest
        // transport time on either axis to about one percent.  Explicitly
        // configured dt_max always wins over this estimate.
        double dmaxZ = 0.0, dmaxX = 0.0;
        for (const auto &l : c.layers) {
            dmaxZ = std::max(dmaxZ, l.D);
            dmaxX = std::max(dmaxX, l.Dx);
        }
        double dz = c.H / std::max(1, c.nz);
        double dx = c.Lx / std::max(1, c.nx);
        double dtZ = (dmaxZ > 0.0) ? 0.01 * dz * dz / dmaxZ : 1e300;
        double dtX = (dmaxX > 0.0) ? 0.01 * dx * dx / dmaxX : 1e300;
        c.dt_max = std::min(dtZ, dtX);
        if (!std::isfinite(c.dt_max)) c.dt_max = 1e-3;
        c.dt_max = std::max(c.dt_max, 1e-9);
    }
    // Bound the number of steps per stage so a pathological dt_max cannot
    // make an otherwise valid configuration run for hours.  This cap is
    // generous: it still resolves a diffusion time to well under 1%.
    if (c.max_steps_per_stage <= 0) c.max_steps_per_stage = 20000000;
    c.validate();
    return c;
}

void Config::validate() const {
    if (!(Lx > 0.0) || !(H > 0.0))
        throw std::runtime_error("config: Lx and H must be positive");
    if (nx < 1 || nz < 1)
        throw std::runtime_error("config: nx and nz must be >= 1");
    if (U0 < 0.0 || V0 < 0.0)
        throw std::runtime_error("config: initial amounts must be non-negative");
    if (cure_threshold <= 0.0)
        throw std::runtime_error("config: cure threshold must be positive");
    for (const auto &l : layers) {
        if (l.D < 0.0) throw std::runtime_error("config: layer D must be >= 0");
        if (l.Dx < 0.0) throw std::runtime_error("config: layer Dx must be >= 0");
        if (l.kappa < 0.0) throw std::runtime_error("config: layer kappa must be >= 0");
        if (l.kdark < 0.0) throw std::runtime_error("config: layer kdark must be >= 0");
        if (l.alpha < 0.0) throw std::runtime_error("config: layer alpha must be >= 0");
        if (l.U0 < 0.0 || l.V0 < 0.0)
            throw std::runtime_error("config: layer initial amounts must be >= 0");
        if (l.has_xrange && (l.x0 < 0.0 || l.x1 > Lx + 1e-9))
            throw std::runtime_error("config: layer initial range lies outside the sample");
        if (l.z0 < 0.0 || l.z1 > H + 1e-9)
            throw std::runtime_error("config: layer lies outside the sample");
    }
    // Reject overlapping layers so that material properties are unambiguous,
    // and require the layers to cover the full thickness.  A gap would leave
    // cells with no defined material, which the solver cannot honour.
    std::vector<Layer> sorted = layers;
    std::sort(sorted.begin(), sorted.end(),
              [](const Layer &a, const Layer &b) { return a.z0 < b.z0; });
    for (size_t i = 1; i < sorted.size(); ++i) {
        if (sorted[i].z0 < sorted[i - 1].z1 - 1e-9)
            throw std::runtime_error("config: layers overlap");
    }
    if (std::fabs(sorted.front().z0) > 1e-9 || std::fabs(sorted.back().z1 - H) > 1e-9)
        throw std::runtime_error("config: layers must cover the full thickness 0..H");
    for (size_t i = 1; i < sorted.size(); ++i)
        if (sorted[i].z0 > sorted[i - 1].z1 + 1e-9)
            throw std::runtime_error("config: gap between layers");
    for (const auto &s : stages) {
        if (s.duration < 0.0) throw std::runtime_error("config: stage duration must be >= 0");
        if (s.itop0 < 0.0 || s.itop1 < 0.0 || s.ibot0 < 0.0 || s.ibot1 < 0.0)
            throw std::runtime_error("config: intensities must be >= 0");
    }
}
