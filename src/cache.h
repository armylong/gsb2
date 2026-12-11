#ifndef KV_SRC_CACHE_H_
#define KV_SRC_CACHE_H_

#include <cstddef>
#include <cstdint>
#include <functional>
#include <list>
#include <memory>
#include <mutex>
#include <unordered_map>

#include "kv/kv.h"
#include "node.h"

namespace kv {
namespace internal {

struct CacheStats {
  uint64_t hits = 0;
  uint64_t misses = 0;
  uint64_t evictions = 0;
  uint64_t bypasses = 0;
  uint64_t pages = 0;
  uint64_t capacity = 0;
};

class PageCache;

// RAII pin over a cache frame.  Move-only; the frame cannot be evicted while
// pinned.
struct CacheRep;

class PageGuard {
 public:
  PageGuard() = default;
  PageGuard(PageGuard&& o) noexcept;
  PageGuard& operator=(PageGuard&& o) noexcept;
  ~PageGuard();
  void reset();

  const char* data() const { return data_; }
  bool held() const { return data_ != nullptr; }
  uint64_t page_id() const { return page_id_; }

 private:
  friend class PageCache;
  PageGuard(PageCache* cache, CacheRep* rep, const char* data, uint64_t id)
      : cache_(cache), rep_(rep), data_(data), page_id_(id) {}
  PageCache* cache_ = nullptr;
  CacheRep* rep_ = nullptr;
  const char* data_ = nullptr;
  uint64_t page_id_ = kInvalidPage;
};

// Strict LRU with a HARD frame budget.
//
//  * TryGet never creates more than max_pages frames; a miss evicts the LRU
//    unpinned frame first.
//  * Pinned frames are never evicted or reused.  If every frame is pinned,
//    TryGet reports "not served" and the caller reads into a private buffer.
//    This keeps memory bounded no matter how many threads are active, and
//    cannot deadlock.
class PageCache {
 public:
  PageCache(size_t page_bytes, size_t max_pages);
  ~PageCache();
  PageCache(const PageCache&) = delete;
  PageCache& operator=(const PageCache&) = delete;

  using Loader = std::function<Status(uint64_t pid, char* out)>;

  // *served == true: guard holds a pinned frame.
  // *served == false: budget fully pinned; caller must use its own buffer.
  Status TryGet(uint64_t pid, const Loader& loader, PageGuard* out, bool* served);

  bool EraseIfUnpinned(uint64_t pid);
  size_t resident() const;
  size_t capacity() const { return max_pages_; }
  CacheStats Stats() const;
  void Clear();

  friend class PageGuard;
  void Unpin(CacheRep* f);
  void EvictOneLocked();

  size_t page_bytes_;
  size_t max_pages_;
  mutable std::mutex mu_;
  std::unordered_map<uint64_t, CacheRep*> frames_;
  std::list<CacheRep*> lru_;
  CacheStats stats_;
};

struct CacheRep {
  std::unique_ptr<char[]> buf;
  uint64_t id = kInvalidPage;
  uint32_t pins = 0;
  std::list<CacheRep*>::iterator lru_pos;
};

}  // namespace internal
}  // namespace kv

#endif  // KV_SRC_CACHE_H_
