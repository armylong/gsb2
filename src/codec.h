// 领域记录的二进制编解码。所有多字节整数小端；double 按 IEEE754 原样 8 字节。
#pragma once

#include <cstdint>
#include <string>
#include <vector>

#include "common.h"
#include "lathebatch/lathebatch.h"

namespace lathebatch::detail {

enum RecordKind : uint8_t {
  kRecVersion = 1,
  kRecSignoff = 2,
  kRecReport = 3,
  kRecWindow = 4,
};

// 一条存储记录的统一信封。key 带命名空间前缀：v:<version_id> / s:<signoff_no> /
// r:<signoff_no> / w:<window_id>。
struct Record {
  uint8_t kind = 0;
  uint64_t seq = 0;
  std::string key;
  std::vector<uint8_t> payload;
};

std::vector<uint8_t> encode_record(const Record& rec);
// 从一段连续字节解码信封；任何越界/不一致返回 false。
bool decode_record(const uint8_t* data, size_t len, Record& out);
bool decode_record_bytes(const std::vector<uint8_t>& b, Record& out);

// ---- 完整领域载荷 ----
std::vector<uint8_t> encode_version_payload(const MeasurementVersion& v);
bool decode_version_payload(const uint8_t* data, size_t len, MeasurementVersion& out);
std::vector<uint8_t> encode_signoff_payload(const Signoff& s);  // 不含尺寸（尺寸归版本）
bool decode_signoff_payload(const uint8_t* data, size_t len, Signoff& out);
std::vector<uint8_t> encode_report_payload(const Report& r);
bool decode_report_payload(const uint8_t* data, size_t len, Report& out);
std::vector<uint8_t> encode_window_payload(const WindowReport& w);
bool decode_window_payload(const uint8_t* data, size_t len, WindowReport& out);

// ---- 段索引里携带的轻量元数据（打开库时不必解压数据块即可建目录） ----
struct VersionMeta {
  std::string version_id;
  std::string part_id;
  std::string source;
  std::string group_id;
  std::string fingerprint;
  int64_t captured_at_ms = 0;
  uint32_t dim_count = 0;
};
std::vector<uint8_t> encode_version_meta(const VersionMeta& m);
bool decode_version_meta(const uint8_t* d, size_t n, VersionMeta& out);

struct SignoffMeta {
  std::string signoff_no;
  std::string part_id;
  std::string version_id;
  std::string group_id;
  std::string signer;
  std::string fingerprint;
  int64_t signed_at_ms = 0;
  uint64_t seq = 0;
  uint8_t conclusion = 0;
};
std::vector<uint8_t> encode_signoff_meta(const SignoffMeta& m);
bool decode_signoff_meta(const uint8_t* d, size_t n, SignoffMeta& out);

struct ReportMeta {
  std::string report_id;
  std::string signoff_no;
  std::string part_id;
  std::string version_id;
  std::string fingerprint;
  std::string source;
  std::string group_id;
  std::string signer;
  int64_t signed_at_ms = 0;
  uint64_t seq = 0;
  uint8_t conclusion = 0;
};
std::vector<uint8_t> encode_report_meta(const ReportMeta& m);
bool decode_report_meta(const uint8_t* d, size_t n, ReportMeta& out);

struct WindowMeta {
  std::string window_id;
  std::string content_hash;
  uint64_t snapshot_seq = 0;
  int64_t from_ms = 0;
  int64_t to_ms = 0;
  int64_t generated_at_ms = 0;
  uint64_t entry_count = 0;
  uint64_t pass_count = 0;
  uint64_t fail_count = 0;
};
std::vector<uint8_t> encode_window_meta(const WindowMeta& m);
bool decode_window_meta(const uint8_t* d, size_t n, WindowMeta& out);

// 规范哈希：对窗口条目顺序敏感的确定性字节流求 FNV。
uint64_t hash_window_entries(const std::vector<WindowEntry>& entries);

// 由版本计算指纹（对版本载荷字节求 FNV）。
std::string version_fingerprint(const MeasurementVersion& v);
Conclusion evaluate(const MeasurementVersion& v);  // 逐尺寸判公差，任一超差即 Fail

// key 前缀工具。
std::string version_key(const std::string& id);
std::string signoff_key(const std::string& no);
std::string report_key(const std::string& no);
std::string window_key(const std::string& id);

}  // namespace lathebatch::detail
