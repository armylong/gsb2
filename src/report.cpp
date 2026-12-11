#include "lathebatch/lathebatch.h"

#include <cmath>
#include <cstdio>
#include <sstream>

#include "common.h"
#include "codec.h"

namespace lathebatch {

using namespace lathebatch::detail;

namespace {
std::string j_escape(const std::string& s) {
  std::string out;
  out.reserve(s.size() + 8);
  for (char c : s) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (static_cast<unsigned char>(c) < 0x20) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", c);
          out += buf;
        } else {
          out.push_back(c);
        }
    }
  }
  return out;
}

std::string j_num(double v) {
  char buf[32];
  if (std::isfinite(v)) std::snprintf(buf, sizeof(buf), "%.10g", v);
  else std::snprintf(buf, sizeof(buf), "0");
  return buf;
}

std::string pad_id(const char* prefix, uint64_t n, int width) {
  char buf[64];
  std::snprintf(buf, sizeof(buf), "%s%0*llu", prefix, width,
                static_cast<unsigned long long>(n));
  return buf;
}

struct Spec {
  const char* name;
  double nominal;
  double up;
  double low;
};

// 25 个车床常见尺寸规格（单位 mm；up/low 为上下偏差）。
const Spec kSpecs[25] = {
    {"outer_diameter", 25.000, 0.020, -0.010},
    {"inner_bore", 12.000, 0.015, 0.000},
    {"overall_length", 120.000, 0.050, -0.050},
    {"flange_thickness", 8.000, 0.010, -0.020},
    {"shoulder_diameter", 40.000, 0.030, 0.000},
    {"thread_major", 16.000, 0.000, -0.110},
    {"thread_pitch_dia", 14.700, 0.000, -0.080},
    {"chamfer_size", 1.500, 0.100, 0.000},
    {"groove_width", 3.000, 0.020, -0.020},
    {"groove_depth", 0.500, 0.050, 0.000},
    {"rear_outer_dia", 30.000, 0.020, -0.020},
    {"front_outer_dia", 25.000, 0.010, -0.010},
    {"bore_depth", 20.000, 0.100, 0.000},
    {"boss_length", 15.000, 0.030, -0.030},
    {"keyway_width", 5.000, 0.025, 0.000},
    {"keyway_depth", 2.500, 0.000, -0.050},
    {"fillet_radius", 2.000, 0.050, -0.050},
    {"center_hole_dia", 4.000, 0.050, 0.000},
    {"mount_pcd", 60.000, 0.100, -0.100},
    {"mount_hole_dia", 6.600, 0.050, 0.000},
    {"seal_journal_dia", 20.000, 0.012, -0.008},
    {"bearing_seat_dia", 35.000, 0.018, 0.000},
    {"end_length_a", 45.000, 0.040, -0.040},
    {"end_length_b", 38.000, 0.040, -0.020},
    {"surface_step", 10.000, 0.015, -0.015},
};

const char* kStations[8] = {
    "STATION-TEMP-01", "STATION-TEMP-02", "STATION-TEMP-03", "STATION-TEMP-04",
    "STATION-TEMP-05", "STATION-TEMP-06", "STATION-TEMP-07", "STATION-TEMP-08",
};
}  // namespace

bool within_tolerance(const Dimension& d) {
  double lo = d.nominal + d.tol_lower;
  double hi = d.nominal + d.tol_upper;
  constexpr double eps = 1e-12;
  return d.value >= lo - eps && d.value <= hi + eps;
}

const char* conclusion_name(Conclusion c) {
  return c == Conclusion::Pass ? "PASS" : "FAIL";
}

Conclusion conclusion_from_name(const std::string& s) {
  if (s == "PASS" || s == "Pass" || s == "合格" || s == "0") return Conclusion::Pass;
  return Conclusion::Fail;
}

