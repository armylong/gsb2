#ifndef KV_SRC_CURSOR_H_
#define KV_SRC_CURSOR_H_

#include <memory>
#include <string>
#include <string_view>
#include <vector>

#include "engine.h"
#include "kv/kv.h"

namespace kv {

// Defined here so the public Cursor can wrap it without exposing internals.
class CursorImpl;

namespace internal {

// Snapshot-consistent ordered iterator.
//
// Keeps an explicit root-to-leaf path plus the key interval of every level.
// Stepping is local: advance within the current leaf, and when the leaf ends
// walk up to the nearest ancestor that has a next sibling and re-descend.  Every
// step reads only the snapshot root, so a page evicted from the cache is re-read
// with identical bytes and can never skip or duplicate a key.
class SnapshotCursor {
 public:
  SnapshotCursor(DBImpl* db, Snapshot snap) : db_(db), snap_(snap) {}
  ~SnapshotCursor() = default;

  Status Init(const ScanOptions& opts);
  bool Valid() const { return valid_; }
  std::string_view key() const { return key_; }
  std::string_view value() const { return value_; }
  Status status() const { return status_; }

  void SeekToFirst();
  void SeekToLast();
  void Seek(std::string_view target);
  void Next();
  void Prev();

 private:
  // One descent level.
  struct Level {
    uint64_t pid = kInvalidPage;
    uint32_t height = 0;   // 1 = leaf, 2+ = internal
    int child = 0;         // chosen child index (internal); unused for leaf
    std::string lo;        // lower bound of the chosen child ("" = -infinity)
    std::string hi;        // upper bound of the chosen child ("" = +infinity)
  };

  Status Descend(std::string_view target, std::vector<Level>* path,
                 PageRef* leaf_ref, uint64_t* leaf_pid);
  Status EmitAt(const std::vector<Level>& path, PageRef* leaf_ref, int idx);
  Status PositionGE(std::string_view target);
  Status PositionLE(std::string_view target);
  Status StepForward();
  Status StepBackward();
  bool InRange(std::string_view k) const;
  void Fail(Status s) {
    status_ = std::move(s);
    valid_ = false;
  }

  DBImpl* db_;
  Snapshot snap_;
  ScanOptions opts_;
  bool has_lo_ = false;
  bool has_hi_ = false;
  std::string lo_, hi_;
  bool valid_ = false;
  std::string key_, value_;
  std::vector<Level> path_;  // current root-to-leaf path
  uint64_t leaf_pid_ = kInvalidPage;
  Status status_;
};

}  // namespace internal
}  // namespace kv

#endif  // KV_SRC_CURSOR_H_
