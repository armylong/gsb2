#ifndef KV_SRC_PAGETABLE_H_
#define KV_SRC_PAGETABLE_H_

#include <cstdint>
#include <unordered_map>
#include <vector>

#include "kv/kv.h"
#include "node.h"

namespace kv {
namespace internal {

// Collects pages produced by a transaction before they are flushed.  Pages live
// in heap buffers, so a transaction is not limited by the cache budget: the
// cache budget bounds what *readers* keep resident, not what a writer may
// build.
//
// The txn also tracks which page ids it allocates and which previously
// committed pages it stops referencing; the DB turns those into free lists at
// commit time.
class PageTable {
 public:
  PageTable(uint32_t page_bytes, uint64_t seq) : page_bytes_(page_bytes), seq_(seq) {}

  uint32_t page_bytes() const { return page_bytes_; }
  uint64_t seq() const { return seq_; }

  struct NewPage {
    uint64_t id;
    std::vector<char> data;
    uint8_t type;
  };

  // Adds a page; returns its platform pointer for serialization.
  char* AddPage(uint64_t id, uint8_t type);
  void SetType(uint64_t id, uint8_t type);
  bool HasPage(uint64_t id) const { return pages_.find(id) != pages_.end(); }

  size_t NumPages() const { return pages_.size(); }
  const std::unordered_map<uint64_t, NewPage>& pages() const { return pages_; }

  // Ids allocated by this txn (fresh ids and recycled ids).
  void AddAllocated(uint64_t id) { allocated_.push_back(id); }
  const std::vector<uint64_t>& allocated() const { return allocated_; }

  // Committed pages this txn dropped.
  void AddDeferred(uint64_t id) { deferred_.push_back(id); }
  const std::vector<uint64_t>& deferred() const { return deferred_; }

 private:
  uint32_t page_bytes_;
  uint64_t seq_;
  std::unordered_map<uint64_t, NewPage> pages_;
  std::vector<uint64_t> allocated_;
  std::vector<uint64_t> deferred_;
};

}  // namespace internal
}  // namespace kv

#endif  // KV_SRC_PAGETABLE_H_
