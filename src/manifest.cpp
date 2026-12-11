#include "manifest.h"

#include <algorithm>
#include <cstring>
#include <set>

#include "common.h"

namespace lathebatch::detail {

std::vector<uint8_t> encode_manifest(const ManifestData& m) {
  ByteWriter w(512 + m.segments.size() * 128);
  w.u32(kManifestMagic);
  w.u16(m.version);
  w.u64(m.next_segment_id);
  w.u64(m.last_durable_seq);
  w.u32(uint32_t(m.segments.size()));
  for (const SegmentInfo& s : m.segments) {
    w.u64(s.id);
    w.str(s.file);
    w.u64(s.min_seq);
    w.u64(s.max_seq);
    w.u64(s.record_count);
    w.u64(s.bytes);
  }
  std::vector<uint8_t> body = w.take();
  ByteWriter c;
  c.u32(crc32_ieee(body));
  body.insert(body.end(), c.buffer().begin(), c.buffer().end());
  return body;
}

bool decode_manifest(const uint8_t* data, size_t len, ManifestData& out) {
  if (len < 4 + 2 + 4) return false;
  ByteReader r(data, len);
  uint32_t magic = r.u32();
  uint16_t version = r.u16();
  if (magic != kManifestMagic || version != kManifestVersion) return false;
  out.next_segment_id = r.u64();
  out.last_durable_seq = r.u64();
  uint32_t n = r.u32();
  if (!r.ok() || n > 1000000) return false;
  out.segments.clear();
  out.segments.reserve(n);
  for (uint32_t i = 0; i < n; ++i) {
    SegmentInfo s;
    s.id = r.u64();
    s.file = r.str();
    s.min_seq = r.u64();
    s.max_seq = r.u64();
    s.record_count = r.u64();
    s.bytes = r.u64();
    if (!r.ok()) return false;
    out.segments.push_back(std::move(s));
  }
  uint32_t want_crc = r.u32();
  if (!r.ok() || r.remaining() != 0) return false;
  // CRC 覆盖除末尾 4 字节外的全部内容。
  if (len < 4) return false;
  uint32_t got_crc = crc32_ieee(data, len - 4);
  return want_crc == got_crc;
}

const std::string& manifest_filename() {
  static const std::string name = "MANIFEST";
  return name;
}

std::string manifest_path(const std::string& dir) { return join_path(dir, manifest_filename()); }

void save_manifest_atomic(const std::string& dir, const ManifestData& m) {
  mkdir_p(dir);
  auto bytes = encode_manifest(m);
  atomic_write_file(manifest_path(dir), bytes);
}

ManifestData load_manifest_or_default(const std::string& dir) {
  std::string path = manifest_path(dir);
  if (!file_exists(path)) return ManifestData{};
  auto bytes = read_file_all(path);
  ManifestData m;
  if (!decode_manifest(bytes.data(), bytes.size(), m))
    throw StoreError(ErrorCode::Corruption, "MANIFEST 损坏，拒绝静默重建: " + path);
  return m;
}

static void gc_dir(const std::string& dir, const std::set<uint64_t>& live_ids, bool segment_dir) {
  if (!is_dir(dir)) return;
  for (const std::string& name : list_dir(dir)) {
    std::string full = join_path(dir, name);
    if (name.size() > 4 && name.compare(name.size() - 4, 4, ".tmp") == 0) {
      remove_file_if_exists(full);
      continue;
    }
    if (segment_dir && name.size() >= 8 && name.compare(0, 4, "seg-") == 0 &&
        name.compare(name.size() - 4, 4, ".sst") == 0) {
      uint64_t id = 0;
      try {
        id = std::stoull(name.substr(4, name.size() - 8));
      } catch (...) {
        continue;  // 不认识的文件名不动
      }
      if (!live_ids.count(id)) remove_file_if_exists(full);
    }
  }
  fsync_dir(dir);
}

void gc_orphan_files(const std::string& dir, const ManifestData& m) {
  std::set<uint64_t> live;
  for (const SegmentInfo& s : m.segments) live.insert(s.id);
  gc_dir(dir, live, false);
  gc_dir(join_path(dir, "segments"), live, true);
}

}  // namespace lathebatch::detail
