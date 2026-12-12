#include "config.hpp"
#include "json.hpp"

#include <cmath>
#include <fstream>
#include <sstream>
#include <limits>
#include <cctype>

#ifndef M_PI
#define M_PI 3.14159265358979323846264338327950288
#endif

namespace mem {

std::complex<double> phaseMultiplier(double phaseDeg) {
  double rad = phaseDeg * M_PI / 180.0;
  return std::complex<double>(std::cos(rad), std::sin(rad));
}

namespace {

std::string readFile(const std::string& path) {
  std::ifstream in(path, std::ios::binary);
  if (!in) throw ConfigError("cannot open config file: " + path);
  std::ostringstream ss;
  ss << in.rdbuf();
  return ss.str();
}

// Read a 4-number rectangle from either [x0,y0,x1,y1] or an object.
Rect parseRect(const Json& j, const std::string& ctx) {
  Rect r;
  if (j.is(Json::Array)) {
    if (j.arr.size() != 4)
      throw ConfigError(ctx + ": rectangle array must have 4 numbers [x0,y0,x1,y1]");
    for (int k = 0; k < 4; ++k)
      if (!j.arr[k].is(Json::Number))
        throw ConfigError(ctx + ": rectangle entries must be numbers");
    r.x0 = j.arr[0].number; r.y0 = j.arr[1].number;
    r.x1 = j.arr[2].number; r.y1 = j.arr[3].number;
  } else if (j.is(Json::Object)) {
    const Json* arr = j.find("rect");
    if (arr && arr->is(Json::Array)) return parseRect(*arr, ctx);
    r.x0 = j.num("x0", std::numeric_limits<double>::quiet_NaN());
    r.y0 = j.num("y0", std::numeric_limits<double>::quiet_NaN());
    r.x1 = j.num("x1", std::numeric_limits<double>::quiet_NaN());
    r.y1 = j.num("y1", std::numeric_limits<double>::quiet_NaN());
    if (!std::isfinite(r.x0) || !std::isfinite(r.y0) ||
        !std::isfinite(r.x1) || !std::isfinite(r.y1))
      throw ConfigError(ctx + ": rectangle object needs x0,y0,x1,y1 (or rect:[...])");
  } else {
    throw ConfigError(ctx + ": rectangle must be a 4-number array or object");
  }
  if (r.x1 < r.x0) std::swap(r.x0, r.x1);
  if (r.y1 < r.y0) std::swap(r.y0, r.y1);
  if (!r.valid())
    throw ConfigError(ctx + ": rectangle has zero or negative size");
  return r;
}

Material parseMaterial(const Json& j, const std::string& ctx) {
  Material m;
  if (!j.is(Json::Object)) throw ConfigError(ctx + ": material must be an object");
  if (const Json* t = j.find("tension")) {
    m.tx = m.ty = t->asNumber();
  } else {
    m.tx = j.num("tension_x", m.tx);
    m.ty = j.num("tension_y", j.num("tension_y_dir", m.ty));
  }
  m.mu = j.num("mass", j.num("mass_density",
              j.num("area_mass", j.num("surface_mass", m.mu))));
  m.eta = j.num("loss_factor", j.num("loss", j.num("eta",
              j.num("damping_factor", m.eta))));
  m.cvisc = j.num("viscous_damping", j.num("damping_coefficient",
                 j.num("c", m.cvisc)));
  if (m.tx < 0 || m.ty < 0)
    throw ConfigError(ctx + ": tension must be non-negative");
  if (m.mu < 0 || m.eta < 0 || m.cvisc < 0)
    throw ConfigError(ctx + ": mass/loss/damping must be non-negative");
  return m;
}

Load parseLoad(const Json& j, const std::string& ctx) {
  if (!j.is(Json::Object)) throw ConfigError(ctx + ": load must be an object");
  Load L;
  std::string kind = j.text("kind", j.text("type", "point"));
  for (auto& ch : kind) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));