DemoDataset make_demo_dataset(uint64_t seed, uint32_t parts, uint32_t versions_per_part,
                              uint32_t dims_per_version, uint32_t fail_every) {
  DemoDataset ds;
  uint64_t total_versions = uint64_t(parts) * versions_per_part;
  ds.versions.reserve(total_versions);
  ds.requests.reserve(total_versions);
  uint64_t rng = seed ^ 0x123456789abcdef0ULL;

  for (uint32_t p = 0; p < parts; ++p) {
    std::string part_id = pad_id("P-", p, 5);
    for (uint32_t k = 0; k < versions_per_part; ++k) {
      uint64_t vi = uint64_t(p) * versions_per_part + k;
      MeasurementVersion v;
      v.version_id = pad_id("MV-", vi, 6);
      v.part_id = part_id;
      v.source = kStations[vi % 8];
      v.group_id = (vi % 2 == 0) ? "G1" : "G2";
      v.captured_at_ms = 1733000000000LL + int64_t(vi * 60000);
      uint32_t nd = std::min<uint32_t>(dims_per_version, 25);
      v.dims.resize(nd);
      bool forced_fail = (fail_every != 0 && vi % fail_every == 0);
      uint32_t fail_dim = uint32_t(splitmix64(rng) % std::max(1u, nd));
      for (uint32_t j = 0; j < nd; ++j) {
        const Spec& sp = kSpecs[j % 25];
        Dimension d;
        d.name = sp.name;
        d.nominal = sp.nominal;
        d.tol_upper = sp.up;
        d.tol_lower = sp.low;
        if (forced_fail && j == fail_dim) {
          // 明确超差：越过公差带边界 0.03mm。
          d.value = (sp.up >= 0) ? sp.nominal + sp.up + 0.030
                                 : sp.nominal + sp.low - 0.030;
        } else {
          uint64_t r = splitmix64(rng);
          double f = double(r % 20000) / 10000.0 - 1.0;  // [-1, 1]
          double band = (f >= 0.0) ? sp.up : -sp.low;
          d.value = sp.nominal + f * band * 0.9;
        }
        v.dims[j] = d;
      }
      ds.versions.push_back(v);

      SignoffRequest req;
      req.signoff_no = pad_id("SO-", vi, 6);
      req.part_id = part_id;
      req.version_id = v.version_id;
      req.group_id = v.group_id;
      req.signer = (vi % 2 == 0) ? "inspector-a" : "inspector-b";
      req.signed_at_ms = v.captured_at_ms + 120000;
      ds.requests.push_back(req);
    }
  }
  return ds;
}

// ---------------- JSON ----------------
std::string to_json(const Dimension& d) {
  std::ostringstream os;
  os << "{\"name\":\"" << j_escape(d.name) << "\",\"value_mm\":" << j_num(d.value)
     << ",\"nominal_mm\":" << j_num(d.nominal) << ",\"tol_upper\":" << j_num(d.tol_upper)
     << ",\"tol_lower\":" << j_num(d.tol_lower) << ",\"within_tolerance\":"
     << (within_tolerance(d) ? "true" : "false") << "}";
  return os.str();
}

std::string to_json(const MeasurementVersion& v) {
  std::ostringstream os;
  os << "{\n  \"version_id\": \"" << j_escape(v.version_id) << "\","
     << "\n  \"part_id\": \"" << j_escape(v.part_id) << "\","
     << "\n  \"source\": \"" << j_escape(v.source) << "\","
     << "\n  \"group_id\": \"" << j_escape(v.group_id) << "\","
     << "\n  \"captured_at_ms\": " << v.captured_at_ms << ","
     << "\n  \"dimensions\": [";
  for (size_t i = 0; i < v.dims.size(); ++i) {
    if (i) os << ",";
    os << "\n    " << to_json(v.dims[i]);
  }
  os << (v.dims.empty() ? "]" : "\n  ]") << "\n}";
  return os.str();
}

std::string to_json(const Signoff& s) {
  std::ostringstream os;
  os << "{\n  \"signoff_no\": \"" << j_escape(s.signoff_no) << "\","
     << "\n  \"part_id\": \"" << j_escape(s.part_id) << "\","
     << "\n  \"version_id\": \"" << j_escape(s.version_id) << "\","
     << "\n  \"group_id\": \"" << j_escape(s.group_id) << "\","
     << "\n  \"signer\": \"" << j_escape(s.signer) << "\","
     << "\n  \"signed_at_ms\": " << s.signed_at_ms << ","
     << "\n  \"commit_seq\": " << s.commit_seq << ","
     << "\n  \"conclusion\": \"" << conclusion_name(s.conclusion) << "\","
     << "\n  \"fingerprint\": \"" << j_escape(s.fingerprint) << "\","
     << "\n  \"source\": \"" << j_escape(s.source) << "\","
     << "\n  \"dimensions\": [";
  for (size_t i = 0; i < s.dims.size(); ++i) {
    if (i) os << ",";
    os << "\n    " << to_json(s.dims[i]);
  }
  os << (s.dims.empty() ? "]" : "\n  ]") << "\n}";
  return os.str();
}

