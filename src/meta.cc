#include "meta.h"

#include <cstring>

namespace kv {
namespace internal {

namespace {
constexpr size_t kOffMagic = 0;
constexpr size_t kOffVersion = 4;
constexpr size_t kOffSeq = 8;
constexpr size_t kOffPayloadBytes = 16;
constexpr size_t kOffPayloadCrc = 24;
constexpr size_t kOffHeaderCrc = 28;
constexpr size_t kOffPayload = kMetaSlotHeader;

constexpr size_t kPayPageBytes = 0;     // u32
constexpr size_t kPayRoot = 4;          // u64
constexpr size_t kPayHeight = 12;       // u32
constexpr size_t kPayNextPid = 16;      // u64
constexpr size_t kPayLiveKeys = 24;     // u64
constexpr size_t kPayLiveBytes = 32;    // u64
constexpr size_t kPayCommits = 40;      // u64
constexpr size_t kPayCompactions = 48;  // u64
constexpr size_t kPayloadSize = 56;
}  // namespace

void SerializeMeta(const MetaRecord& r, char* slot) {
  std::memset(slot, 0, kMetaSlotBytes);
  Encode32(slot + kOffMagic, kMetaMagic);
  Encode32(slot + kOffVersion, kMetaVersion);
  Encode64(slot + kOffSeq, r.seq);
  Encode32(slot + kOffPayloadBytes, kPayloadSize);
  char* p = slot + kOffPayload;
  Encode32(p + kPayPageBytes, r.page_bytes);
  Encode64(p + kPayRoot, r.root);
  Encode32(p + kPayHeight, r.tree_height);
  Encode64(p + kPayNextPid, r.next_page_id);
  Encode64(p + kPayLiveKeys, r.live_keys);
  Encode64(p + kPayLiveBytes, r.live_bytes);
  Encode64(p + kPayCommits, r.commits);
  Encode64(p + kPayCompactions, r.compactions);
  Encode32(slot + kOffPayloadCrc, Crc32c::Compute(p, kPayloadSize));
  Encode32(slot + kOffHeaderCrc, Crc32c::Compute(slot, kOffHeaderCrc));
}

Status ParseMeta(const char* slot, MetaRecord* out) {
  if (Decode32(slot + kOffMagic) != kMetaMagic) {
    return Status::Corruption("meta magic mismatch");
  }
  if (Decode32(slot + kOffVersion) != kMetaVersion) {
    return Status::Corruption("meta version mismatch");
  }
  if (Crc32c::Compute(slot, kOffHeaderCrc) != Decode32(slot + kOffHeaderCrc)) {
    return Status::Corruption("meta header checksum mismatch");
  }
  if (Decode32(slot + kOffPayloadBytes) != kPayloadSize) {
    return Status::Corruption("meta payload size mismatch");
  }
  const char* p = slot + kOffPayload;
  if (Crc32c::Compute(p, kPayloadSize) != Decode32(slot + kOffPayloadCrc)) {
    return Status::Corruption("meta payload checksum mismatch");
  }
  MetaRecord r;
  r.seq = Decode64(slot + kOffSeq);
  r.page_bytes = Decode32(p + kPayPageBytes);
  r.root = Decode64(p + kPayRoot);
  r.tree_height = Decode32(p + kPayHeight);
  r.next_page_id = Decode64(p + kPayNextPid);
  r.live_keys = Decode64(p + kPayLiveKeys);
  r.live_bytes = Decode64(p + kPayLiveBytes);
  r.commits = Decode64(p + kPayCommits);
  r.compactions = Decode64(p + kPayCompactions);
  if (!IsPowerOfTwo(r.page_bytes) || r.page_bytes < 1024 || r.page_bytes > 65536) {
    return Status::Corruption("meta page size invalid");
  }
  *out = r;
  return Status::OK();
}

}  // namespace internal
}  // namespace kv