  const Json* rectJ = j.find("rect");
  bool hasRect = rectJ != nullptr || j.has("x0") || j.has("region");
  if (kind == "rect" || kind == "uniform" || kind == "patch" || kind == "area" ||
      (kind == "point" && hasRect && !j.has("x"))) {
    L.kind = LoadKind::Rect;
    const Json& rj = j.find("region") ? j.at("region") : (rectJ ? *rectJ : j);
    L.rect = parseRect(rj, ctx + " rect-load");
    L.amplitude = j.num("pressure", j.num("p", j.num("amplitude", 1.0)));
    if (L.amplitude == 0.0 && j.has("force")) L.amplitude = j.num("force", 0.0);
  } else {
    L.kind = LoadKind::Point;
    L.x = j.num("x", std::numeric_limits<double>::quiet_NaN());
    L.y = j.num("y", std::numeric_limits<double>::quiet_NaN());
    if (!std::isfinite(L.x) || !std::isfinite(L.y))
      throw ConfigError(ctx + ": point load needs numeric x and y");
    L.amplitude = j.num("force", j.num("amplitude", j.num("F", 1.0)));
  }
  L.phaseDeg = j.num("phase_deg", j.num("phase", 0.0));
  if (j.has("phase_rad")) L.phaseDeg = j.at("phase_rad").asNumber() * 180.0 / M_PI;
  return L;
}

LoadCase parseCase(const Json& j, const std::string& ctx, const std::string& fallbackId) {
  if (!j.is(Json::Object)) throw ConfigError(ctx + ": load case must be an object");
  LoadCase c;
  c.id = j.text("id", fallbackId);
  const Json* loadsJ = j.find("loads");
  if (!loadsJ || !loadsJ->is(Json::Array))
    throw ConfigError(ctx + " (case '" + c.id + "'): missing 'loads' array");
  if (loadsJ->arr.empty())
    throw ConfigError(ctx + " (case '" + c.id + "'): loads is empty");
  for (size_t k = 0; k < loadsJ->arr.size(); ++k)
    c.loads.push_back(parseLoad(loadsJ->arr[k], ctx + " case '" + c.id +
                                 "' load[" + std::to_string(k) + "]"));
  return c;
}

Probe parseProbe(const Json& j, const std::string& ctx, const std::string& autoId) {
  Probe p;
  if (j.is(Json::Array)) {
    if (j.arr.size() < 2 || !j.arr[0].is(Json::Number) || !j.arr[1].is(Json::Number))
      throw ConfigError(ctx + ": probe array must be [x,y]");
    p.x = j.arr[0].number; p.y = j.arr[1].number;
    p.id = autoId;
  } else if (j.is(Json::Object)) {
    p.x = j.num("x", std::numeric_limits<double>::quiet_NaN());
    p.y = j.num("y", std::numeric_limits<double>::quiet_NaN());
    if (!std::isfinite(p.x) || !std::isfinite(p.y))
      throw ConfigError(ctx + ": probe needs numeric x and y");
    p.id = j.text("id", autoId);
  } else {
    throw ConfigError(ctx + ": probe must be [x,y] or {id,x,y}");
  }
  return p;
}

