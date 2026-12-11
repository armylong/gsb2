// MANIFEST：当前段文件集合与序号水位。写入走 临时文件+fsync+rename+目录 fsync，
// 因此任何崩溃点上 MANIFEST 要么是旧版要么是新版，不会出现半截清单。
#pragma once

#include <cstdint>
#include <string>
#include <vector>

namespace lathebatch::detail {

constexpr uint32_t kManifestMagic = 0x464d424cu;  // "LBMF"
constexpr uint16_t kManifestVersion = 1;

struct SegmentInfo {
  uint64_t id = 0;
  std::string file;        // 相对库目录的路径，如 segments/seg-000001.sst
  uint64_t min_seq = 0;
  uint64_t max_seq = 0;
  uint64_t record_count = 0;
  uint64_t bytes = 0;
};

struct ManifestData {
  uint16_t version = kManifestVersion;
  uint64_t next_segment_id = 1;
  uint64_t last_durable_seq = 0;  // 清单中所有段已覆盖到的提交序号
  std::vector<SegmentInfo> segments;
};

std::vector<uint8_t> encode_manifest(const ManifestData& m);
bool decode_manifest(const uint8_t* data, size_t len, ManifestData& out);

const std::string& manifest_filename();
std::string manifest_path(const std::string& dir);

// 原子写 MANIFEST（同目录 MANIFEST.tmp -> rename）。
void save_manifest_atomic(const std::string& dir, const ManifestData& m);
// 读取 MANIFEST；文件不存在时返回默认空清单（全新库）。
ManifestData load_manifest_or_default(const std::string& dir);

// 启动时清理：删除 *.tmp 残留，以及清单未引用的 seg-*.sst 孤儿段。
void gc_orphan_files(const std::string& dir, const ManifestData& m);

}  // namespace lathebatch::detail