std::string to_json(const Report& r) {
  std::ostringstream os;
  os << "{\n  \"report_id\": \"" << j_escape(r.report_id) << "\","
     << "\n  \"signoff_no\": \"" << j_escape(r.signoff_no) << "\","
     << "\n  \"part_id\": \"" << j_escape(r.part_id) << "\","
     << "\n  \"version_id\": \"" << j_escape(r.version_id) << "\","
     << "\n  \"fingerprint\": \"" << j_escape(r.fingerprint) << "\","
     << "\n  \"source\": \"" << j_escape(r.source) << "\","
     << "\n  \"group_id\": \"" << j_escape(r.group_id) << "\","
     << "\n  \"signer\": \"" << j_escape(r.signer) << "\","
     << "\n  \"signed_at_ms\": " << r.signed_at_ms << ","
     << "\n  \"commit_seq\": " << r.commit_seq << ","
     << "\n  \"conclusion\": \"" << conclusion_name(r.conclusion) << "\","
     << "\n  \"verified\": " << (r.verified ? "true" : "false") << ","
     << "\n  \"dimensions\": [";
  for (size_t i = 0; i < r.dims.size(); ++i) {
    if (i) os << ",";
    os << "\n    " << to_json(r.dims[i]);
  }
  os << (r.dims.empty() ? "]" : "\n  ]") << "\n}";
  return os.str();
}

std::string to_json(const WindowReport& w) {
  std::ostringstream os;
  os << "{\n  \"window_id\": \"" << j_escape(w.window_id) << "\","
     << "\n  \"snapshot_seq\": " << w.snapshot_seq << ","
     << "\n  \"from_ms\": " << w.from_ms << ","
     << "\n  \"to_ms\": " << w.to_ms << ","
     << "\n  \"generated_at_ms\": " << w.generated_at_ms << ","
     << "\n  \"content_hash\": \"" << j_escape(w.content_hash) << "\","
     << "\n  \"entry_count\": " << w.entries.size() << ","
     << "\n  \"pass_count\": " << w.pass_count << ","
     << "\n  \"fail_count\": " << w.fail_count << ",\n  \"entries\": [";
  for (size_t i = 0; i < w.entries.size(); ++i) {
    if (i) os << ",";
    const WindowEntry& e = w.entries[i];
    os << "\n    {\"signoff_no\":\"" << j_escape(e.signoff_no)
       << "\",\"part_id\":\"" << j_escape(e.part_id)
       << "\",\"version_id\":\"" << j_escape(e.version_id)
       << "\",\"fingerprint\":\"" << j_escape(e.fingerprint)
       << "\",\"source\":\"" << j_escape(e.source)
       << "\",\"group_id\":\"" << j_escape(e.group_id)
       << "\",\"commit_seq\":" << e.commit_seq
       << ",\"conclusion\":\"" << conclusion_name(e.conclusion)
       << "\",\"dimension_count\":" << e.dims.size() << "}";
  }
  os << (w.entries.empty() ? "]\n}" : "\n  ]\n}");
  return os.str();
}

std::string to_json(const StoreStats& s) {
  std::ostringstream os;
  os << "{"
     << "\"last_seq\":" << s.last_seq << ","
     << "\"version_count\":" << s.version_count << ","
     << "\"signoff_count\":" << s.signoff_count << ","
     << "\"report_count\":" << s.report_count << ","
     << "\"window_count\":" << s.window_count << ","
     << "\"segment_count\":" << s.segment_count << ","
     << "\"wal_bytes\":" << s.wal_bytes << ","
     << "\"segment_bytes\":" << s.segment_bytes << ","
     << "\"mem_records\":" << s.mem_records << ","
     << "\"live_snapshots\":" << s.live_snapshots << "}";
  return os.str();
}

}  // namespace lathebatch
