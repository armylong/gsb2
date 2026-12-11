#include "node.h"

#include <cstring>

namespace kv {
namespace internal {

uint32_t PageChecksum(const char* page, uint32_t page_bytes) {
  return Crc32c::Compute(page + 4, page_bytes - 4);
}

void SealPage(char* page, uint32_t page_bytes) {
  Encode32(page + kHdrCrc, 0);
  Encode32(page + kHdrCrc, PageChecksum(page, page_bytes));
}

Status ValidatePage(const char* page, uint32_t page_bytes, uint64_t expect_pid,
                    uint8_t* type_out, uint16_t* count_out) {
  if (Decode32(page + kHdrCrc) != PageChecksum(page, page_bytes)) {
    return Status::Corruption("page checksum mismatch");
  }
  if (expect_pid != kInvalidPage && Decode64(page + kHdrPageId) != expect_pid) {
    return Status::Corruption("page id mismatch: wanted " +
                              std::to_string(expect_pid) + " got " +
                              std::to_string(Decode64(page + kHdrPageId)));
  }
  uint8_t type = static_cast<uint8_t>(page[kHdrType]);
  if (type != kLeaf && type != kInternal && type != kOverflow &&
      type != kFreeList) {
    return Status::Corruption("bad page type " + std::to_string(type));
  }
  if (type_out) *type_out = type;
  if (count_out) *count_out = Decode16(page + kHdrCount);
  return Status::OK();
}

// ---- leaf accessors ----------------------------------------------------------

std::string_view LeafView::KeyOf(const char* e) {
  return std::string_view(e + kLeafEntryHdr, Decode16(e));
}
uint32_t LeafView::ValueLenOf(const char* e) { return Decode32(e + 2); }
uint64_t LeafView::OverflowOf(const char* e) { return Decode64(e + 6); }
const char* LeafView::InlineValueOf(const char* e) {
  if (Decode64(e + 6) != kInvalidPage) return nullptr;
  return e + kLeafEntryHdr + Decode16(e);
}
uint32_t LeafView::EntryBytes(const char* e) {
  uint32_t inline_len = Decode64(e + 6) == kInvalidPage ? Decode32(e + 2) : 0;
  return static_cast<uint32_t>(kLeafEntryHdr) + Decode16(e) + inline_len;
}

LeafView::LeafView(const char* page, uint32_t page_bytes)
    : base_(page), page_bytes_(page_bytes) {
  count_ = Decode16(page + kHdrCount);
}

const char* LeafView::entry(int i) const {
  const char* e = base_ + kPageHeader;
  for (int j = 0; j < i; j++) e += EntryBytes(e);
  return e;
}

int LeafView::LowerBound(std::string_view target) const {
  // Keys are sorted; a linear walk is cheap for a page-sized table and avoids
  // the O(n) random access that a binary search would incur over the packed
  // slot representation.  We jump roughly by payload size to keep it short.
  const char* e = base_ + kPageHeader;
  for (int i = 0; i < count_; i++) {
    if (KeyCompare(KeyOf(e), target) >= 0) return i;
    e += EntryBytes(e);
  }
  return count_;
}

int LeafView::Find(std::string_view target) const {
  const char* e = base_ + kPageHeader;
  for (int i = 0; i < count_; i++) {
    int c = KeyCompare(KeyOf(e), target);
    if (c == 0) return i;
    if (c > 0) return -1;
    e += EntryBytes(e);
  }
  return -1;
}

// ---- internal accessors ------------------------------------------------------

std::string_view InternalView::KeyOf(const char* e) {
  return std::string_view(e + kInternalEntryHdr, Decode16(e + 8));
}
uint64_t InternalView::ChildOf(const char* e) { return Decode64(e); }
uint32_t InternalView::EntryBytes(const char* e) {
  return static_cast<uint32_t>(kInternalEntryHdr) + Decode16(e + 8);
}

InternalView::InternalView(const char* page, uint32_t page_bytes)
    : base_(page), page_bytes_(page_bytes) {
  count_ = Decode16(page + kHdrCount);
}

const char* InternalView::entry(int i) const {
  const char* e = base_ + kPageHeader;
  for (int j = 0; j < i; j++) e += EntryBytes(e);
  return e;
}

int InternalView::ChildIndex(std::string_view target) const {
  // Find the last entry whose key <= target; entry 0 has an empty key so the
  // result is always valid.
  const char* e = base_ + kPageHeader;
  int idx = 0;
  for (int i = 1; i < count_; i++) {
    e += EntryBytes(e);
    if (KeyCompare(KeyOf(e), target) > 0) break;
    idx = i;
  }
  return idx;
}

// ---- serialization -----------------------------------------------------------

uint32_t LeafEntryBytes(const LeafEntry& e) {
  uint32_t stored = e.overflow == kInvalidPage ? static_cast<uint32_t>(e.value.size()) : 0;
  return static_cast<uint32_t>(kLeafEntryHdr + e.key.size() + stored);
}
uint32_t InternalEntryBytes(const InternalEntry& e) {
  return static_cast<uint32_t>(kInternalEntryHdr + e.key.size());
}

static void InitHeader(char* dst, uint8_t type, uint16_t count, uint32_t aux,
                       uint64_t page_id, uint64_t next, uint32_t page_bytes) {
  std::memset(dst, 0, page_bytes);
  Encode64(dst + kHdrPageId, page_id);
  dst[kHdrType] = static_cast<char>(type);
  dst[kHdrFlags] = 0;
  Encode16(dst + kHdrCount, count);
  Encode32(dst + kHdrAux, aux);
  Encode64(dst + kHdrNext, next);
}

void SerializeLeaf(const std::vector<LeafEntry>& entries, size_t begin,
                   size_t end, char* dst, uint64_t page_id, uint32_t page_bytes) {
  uint32_t aux = 0;
  for (size_t i = begin; i < end; i++) aux += LeafEntryBytes(entries[i]);
  InitHeader(dst, kLeaf, static_cast<uint16_t>(end - begin), aux, page_id,
             kInvalidPage, page_bytes);
  char* p = dst + kPageHeader;
  for (size_t i = begin; i < end; i++) {
    const LeafEntry& e = entries[i];
    Encode16(p, static_cast<uint16_t>(e.key.size()));
    Encode32(p + 2, e.value_len);
    Encode64(p + 6, e.overflow);
    std::memcpy(p + kLeafEntryHdr, e.key.data(), e.key.size());
    p += kLeafEntryHdr + e.key.size();
    if (e.overflow == kInvalidPage) {
      std::memcpy(p, e.value.data(), e.value.size());
      p += e.value.size();
    }
  }
  SealPage(dst, page_bytes);
}

void SerializeInternal(const std::vector<InternalEntry>& entries, size_t begin,
                       size_t end, char* dst, uint64_t page_id,
                       uint32_t page_bytes) {
  uint32_t aux = 0;
  for (size_t i = begin; i < end; i++) aux += InternalEntryBytes(entries[i]);
  InitHeader(dst, kInternal, static_cast<uint16_t>(end - begin), aux, page_id,
             kInvalidPage, page_bytes);
  char* p = dst + kPageHeader;
  for (size_t i = begin; i < end; i++) {
    const InternalEntry& e = entries[i];
    Encode64(p, e.child);
    Encode16(p + 8, static_cast<uint16_t>(e.key.size()));
    std::memcpy(p + kInternalEntryHdr, e.key.data(), e.key.size());
    p += kInternalEntryHdr + e.key.size();
  }
  SealPage(dst, page_bytes);
}

void SerializeOverflow(const char* data, uint32_t len, uint64_t next, char* dst,
                       uint64_t page_id, uint32_t page_bytes) {
  InitHeader(dst, kOverflow, 0, len, page_id, next, page_bytes);
  if (len > 0) std::memcpy(dst + kPageHeader, data, len);
  SealPage(dst, page_bytes);
}

void SerializeFreeList(const uint64_t* ids, uint32_t count, uint64_t next,
                       char* dst, uint64_t page_id, uint32_t page_bytes) {
  InitHeader(dst, kFreeList, static_cast<uint16_t>(count),
             count * static_cast<uint32_t>(sizeof(uint64_t)), page_id, next,
             page_bytes);
  if (count > 0) {
    std::memcpy(dst + kPageHeader, ids, count * sizeof(uint64_t));
  }
  SealPage(dst, page_bytes);
}

Status ParseFreeList(const char* page, uint32_t page_bytes,
                     const uint64_t** ids, uint32_t* count, uint64_t* next) {
  uint8_t type = 0;
  uint16_t cnt = 0;
  Status s = ValidatePage(page, page_bytes, kInvalidPage, &type, &cnt);
  if (!s.ok()) return s;
  if (type != kFreeList) return Status::Corruption("not a free-list page");
  uint32_t n = static_cast<uint32_t>(cnt);
  if (static_cast<uint64_t>(n) * sizeof(uint64_t) > page_bytes - kPageHeader) {
    return Status::Corruption("free-list page overflow");
  }
  *ids = reinterpret_cast<const uint64_t*>(page + kPageHeader);
  *count = n;
  *next = Decode64(page + kHdrNext);
  return Status::OK();
}

uint32_t OverflowCapacity(uint32_t page_bytes) { return page_bytes - kPageHeader; }
uint32_t FreeListCapacity(uint32_t page_bytes) {
  return (page_bytes - kPageHeader) / sizeof(uint64_t);
}

}  // namespace internal
}  // namespace kv
