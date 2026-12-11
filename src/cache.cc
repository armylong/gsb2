#include "cache.h"

namespace kv {
namespace internal {

PageGuard::PageGuard(PageGuard&& o) noexcept { *this = std::move(o); }

PageGuard& PageGuard::operator=(PageGuard&& o) noexcept {
  if (this != &o) {
    reset();
    cache_ = o.cache_;
    rep_ = o.rep_;
    data_ = o.data_;
    page_id_ = o.page_id_;
    o.cache_ = nullptr;
    o.rep_ = nullptr;
    o.data_ = nullptr;
    o.page_id_ = kInvalidPage;
  }
  return *this;
}

PageGuard::~PageGuard() { reset(); }

void PageGuard::reset() {
  if (cache_ && rep_) cache_->Unpin(rep_);
  cache_ = nullptr;
  rep_ = nullptr;
  data_ = nullptr;
  page_id_ = kInvalidPage;
}

PageCache::PageCache(size_t page_bytes, size_t max_pages)
    : page_bytes_(page_bytes), max_pages_(max_pages < 8 ? 8 : max_pages) {}

PageCache::~PageCache() { Clear(); }

void PageCache::Clear() {
  std::lock_guard<std::mutex> lk(mu_);
  for (auto& kv : frames_) delete kv.second;
  frames_.clear();
  lru_.clear();
}

size_t PageCache::resident() const {
  std::lock_guard<std::mutex> lk(mu_);
  return frames_.size();
}

CacheStats PageCache::Stats() const {
  std::lock_guard<std::mutex> lk(mu_);
  CacheStats s = stats_;
  s.pages = frames_.size();
  s.capacity = max_pages_;
  return s;
}

bool PageCache::EraseIfUnpinned(uint64_t pid) {
  std::lock_guard<std::mutex> lk(mu_);
  auto it = frames_.find(pid);
  if (it == frames_.end()) return true;
  CacheRep* f = it->second;
  if (f->pins > 0) return false;
  lru_.erase(f->lru_pos);
  frames_.erase(it);
  delete f;
  return true;
}

void PageCache::EvictOneLocked() {
  if (lru_.empty()) return;
  CacheRep* f = lru_.back();
  lru_.pop_back();
  frames_.erase(f->id);
  delete f;
  stats_.evictions++;
}

Status PageCache::TryGet(uint64_t pid, const Loader& loader, PageGuard* out,
                         bool* served) {
  *served = false;
  CacheRep* frame = nullptr;
  bool load_needed = false;
  {
    std::lock_guard<std::mutex> lk(mu_);
    auto it = frames_.find(pid);
    if (it != frames_.end()) {
      frame = it->second;
      if (frame->pins == 0) lru_.erase(frame->lru_pos);
      frame->pins++;
      stats_.hits++;
    } else if (frames_.size() < max_pages_) {
      frame = new CacheRep();
      frame->buf.reset(new char[page_bytes_]);
      frame->id = pid;
      frame->pins = 1;
      frames_[pid] = frame;
      stats_.misses++;
      load_needed = true;
    } else if (!lru_.empty()) {
      EvictOneLocked();
      frame = new CacheRep();
      frame->buf.reset(new char[page_bytes_]);
      frame->id = pid;
      frame->pins = 1;
      frames_[pid] = frame;
      stats_.misses++;
      load_needed = true;
    } else {
      // Every resident frame is pinned: bypass, do not exceed budget.
      stats_.bypasses++;
      return Status::OK();
    }
  }
  if (load_needed) {
    Status s = loader(pid, frame->buf.get());
    if (!s.ok()) {
      std::lock_guard<std::mutex> lk(mu_);
      frame->pins--;
      if (frame->pins == 0) {
        lru_.push_front(frame);
        frame->lru_pos = lru_.begin();
      }
      return s;
    }
  }
  *out = PageGuard(this, frame, frame->buf.get(), pid);
  *served = true;
  return Status::OK();
}

void PageCache::Unpin(CacheRep* f) {
  std::lock_guard<std::mutex> lk(mu_);
  f->pins--;
  if (f->pins == 0) {
    lru_.push_front(f);
    f->lru_pos = lru_.begin();
  }
}

}  // namespace internal
}  // namespace kv
