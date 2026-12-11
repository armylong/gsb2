#ifndef KV_SRC_META_H_
#define KV_SRC_META_H_

#include <cstdint>

#include "kv/kv.h"
#include "node.h"

namespace kv {
namespace internal {

constexpr uint32_t kMetaMagic = 0x4B565354;  // "KVST"
constexpr uint32_t kMetaVersion = 1;
constexpr uint32_t kMetaSlotHeader = 64;

// Two slots live in [0, 8192).  The higher sequence number with valid checksums
// wins; the other is a crash-safe fallback.  Free space is NOT persisted: on
// open every page id below next_page_id that the committed root does not reach
// is garbage and is reclaimed.  That is the whole space-leak story.
struct MetaRecord {
  uint64_t seq = 0;
  uint32_t page_bytes = 0;
  uint64_t root = kInvalidPage;
  uint32_t tree_height = 0;
  uint64_t next_page_id = 0;
  uint64_t live_keys = 0;
  uint64_t live_bytes = 0;
  uint64_t commits = 0;
  uint64_t compactions = 0;
};

void SerializeMeta(const MetaRecord& rec, char* slot);
Status ParseMeta(const char* slot, MetaRecord* out);

}  // namespace internal
}  // namespace kv

#endif  // KV_SRC_META_H_
