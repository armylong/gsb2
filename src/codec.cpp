#include "codec.h"

#include <cstring>

namespace lathebatch::detail {

using W = ByteWriter;
using R = ByteReader;

std::vector<uint8_t> encode_record(const Record& rec) {
  W w;
  w.u8(rec.kind);
  w.u64(rec.seq);
  w.str(rec.key);
  w.u32(uint32_t(rec.payload.size()));
  w.bytes(rec.payload.data(), rec.payload.size());
  return w.take();
}

bool decode_record(const uint8_t* data, size_t len, Record& out) {
  R r(data, len);
  out.kind = r.u8();
  out.seq = r.u64();
  out.key = r.str();
  uint32_t plen = r.u32();
  const uint8_t* p = r.take_bytes(plen);
  if (!r.ok() || !p) return false;
  out.payload.assign(p, p + plen);
  return true;
}

bool decode_record_bytes(const std::vector<uint8_t>& b, Record& out) {
  return decode_record(b.data(), b.size(), out);
}

// ---------------- Dimension ----------------
static void write_dim(W& w, const Dimension& d) {
  w.str(d.name);
  w.f64(d.value);
  w.f64(d.nominal);
  w.f64(d.tol_upper);
  w.f64(d.tol_lower);
}
static bool read_dim(R& r, Dimension& d) {
  d.name = r.str();
  d.value = r.f64();
  d.nominal = r.f64();
  d.tol_upper = r.f64();
  d.tol_lower = r.f64();
  return r.ok();
}

// ---------------- Version ----------------
std::vector<uint8_t> encode_version_payload(const MeasurementVersion& v) {
  W w(256 + v.dims.size() * 64);
  w.str(v.version_id);
  w.str(v.part_id);
  w.str(v.source);
  w.str(v.group_id);
  w.u64(uint64_t(v.captured_at_ms));
  w.u32(uint32_t(v.dims.size()));
  for (const auto& d : v.dims) write_dim(w, d);
  return w.take();
}

bool decode_version_payload(const uint8_t* data, size_t len, MeasurementVersion& out) {
  R r(data, len);
  out.version_id = r.str();
  out.part_id = r.str();
  out.source = r.str();
  out.group_id = r.str();
  out.captured_at_ms = int64_t(r.u64());
  uint32_t n = r.u32();
  if (!r.ok() || n > 1000000) return false;
  out.dims.resize(n);
  for (uint32_t i = 0; i < n; ++i)
    if (!read_dim(r, out.dims[i])) return false;
  return r.ok();
}

// ---------------- Signoff（仅元数据 + 结论 + 指纹，尺寸归版本） ----------------
std::vector<uint8_t> encode_signoff_payload(const Signoff& s) {
  W w(256);
  w.str(s.signoff_no);
  w.str(s.part_id);
  w.str(s.version_id);
  w.str(s.group_id);
  w.str(s.signer);
  w.u64(uint64_t(s.signed_at_ms));
  w.u64(s.commit_seq);
  w.u8(uint8_t(s.conclusion));
  w.str(s.fingerprint);
  return w.take();
}

bool decode_signoff_payload(const uint8_t* data, size_t len, Signoff& out) {
  R r(data, len);
  out.signoff_no = r.str();
  out.part_id = r.str();
  out.version_id = r.str();
  out.group_id = r.str();
  out.signer = r.str();
  out.signed_at_ms = int64_t(r.u64());
  out.commit_seq = r.u64();
  out.conclusion = Conclusion(r.u8());
  out.fingerprint = r.str();
  return r.ok();
}

// ---------------- Report（自包含，含尺寸） ----------------
std::vector<uint8_t> encode_report_payload(const Report& rpt) {
  W w(512 + rpt.dims.size() * 64);
  w.str(rpt.report_id);
  w.str(rpt.signoff_no);
  w.str(rpt.part_id);
  w.str(rpt.version_id);
  w.str(rpt.fingerprint);
  w.str(rpt.source);
  w.str(rpt.group_id);
  w.str(rpt.signer);
  w.u64(uint64_t(rpt.signed_at_ms));
  w.u64(rpt.commit_seq);
  w.u8(uint8_t(rpt.conclusion));
  w.u8(rpt.verified ? 1 : 0);
  w.u32(uint32_t(rpt.dims.size()));
  for (const auto& d : rpt.dims) write_dim(w, d);
  return w.take();
}

bool decode_report_payload(const uint8_t* data, size_t len, Report& out) {
  R r(data, len);
  out.report_id = r.str();
  out.signoff_no = r.str();
  out.part_id = r.str();
  out.version_id = r.str();
  out.fingerprint = r.str();
  out.source = r.str();
  out.group_id = r.str();
  out.signer = r.str();
  out.signed_at_ms = int64_t(r.u64());
  out.commit_seq = r.u64();
  out.conclusion = Conclusion(r.u8());
  out.verified = r.u8() != 0;
  uint32_t n = r.u32();
  if (!r.ok() || n > 1000000) return false;
  out.dims.resize(n);
  for (uint32_t i = 0; i < n; ++i)
    if (!read_dim(r, out.dims[i])) return false;
  return r.ok();
}

// ---------------- Window ----------------
static void write_entry(W& w, const WindowEntry& e) {
  w.str(e.signoff_no);
  w.str(e.part_id);
  w.str(e.version_id);
  w.str(e.fingerprint);
  w.str(e.source);
  w.str(e.group_id);
  w.u64(uint64_t(e.signed_at_ms));
  w.u64(e.commit_seq);
  w.u8(uint8_t(e.conclusion));
  w.u32(uint32_t(e.dims.size()));
  for (const auto& d : e.dims) write_dim(w, d);
}
static bool read_entry(R& r, WindowEntry& e) {
  e.signoff_no = r.str();
  e.part_id = r.str();
  e.version_id = r.str();
  e.fingerprint = r.str();
  e.source = r.str();
  e.group_id = r.str();
  e.signed_at_ms = int64_t(r.u64());
  e.commit_seq = r.u64();
  e.conclusion = Conclusion(r.u8());
  uint32_t n = r.u32();
  if (!r.ok() || n > 1000000) return false;
  e.dims.resize(n);
  for (uint32_t i = 0; i < n; ++i)
    if (!read_dim(r, e.dims[i])) return false;
  return r.ok();
}

std::vector<uint8_t> encode_window_payload(const WindowReport& wnd) {
  W w(1024 + wnd.entries.size() * 256);
  w.str(wnd.window_id);
  w.u64(wnd.snapshot_seq);
  w.u64(uint64_t(wnd.from_ms));
  w.u64(uint64_t(wnd.to_ms));
  w.u64(uint64_t(wnd.generated_at_ms));
  w.str(wnd.content_hash);
  w.u64(wnd.pass_count);
  w.u64(wnd.fail_count);
  w.u32(uint32_t(wnd.entries.size()));
  for (const auto& e : wnd.entries) write_entry(w, e);
  return w.take();
}

bool decode_window_payload(const uint8_t* data, size_t len, WindowReport& out) {
  R r(data, len);
  out.window_id = r.str();
  out.snapshot_seq = r.u64();
  out.from_ms = int64_t(r.u64());
  out.to_ms = int64_t(r.u64());
  out.generated_at_ms = int64_t(r.u64());
  out.content_hash = r.str();
  out.pass_count = r.u64();
  out.fail_count = r.u64();
  uint32_t n = r.u32();
  if (!r.ok() || n > 10000000) return false;
  out.entries.resize(n);
  for (uint32_t i = 0; i < n; ++i)
    if (!read_entry(r, out.entries[i])) return false;
  return r.ok();
}

uint64_t hash_window_entries(const std::vector<WindowEntry>& entries) {
  W w;
  w.u64(entries.size());
  for (const auto& e : entries) {
    w.str(e.signoff_no);
    w.u64(e.commit_seq);
    w.str(e.version_id);
    w.str(e.fingerprint);
    w.u8(uint8_t(e.conclusion));
    w.u32(uint32_t(e.dims.size()));
    for (const auto& d : e.dims) {
      w.str(d.name);
      w.f64(d.value);
      w.f64(d.nominal);
      w.f64(d.tol_upper);
      w.f64(d.tol_lower);
    }
  }
  return fnv1a64(w.buffer());
}

// ---------------- 索引元数据 ----------------
std::vector<uint8_t> encode_version_meta(const VersionMeta& m) {
  W w(256);
  w.str(m.version_id);
  w.str(m.part_id);
  w.str(m.source);
  w.str(m.group_id);
  w.str(m.fingerprint);
  w.u64(uint64_t(m.captured_at_ms));
  w.u32(m.dim_count);
  return w.take();
}
bool decode_version_meta(const uint8_t* d, size_t n, VersionMeta& out) {
  R r(d, n);
  out.version_id = r.str();
  out.part_id = r.str();
  out.source = r.str();
  out.group_id = r.str();
  out.fingerprint = r.str();
  out.captured_at_ms = int64_t(r.u64());
  out.dim_count = r.u32();
  return r.ok();
}

std::vector<uint8_t> encode_signoff_meta(const SignoffMeta& m) {
  W w(256);
  w.str(m.signoff_no);
  w.str(m.part_id);
  w.str(m.version_id);
  w.str(m.group_id);
  w.str(m.signer);
  w.str(m.fingerprint);
  w.u64(uint64_t(m.signed_at_ms));
  w.u64(m.seq);
  w.u8(m.conclusion);
  return w.take();
}
bool decode_signoff_meta(const uint8_t* d, size_t n, SignoffMeta& out) {
  R r(d, n);
  out.signoff_no = r.str();
  out.part_id = r.str();
  out.version_id = r.str();
  out.group_id = r.str();
  out.signer = r.str();
  out.fingerprint = r.str();
  out.signed_at_ms = int64_t(r.u64());
  out.seq = r.u64();
  out.conclusion = r.u8();
  return r.ok();
}

std::vector<uint8_t> encode_report_meta(const ReportMeta& m) {
  W w(256);
  w.str(m.report_id);
  w.str(m.signoff_no);
  w.str(m.part_id);
  w.str(m.version_id);
  w.str(m.fingerprint);
  w.str(m.source);
  w.str(m.group_id);
  w.str(m.signer);
  w.u64(uint64_t(m.signed_at_ms));
  w.u64(m.seq);
  w.u8(m.conclusion);
  return w.take();
}
bool decode_report_meta(const uint8_t* d, size_t n, ReportMeta& out) {
  R r(d, n);
  out.report_id = r.str();
  out.signoff_no = r.str();
  out.part_id = r.str();
  out.version_id = r.str();
  out.fingerprint = r.str();
  out.source = r.str();
  out.group_id = r.str();
  out.signer = r.str();
  out.signed_at_ms = int64_t(r.u64());
  out.seq = r.u64();
  out.conclusion = r.u8();
  return r.ok();
}

std::vector<uint8_t> encode_window_meta(const WindowMeta& m) {
  W w(256);
  w.str(m.window_id);
  w.str(m.content_hash);
  w.u64(m.snapshot_seq);
  w.u64(uint64_t(m.from_ms));
  w.u64(uint64_t(m.to_ms));
  w.u64(uint64_t(m.generated_at_ms));
  w.u64(m.entry_count);
  w.u64(m.pass_count);
  w.u64(m.fail_count);
  return w.take();
}
bool decode_window_meta(const uint8_t* d, size_t n, WindowMeta& out) {
  R r(d, n);
  out.window_id = r.str();
  out.content_hash = r.str();
  out.snapshot_seq = r.u64();
  out.from_ms = int64_t(r.u64());
  out.to_ms = int64_t(r.u64());
  out.generated_at_ms = int64_t(r.u64());
  out.entry_count = r.u64();
  out.pass_count = r.u64();
  out.fail_count = r.u64();
  return r.ok();
}

// ---------------- 业务判定 ----------------
// within_tolerance 的权威定义在 report.cpp（lathebatch 命名空间，公共 API）。
Conclusion evaluate(const MeasurementVersion& v) {
  for (const auto& d : v.dims)
    if (!lathebatch::within_tolerance(d)) return Conclusion::Fail;
  return Conclusion::Pass;
}

std::string version_fingerprint(const MeasurementVersion& v) {
  auto payload = encode_version_payload(v);
  return hex16(fnv1a64(payload));
}

std::string version_key(const std::string& id) { return "v:" + id; }
std::string signoff_key(const std::string& no) { return "s:" + no; }
std::string report_key(const std::string& no) { return "r:" + no; }
std::string window_key(const std::string& id) { return "w:" + id; }

}  // namespace lathebatch::detail