// Parse the sweep section into cfg.entries.
void parseSweep(const Json& root, Config& cfg) {
  const Json* sw = root.find("sweep");
  if (!sw || !sw->is(Json::Object))
    throw ConfigError("missing 'sweep' object");

  // Form 1: explicit per-frequency entries (position/phase may vary per point).
  if (const Json* ent = sw->find("entries")) {
    if (!ent->is(Json::Array) || ent->arr.empty())
      throw ConfigError("sweep.entries must be a non-empty array");
    for (size_t k = 0; k < ent->arr.size(); ++k) {
      const Json& e = ent->arr[k];
      std::string ctx = "sweep.entries[" + std::to_string(k) + "]";
      if (!e.is(Json::Object)) throw ConfigError(ctx + ": must be an object");
      SweepEntry se;
      se.fHz = e.num("f_hz", e.num("f", e.num("frequency_hz",
                     std::numeric_limits<double>::quiet_NaN())));
      if (!std::isfinite(se.fHz) || se.fHz < 0)
        throw ConfigError(ctx + ": f_hz must be a finite non-negative number");
      const Json* casesJ = e.find("load_cases");
      if (!casesJ || !casesJ->is(Json::Array) || casesJ->arr.empty())
        throw ConfigError(ctx + ": needs non-empty 'load_cases' array");
      for (size_t c = 0; c < casesJ->arr.size(); ++c)
        se.cases.push_back(parseCase(casesJ->arr[c], ctx,
                                      "case" + std::to_string(c)));
      cfg.entries.push_back(std::move(se));
    }
    return;
  }

  // Form 2: frequencies_hz[] + shared load_cases[], optional per-freq phase table.
  const Json* freqJ = sw->find("frequencies_hz");
  if (!freqJ) freqJ = sw->find("frequencies");
  if (!freqJ || !freqJ->is(Json::Array) || freqJ->arr.empty())
    throw ConfigError("sweep needs 'entries' or 'frequencies_hz'");
  const Json* casesJ = sw->find("load_cases");
  if (!casesJ || !casesJ->is(Json::Array) || casesJ->arr.empty())
    throw ConfigError("sweep.load_cases must be a non-empty array");

  std::vector<LoadCase> baseCases;
  for (size_t c = 0; c < casesJ->arr.size(); ++c)
    baseCases.push_back(parseCase(casesJ->arr[c], "sweep.load_cases",
                                  "case" + std::to_string(c)));

  // Optional phase_deg_by_frequency: {caseId: [phase per frequency]}
  const Json* phaseTable = sw->find("phase_deg_by_frequency");
  if (!phaseTable) phaseTable = sw->find("phase_by_frequency");

  for (size_t k = 0; k < freqJ->arr.size(); ++k) {
    if (!freqJ->arr[k].is(Json::Number))
      throw ConfigError("sweep.frequencies_hz entries must be numbers");
    double f = freqJ->arr[k].number;
    if (!std::isfinite(f) || f < 0)
      throw ConfigError("sweep.frequencies_hz contains invalid frequency");
    SweepEntry se;
    se.fHz = f;
    se.cases = baseCases;  // copies; phases adjusted below
    if (phaseTable && phaseTable->is(Json::Object)) {
      for (auto& lc : se.cases) {
        const Json* row = phaseTable->find(lc.id);
        if (row && row->is(Json::Array) && k < row->arr.size() &&
            row->arr[k].is(Json::Number)) {
          double extra = row->arr[k].number;
          for (auto& L : lc.loads) L.phaseDeg += extra;
        }
      }
    }
    cfg.entries.push_back(std::move(se));
  }
}

