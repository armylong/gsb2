#include "io.hpp"

#include <cmath>
#include <sstream>

#include "json.hpp"

namespace beam {
namespace {

using mini_json::Value;

bool getNumber(const Value& obj, const char* key, double& out, bool required, std::string& err) {
  const Value* v = obj.find(key);
  if (!v) {
    if (required) { err = std::string("missing field '") + key + "'"; return false; }
    return true;
  }
  if (!v->isNumber()) { err = std::string("field '") + key + "' must be a number"; return false; }
  out = v->num;
  return true;
}

bool getString(const Value& obj, const char* key, std::string& out, std::string& err) {
  const Value* v = obj.find(key);
  if (!v) { err = std::string("missing field '") + key + "'"; return false; }
  if (!v->isString()) { err = std::string("field '") + key + "' must be a string"; return false; }
  out = v->str;
  return true;
}

bool parseBoundary(const std::string& s, Boundary& out) {
  if (s == "simple" || s == "pinned") { out = Boundary::Simple; return true; }
  if (s == "clamped" || s == "fixed") { out = Boundary::Clamped; return true; }
  if (s == "free") { out = Boundary::Free; return true; }
  return false;
}

const char* boundaryName(Boundary b) {
  switch (b) {
    case Boundary::Simple: return "simple";
    case Boundary::Clamped: return "clamped";
    case Boundary::Free: return "free";
  }
  return "simple";
}

}  // namespace

bool problemFromJson(const std::string& text, Problem& pb, std::string& err) {
  try {
    Value root = mini_json::parse(text);
    if (!root.isObject()) { err = "root must be an object"; return false; }
    if (!getNumber(root, "length", pb.L, true, err)) return false;
    pb.sections.clear();
    if (const Value* secs = root.find("sections")) {
      if (!secs->isArray()) { err = "'sections' must be an array"; return false; }
      for (std::size_t i = 0; i < secs->size(); ++i) {
        const Value& s = secs->at(i);
        Section sec;
        if (!getNumber(s, "a", sec.a, true, err)) return false;
        if (!getNumber(s, "b", sec.b, true, err)) return false;
        if (!getNumber(s, "EI", sec.EI, true, err)) return false;
        pb.sections.push_back(sec);
      }
    }
    if (pb.sections.empty()) {
      Section sec;
      sec.a = 0.0;
      sec.b = pb.L;
      double ei = 0.0;
      if (!getNumber(root, "EI", ei, true, err)) return false;
      sec.EI = ei;
      pb.sections.push_back(sec);
    }
    // End conditions: either a nested "bc" object or top-level names.
    pb.leftEnd = Boundary::Simple;
    pb.rightEnd = Boundary::Simple;
    if (const Value* bc = root.find("bc")) {
      std::string s;
      if (bc->find("left")) {
        if (!getString(*bc, "left", s, err)) return false;
        if (!parseBoundary(s, pb.leftEnd)) { err = "unknown left boundary"; return false; }
      }
      if (bc->find("right")) {
        if (!getString(*bc, "right", s, err)) return false;
        if (!parseBoundary(s, pb.rightEnd)) { err = "unknown right boundary"; return false; }
      }
    }

    pb.pointLoads.clear();
    if (const Value* loads = root.find("point_loads")) {
      if (!loads->isArray()) { err = "'point_loads' must be an array"; return false; }
      for (std::size_t i = 0; i < loads->size(); ++i) {
        PointLoad p;
        if (!getNumber(loads->at(i), "x", p.x, true, err)) return false;
        if (!getNumber(loads->at(i), "P", p.P, true, err)) return false;
        pb.pointLoads.push_back(p);
      }
    }
    pb.distLoads.clear();
    if (const Value* loads = root.find("dist_loads")) {
      if (!loads->isArray()) { err = "'dist_loads' must be an array"; return false; }
      for (std::size_t i = 0; i < loads->size(); ++i) {
        const Value& v = loads->at(i);
        DistLoad d;
        if (!getNumber(v, "a", d.a, true, err)) return false;
        if (!getNumber(v, "b", d.b, true, err)) return false;
        d.q1 = d.q0 = 0.0;
        if (!getNumber(v, "q0", d.q0, true, err)) return false;
        if (!getNumber(v, "q1", d.q1, false, err)) return false;
        if (!v.find("q1")) d.q1 = d.q0;
        pb.distLoads.push_back(d);
      }
    }
    pb.supports.clear();
    if (const Value* sups = root.find("supports")) {
      if (!sups->isArray()) { err = "'supports' must be an array"; return false; }
      for (std::size_t i = 0; i < sups->size(); ++i) {
        const Value& v = sups->at(i);
        Support s;
        std::string type = "point";
        if (v.find("type")) {
          if (!getString(v, "type", type, err)) return false;
        }
        if (type == "strip" || type == "segment") {
          s.isStrip = true;
          if (!getNumber(v, "a", s.a, true, err)) return false;
          if (!getNumber(v, "b", s.b, true, err)) return false;
          s.kind = SupportKind::Elastic;
          if (!getNumber(v, "k", s.k, true, err)) return false;
        } else if (type == "point" || type == "station") {
          s.isStrip = false;
          if (!getNumber(v, "x", s.x, true, err)) return false;
          std::string kind = "rigid";
          if (v.find("kind")) {
            if (!getString(v, "kind", kind, err)) return false;
          }
          if (kind == "elastic" || kind == "spring") {
            s.kind = SupportKind::Elastic;
            if (!getNumber(v, "k", s.k, true, err)) return false;
          } else {
            s.kind = SupportKind::Rigid;
          }
        } else {
          err = "unknown support type '" + type + "'";
          return false;
        }
        if (!getNumber(v, "h", s.h, true, err)) return false;
        pb.supports.push_back(s);
      }
    }
    pb.probes.clear();
    if (const Value* probes = root.find("probes")) {
      if (!probes->isArray()) { err = "'probes' must be an array"; return false; }
      for (std::size_t i = 0; i < probes->size(); ++i) {
        const Value& v = probes->at(i);
        Probe p;
        p.name = "probe" + std::to_string(i);
        if (v.find("name")) {
          if (!getString(v, "name", p.name, err)) return false;
        }
        if (!getNumber(v, "x", p.x, true, err)) return false;
        pb.probes.push_back(p);
      }
    }
    double mesh = 0.01;
    if (!getNumber(root, "mesh_size", mesh, false, err)) return false;
    pb.meshSize = mesh;
    return true;
  } catch (const std::exception& e) {
    err = e.what();
    return false;
  }
}

std::string solutionToJson(const Problem& pb, const Solution& sol) {
  Value root = Value::makeObject();
  root.set("ok", Value::makeBool(sol.ok));
  root.set("message", Value::makeString(sol.message));
  root.set("iterations", Value::makeNumber(sol.iterations));
  root.set("total_applied_load", Value::makeNumber(sol.totalAppliedLoad));
  root.set("total_reaction", Value::makeNumber(sol.totalReaction));
  root.set("left_end_reaction", Value::makeNumber(sol.leftEndReaction));
  root.set("right_end_reaction", Value::makeNumber(sol.rightEndReaction));
  root.set("left_end_moment", Value::makeNumber(sol.leftEndMoment));
  root.set("right_end_moment", Value::makeNumber(sol.rightEndMoment));
  root.set("left_end", Value::makeString(boundaryName(pb.leftEnd)));
  root.set("right_end", Value::makeString(boundaryName(pb.rightEnd)));
  root.set("mesh_size", Value::makeNumber(pb.meshSize));

  Value probes = Value::makeArray();
  for (const auto& p : sol.probes) {
    Value o = Value::makeObject();
    o.set("name", Value::makeString(p.name));
    o.set("x", Value::makeNumber(p.x));
    o.set("v", Value::makeNumber(p.v));
    o.set("theta", Value::makeNumber(p.theta));
    o.set("M", Value::makeNumber(p.M));
    probes.push(o);
  }
  root.set("probes", probes);

  Value sups = Value::makeArray();
  for (const auto& s : sol.supports) {
    Value o = Value::makeObject();
    o.set("index", Value::makeNumber(s.index));
    o.set("type", Value::makeString(s.isStrip ? "strip" : "point"));
    o.set("x", Value::makeNumber(s.x));
    o.set("h", Value::makeNumber(s.h));
    o.set("reaction", Value::makeNumber(s.reaction));
    o.set("samples", Value::makeNumber(s.sampleCount));
    o.set("active_samples", Value::makeNumber(s.activeCount));
    o.set("active_fraction", Value::makeNumber(s.activeFraction));
    o.set("penetration", Value::makeNumber(s.penetration));
    o.set("max_open_gap", Value::makeNumber(s.maxOpenGap));
    o.set("max_contact_gap", Value::makeNumber(s.maxContactGap));
    sups.push(o);
  }
  root.set("supports", sups);

  Value checks = Value::makeArray();
  for (const auto& c : sol.checks) {
    Value o = Value::makeObject();
    o.set("name", Value::makeString(c.name));
    o.set("passed", Value::makeBool(c.passed));
    o.set("value", Value::makeNumber(c.value));
    o.set("tolerance", Value::makeNumber(c.tolerance));
    checks.push(o);
  }
  root.set("checks", checks);

  Value defl = Value::makeArray();
  Value mom = Value::makeArray();
  Value nodes = Value::makeArray();
  for (std::size_t i = 0; i < sol.nodes.size(); ++i) {
    nodes.push(sol.nodes[i]);
    defl.push(sol.deflection[i]);
    mom.push(sol.moment[i]);
  }
  root.set("nodes", nodes);
  root.set("deflection", defl);
  root.set("moment", mom);
  return mini_json::dump(root, 2);
}

std::string problemToJson(const Problem& pb) {
  Value root = Value::makeObject();
  root.set("length", Value::makeNumber(pb.L));
  root.set("mesh_size", Value::makeNumber(pb.meshSize));
  Value bc = Value::makeObject();
  bc.set("left", Value::makeString(boundaryName(pb.leftEnd)));
  bc.set("right", Value::makeString(boundaryName(pb.rightEnd)));
  root.set("bc", bc);
  Value secs = Value::makeArray();
  for (const auto& s : pb.sections) {
    Value o = Value::makeObject();
    o.set("a", Value::makeNumber(s.a));
    o.set("b", Value::makeNumber(s.b));
    o.set("EI", Value::makeNumber(s.EI));
    secs.push(o);
  }
  root.set("sections", secs);
  Value pl = Value::makeArray();
  for (const auto& p : pb.pointLoads) {
    Value o = Value::makeObject();
    o.set("x", Value::makeNumber(p.x));
    o.set("P", Value::makeNumber(p.P));
    pl.push(o);
  }
  root.set("point_loads", pl);
  Value dl = Value::makeArray();
  for (const auto& d : pb.distLoads) {
    Value o = Value::makeObject();
    o.set("a", Value::makeNumber(d.a));
    o.set("b", Value::makeNumber(d.b));
    o.set("q0", Value::makeNumber(d.q0));
    o.set("q1", Value::makeNumber(d.q1));
    dl.push(o);
  }
  root.set("dist_loads", dl);
  Value sups = Value::makeArray();
  for (const auto& s : pb.supports) {
    Value o = Value::makeObject();
    o.set("type", Value::makeString(s.isStrip ? "strip" : "point"));
    if (s.isStrip) { o.set("a", Value::makeNumber(s.a)); o.set("b", Value::makeNumber(s.b)); }
    else o.set("x", Value::makeNumber(s.x));
    o.set("h", Value::makeNumber(s.h));
    o.set("kind", Value::makeString(s.kind == SupportKind::Elastic ? "elastic" : "rigid"));
    if (s.kind == SupportKind::Elastic) o.set("k", Value::makeNumber(s.k));
    sups.push(o);
  }
  root.set("supports", sups);
  Value probes = Value::makeArray();
  for (const auto& p : pb.probes) {
    Value o = Value::makeObject();
    o.set("name", Value::makeString(p.name));
    o.set("x", Value::makeNumber(p.x));
    probes.push(o);
  }
  root.set("probes", probes);
  return mini_json::dump(root, 2);
}

}  // namespace beam
