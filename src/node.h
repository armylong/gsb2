#ifndef KV_SRC_NODE_H_
#define KV_SRC_NODE_H_

#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

#include "kv/kv.h"
#include "util.h"

namespace kv {
namespace internal {

constexpr uint64_t kInvalidPage = ~uint64_t(0);
constexpr uint64_t kDataStart = 8192;   // meta slots occupy [0, 8192)
constexpr uint32_t kMetaSlotBytes = 4096;
constexpr uint32_t kPageHeader = 32;

enum PageType : uint8_t {
  kLeaf = 1,
  kInternal = 2,
  kOverflow = 3,
  kFreeList = 4,  // a chain page holding recyclable page ids
};

// Common page header (all little endian):
//   [0 ] u32 crc        checksum of bytes [4, page_bytes)
//   [4 ] u64 page id
//   [12] u8  type
//   [13] u8  flags      (zero)
//   [14] u16 count      entries (leaf/internal) or ids (free list)
//   [16] u32 aux        sum of entry bytes / chunk length / ids count
//   [20] u32 reserved   (zero)
//   [24] u64 next       overflow / free-list chain link
constexpr size_t kHdrCrc = 0;
constexpr size_t kHdrPageId = 4;
constexpr size_t kHdrType = 12;
constexpr size_t kHdrFlags = 13;
constexpr size_t kHdrCount = 14;
constexpr size_t kHdrAux = 16;
constexpr size_t kHdrReserved = 20;
constexpr size_t kHdrNext = 24;

// Leaf entry: u16 keylen | u32 value_len | u64 overflow_pid | key | [inline bytes]
// value_len is the total value length; when overflow_pid != kInvalidPage the
// value sits in an overflow chain and nothing is stored inline.
constexpr size_t kLeafEntryHdr = 14;
// Internal entry: u64 child | u16 keylen | key
constexpr size_t kInternalEntryHdr = 10;

inline int KeyCompare(std::string_view a, std::string_view b) {
  const size_t n = a.size() < b.size() ? a.size() : b.size();
  if (n > 0) {
    int c = std::memcmp(a.data(), b.data(), n);
    if (c != 0) return c < 0 ? -1 : 1;
  }
  if (a.size() == b.size()) return 0;
  return a.size() < b.size() ? -1 : 1;
}

uint32_t PageChecksum(const char* page, uint32_t page_bytes);
void SealPage(char* page, uint32_t page_bytes);
Status ValidatePage(const char* page, uint32_t page_bytes, uint64_t expect_pid,
                    uint8_t* type_out, uint16_t* count_out);

// ---- views -------------------------------------------------------------------

class LeafView {
 public:
  LeafView(const char* page, uint32_t page_bytes);
  uint16_t count() const { return count_; }

  const char* entry(int i) const;  // O(i); scans use the iterator below
  static std::string_view KeyOf(const char* e);
  static uint32_t ValueLenOf(const char* e);
  static uint64_t OverflowOf(const char* e);
  static const char* InlineValueOf(const char* e);
  static uint32_t EntryBytes(const char* e);

  std::string_view key(int i) const { return KeyOf(entry(i)); }
  std::string_view first_key() const { return count_ ? key(0) : std::string_view(); }
  std::string_view last_key() const {
    return count_ ? key(count_ - 1) : std::string_view();
  }
  int LowerBound(std::string_view target) const;
  int Find(std::string_view target) const;

 private:
  const char* base_;
  uint32_t page_bytes_;
  uint16_t count_;
  uint32_t used_bytes_;
};

class InternalView {
 public:
  InternalView(const char* page, uint32_t page_bytes);
  uint16_t count() const { return count_; }

  const char* entry(int i) const;
  static uint64_t ChildOf(const char* e);
  static std::string_view KeyOf(const char* e);
  static uint32_t EntryBytes(const char* e);

  uint64_t child(int i) const { return ChildOf(entry(i)); }
  std::string_view key(int i) const { return KeyOf(entry(i)); }
  int ChildIndex(std::string_view target) const;

 private:
  const char* base_;
  uint32_t page_bytes_;
  uint16_t count_;
  uint32_t used_bytes_;
};

// ---- building ----------------------------------------------------------------

struct LeafEntry {
  std::string key;
  std::string value;       // inline; empty for overflow entries
  uint32_t value_len = 0;
  uint64_t overflow = kInvalidPage;
};

struct InternalEntry {
  uint64_t child = kInvalidPage;
  std::string key;
};

uint32_t LeafEntryBytes(const LeafEntry& e);
uint32_t InternalEntryBytes(const InternalEntry& e);

void SerializeLeaf(const std::vector<LeafEntry>& entries, size_t begin,
                   size_t end, char* dst, uint64_t page_id, uint32_t page_bytes);
void SerializeInternal(const std::vector<InternalEntry>& entries, size_t begin,
                       size_t end, char* dst, uint64_t page_id, uint32_t page_bytes);
void SerializeOverflow(const char* data, uint32_t len, uint64_t next, char* dst,
                       uint64_t page_id, uint32_t page_bytes);
// Free-list page: u64 ids[count] at the payload start, chain in `next`.
void SerializeFreeList(const uint64_t* ids, uint32_t count, uint64_t next,
                       char* dst, uint64_t page_id, uint32_t page_bytes);
Status ParseFreeList(const char* page, uint32_t page_bytes,
                     const uint64_t** ids, uint32_t* count, uint64_t* next);

uint32_t OverflowCapacity(uint32_t page_bytes);
uint32_t FreeListCapacity(uint32_t page_bytes);
inline uint32_t MaxInlineValue(uint32_t page_bytes) { return page_bytes / 8; }
inline uint32_t MaxKeyBytes(uint32_t page_bytes) { return page_bytes / 4; }
inline uint32_t LeafCapacity(uint32_t page_bytes) { return page_bytes - kPageHeader; }

}  // namespace internal
}  // namespace kv

#endif  // KV_SRC_NODE_H_