void parseBoundary(const Json& root, Config& cfg) {
  const Json* b = root.find("boundary");
  if (!b) { cfg.clampOuter = true; return; }
  if (!b->is(Json::Object)) throw ConfigError("'boundary' must be an object");
  std::string mode = b->text("default", b->text("mode", "outer_clamped"));
  for (auto& ch : mode) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
  if (mode == "outer_clamped" || mode == "clamp_outer" || mode == "outer" ||
      mode == "clamped_outer" || mode == "clamp") {
    cfg.clampOuter = true;
  } else if (mode == "none" || mode == "free" || mode == "unclamped") {
    cfg.clampOuter = false;
  } else {
    throw ConfigError("boundary.default must be 'outer_clamped' or 'none', got '" +
                      mode + "'");
  }

  auto parseSeg = [&](const Json& j, const std::string& ctx) {
    if (j.is(Json::Array)) {
      // [axisCode, at, from, to] with axisCode 0=x(vertical),1=y(horizontal)
      if (j.arr.size() != 4) throw ConfigError(ctx + ": segment array needs 4 entries");
      ClampSeg s;
      s.axis = static_cast<int>(j.arr[0].asNumber());
      s.at = j.arr[1].number; s.from = j.arr[2].number; s.to = j.arr[3].number;
      cfg.clampSegs.push_back(s);
      return;
    }
    if (!j.is(Json::Object)) throw ConfigError(ctx + ": bad segment");
    ClampSeg s;
    std::string axis = j.text("axis", j.text("orientation", "x"));
    for (auto& ch : axis) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
    if (axis == "x" || axis == "vertical" || axis == "0") s.axis = 0;
    else if (axis == "y" || axis == "horizontal" || axis == "1") s.axis = 1;
    else throw ConfigError(ctx + ": axis must be 'x' (vertical line) or 'y' (horizontal)");
    if (s.axis == 0) {
      s.at = j.num("at", j.num("x", std::numeric_limits<double>::quiet_NaN()));
      s.from = j.num("from", j.num("y0", j.num("start", std::numeric_limits<double>::quiet_NaN())));
      s.to = j.num("to", j.num("y1", j.num("end", std::numeric_limits<double>::quiet_NaN())));
    } else {
      s.at = j.num("at", j.num("y", std::numeric_limits<double>::quiet_NaN()));
      s.from = j.num("from", j.num("x0", j.num("start", std::numeric_limits<double>::quiet_NaN())));
      s.to = j.num("to", j.num("x1", j.num("end", std::numeric_limits<double>::quiet_NaN())));
    }
    if (!std::isfinite(s.at) || !std::isfinite(s.from) || !std::isfinite(s.to))
      throw ConfigError(ctx + ": segment needs at/from/to");
    if (s.from > s.to) std::swap(s.from, s.to);
    cfg.clampSegs.push_back(s);
  };

  if (const Json* segs = b->find("clamp_segments")) {
    if (!segs->is(Json::Array)) throw ConfigError("boundary.clamp_segments must be an array");
    for (size_t k = 0; k < segs->arr.size(); ++k)
      parseSeg(segs->arr[k], "clamp_segments[" + std::to_string(k) + "]");
  }
  if (const Json* rects = b->find("clamp_rects")) {
    if (!rects->is(Json::Array)) throw ConfigError("boundary.clamp_rects must be an array");
    for (size_t k = 0; k < rects->arr.size(); ++k)
      cfg.clampRects.push_back(ClampRect{parseRect(rects->arr[k],
                                   "clamp_rects[" + std::to_string(k) + "]")});
  }
}

}  // namespace

Config parseConfigText(const std::string& text, const std::string& label) {
  Config cfg;
  cfg.path = label;
  Json root;
  try {
    root = Json::parse(text);
  } catch (const JsonParseError& e) {
    throw ConfigError("invalid JSON in " + label + ": " + e.what());
  }
  if (!root.is(Json::Object)) throw ConfigError(label + ": top-level JSON must be an object");

  cfg.name = root.text("name", label);

  const Json* patchesJ = root.find("patches");
  if (!patchesJ) patchesJ = root.find("regions");
  if (!patchesJ || !patchesJ->is(Json::Array) || patchesJ->arr.empty())
    throw ConfigError("missing non-empty 'patches' array (rectangular membrane pieces)");
  for (size_t k = 0; k < patchesJ->arr.size(); ++k) {
    const Json& pj = patchesJ->arr[k];
    std::string ctx = "patches[" + std::to_string(k) + "]";
    if (!pj.is(Json::Object)) throw ConfigError(ctx + ": must be an object");
    Patch p;
    p.id = pj.text("id", "P" + std::to_string(k + 1));
    const Json* rj = pj.find("rect");
    if (!rj) rj = pj.find("bounds");
    if (!rj) {
      // Allow flat x0/y0/x1/y1 directly on the patch.
      Json flat = Json::makeObject();
      flat.set("x0", Json(pj.num("x0", 0.0)));
      flat.set("y0", Json(pj.num("y0", 0.0)));
      flat.set("x1", Json(pj.num("x1", 0.0)));
      flat.set("y1", Json(pj.num("y1", 0.0)));
      p.rect = parseRect(flat, ctx);
    } else {
      p.rect = parseRect(*rj, ctx + " rect");
    }
    if (const Json* mj = pj.find("material")) {
      p.mat = parseMaterial(*mj, ctx + " material");
    } else {
      p.mat = parseMaterial(pj, ctx);
    }
    cfg.patches.push_back(std::move(p));
  }

  parseBoundary(root, cfg);

  if (const Json* mesh = root.find("mesh")) {
    if (!mesh->is(Json::Object)) throw ConfigError("'mesh' must be an object");
    cfg.targetH = mesh->num("target_size", mesh->num("target_h",
                                mesh->num("h", cfg.targetH)));
    if (!(cfg.targetH > 0) || !std::isfinite(cfg.targetH))
      throw ConfigError("mesh.target_size must be a positive number");
  }

  parseSweep(root, cfg);

  const Json* probesJ = root.find("probe_points");
  if (!probesJ) probesJ = root.find("probes");
  if (!probesJ) probesJ = root.find("sensors");
  if (probesJ) {
    if (!probesJ->is(Json::Array)) throw ConfigError("probe_points must be an array");
    for (size_t k = 0; k < probesJ->arr.size(); ++k)
      cfg.probes.push_back(parseProbe(probesJ->arr[k],
                                      "probe_points[" + std::to_string(k) + "]",
                                      "p" + std::to_string(k)));
  }

  const Json* pairsJ = root.find("pair_readings");
  if (!pairsJ) pairsJ = root.find("pairs");
  if (!pairsJ) pairsJ = root.find("relative_readings");
  if (pairsJ) {
    if (!pairsJ->is(Json::Array)) throw ConfigError("pair_readings must be an array");
    for (size_t k = 0; k < pairsJ->arr.size(); ++k) {
      const Json& pj = pairsJ->arr[k];
      std::string ctx = "pair_readings[" + std::to_string(k) + "]";
      if (!pj.is(Json::Object)) throw ConfigError(ctx + ": must be an object");
      PairReading pr;
      pr.id = pj.text("id", "pair" + std::to_string(k));
      if (const Json* pts = pj.find("points")) {
        if (!pts->is(Json::Array) || pts->arr.size() != 2)
          throw ConfigError(ctx + ": 'points' must contain exactly two [x,y]");
        pr.a = parseProbe(pts->arr[0], ctx + " point0", pr.id + "_a");
        pr.b = parseProbe(pts->arr[1], ctx + " point1", pr.id + "_b");
      } else if (pj.has("a") && pj.has("b")) {
        pr.a = parseProbe(pj.at("a"), ctx + " a", pr.id + "_a");
        pr.b = parseProbe(pj.at("b"), ctx + " b", pr.id + "_b");
      } else {
        throw ConfigError(ctx + ": needs 'points':[[x,y],[x,y]] or 'a'/'b'");
      }
      cfg.pairs.push_back(std::move(pr));
    }
  }

  if (const Json* out = root.find("output")) {
    if (out->is(Json::Object)) cfg.outDir = out->text("directory", out->text("dir", ""));
    else if (out->is(Json::String)) cfg.outDir = out->str;
  }
  cfg.outDir = root.text("output_directory", root.text("out_dir", cfg.outDir));

  cfg.strict = root.flag("strict", false);
  if (const Json* sol = root.find("solver")) {
    if (sol->is(Json::Object))
      cfg.pivotResidualWarn = sol->num("max_relative_residual",
                                        cfg.pivotResidualWarn);
  }

  if (cfg.probes.empty() && cfg.pairs.empty())
    throw ConfigError("at least one of 'probe_points' or 'pair_readings' is required");
  return cfg;
}

Config loadConfigFile(const std::string& path) {
  std::string text = readFile(path);
  Config cfg = parseConfigText(text, path);
  cfg.path = path;
  return cfg;
}

}  // namespace mem
