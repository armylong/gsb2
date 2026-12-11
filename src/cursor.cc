#include "cursor.h"

#include <algorithm>

namespace kv {
namespace internal {

Status SnapshotCursor::Init(const ScanOptions& opts) {
  opts_ = opts;
  has_lo_ = opts.bounded_lower;
  has_hi_ = opts.bounded_upper;
  lo_ = opts.lower;
  hi_ = opts.upper;
  status_ = Status::OK();
  valid_ = false;
  path_.clear();
  if (snap_.root == kInvalidPage) return Status::OK();
  if (opts_.reverse) SeekToLast();
  else SeekToFirst();
  return status_;
}

bool SnapshotCursor::InRange(std::string_view k) const {
  if (has_lo_ && KeyCompare(k, lo_) < 0) return false;
  if (has_hi_) {
    int c = KeyCompare(k, hi_);
    if (opts_.upper_inclusive ? c > 0 : c >= 0) return false;
  }
  return true;
}

// Descend to a leaf for `target`, recording each level's chosen child and the
// key interval that child covers.  On return `path` ends with the leaf level
// (height 1); caller holds `leaf_ref`.
Status SnapshotCursor::Descend(std::string_view target, std::vector<Level>* path,
                               PageRef* leaf_ref, uint64_t* leaf_pid) {
  path->clear();
  if (snap_.root == kInvalidPage) return Status::OK();
  uint64_t pid = snap_.root;
  uint32_t height = snap_.height;
  std::string lo, hi;  // exact interval covered by the current node
  while (height >= 2) {
    PageRef ref;
    Status s = db_->Fetch(pid, kInternal, &ref);
    if (!s.ok()) return s;
    InternalView view(ref.raw(), db_->page_bytes());
    if (view.count() == 0) return Status::Corruption("empty internal page");
    int ci = view.ChildIndex(target);
    Level lv;
    lv.pid = pid;
    lv.height = height;
    lv.child = ci;
    lv.lo = lo;
    // Upper bound of this child is the next child's key, unless it is the last.
    if (ci + 1 < view.count()) lv.hi = std::string(view.key(ci + 1));
    else lv.hi = hi;
    path->push_back(lv);
    std::string child_lo;
    if (ci > 0) child_lo = std::string(view.key(ci));
    lo = std::move(child_lo);
    if (ci + 1 < view.count()) hi = path->back().hi;
    pid = view.child(ci);
    height--;
  }
  Level leaf;
  leaf.pid = pid;
  leaf.height = 1;
  leaf.lo = lo;
  leaf.hi = hi;
  path->push_back(leaf);
  Status s = db_->Fetch(pid, kLeaf, leaf_ref);
  if (!s.ok()) return s;
  *leaf_pid = pid;
  return Status::OK();
}

Status SnapshotCursor::EmitAt(const std::vector<Level>& path, PageRef* leaf_ref,
                              int idx) {
  LeafView view(leaf_ref->raw(), db_->page_bytes());
  key_.assign(view.key(idx));
  const char* e = view.entry(idx);
  uint64_t ov = LeafView::OverflowOf(e);
  uint32_t len = LeafView::ValueLenOf(e);
  if (ov == kInvalidPage) {
    value_.assign(LeafView::InlineValueOf(e), len);
  } else {
    Status s = db_->ReadOverflowValue(ov, len, &value_);
    if (!s.ok()) return s;
  }
  leaf_pid_ = leaf_ref->pid;
  // Persist the path with the entry index at the leaf level.
  path_ = path;
  path_.back().child = idx;
  valid_ = true;
  return Status::OK();
}

void SnapshotCursor::SeekToFirst() {
  status_ = Status::OK();
  valid_ = false;
  if (snap_.root == kInvalidPage) return;
  std::string target = has_lo_ ? lo_ : std::string();
  Status s = PositionGE(target);
  if (!s.ok()) Fail(s);
}

void SnapshotCursor::SeekToLast() {
  status_ = Status::OK();
  valid_ = false;
  if (snap_.root == kInvalidPage) return;
  std::string target = has_hi_ ? hi_ : std::string();
  Status s = PositionLE(target);
  if (!s.ok()) Fail(s);
}

void SnapshotCursor::Seek(std::string_view target) {
  status_ = Status::OK();
  valid_ = false;
  if (snap_.root == kInvalidPage) return;
  Status s = opts_.reverse ? PositionLE(target) : PositionGE(target);
  if (!s.ok()) Fail(s);
  if (valid_ && !InRange(key_)) valid_ = false;
}

// First key >= target, then clip to bounds by stepping in scan direction.
Status SnapshotCursor::PositionGE(std::string_view target) {
  PageRef leaf;
  uint64_t leaf_pid;
  std::vector<Level> path;
  Status s = Descend(target, &path, &leaf, &leaf_pid);
  if (!s.ok()) return s;
  if (leaf_pid == kInvalidPage) { valid_ = false; return Status::OK(); }
  LeafView view(leaf.raw(), db_->page_bytes());
  int idx = view.LowerBound(target);
  if (idx >= view.count()) {
    // Move to the next leaf via the path, then to its first entry.
    path_ = path;
    return StepForward();
  }
  if (!InRange(view.key(idx))) {
    // Above the upper bound means the scan is over.
    if (has_hi_ && KeyCompare(view.key(idx), hi_) >= 0) { valid_ = false; return Status::OK(); }
    // Below the lower bound: keep stepping forward.
    path_ = path;
    path_.back().child = idx;
    valid_ = true;
    key_.assign(view.key(idx));
    return StepForward();
  }
  return EmitAt(path, &leaf, idx);
}

// Last key <= target.
Status SnapshotCursor::PositionLE(std::string_view target) {
  PageRef leaf;
  uint64_t leaf_pid;
  std::vector<Level> path;
  Status s = Descend(target, &path, &leaf, &leaf_pid);
  if (!s.ok()) return s;
  if (leaf_pid == kInvalidPage) { valid_ = false; return Status::OK(); }
  LeafView view(leaf.raw(), db_->page_bytes());
  int n = view.count();
  if (n == 0) { valid_ = false; return Status::OK(); }
  int lb = view.LowerBound(target);
  int idx = (lb < n && KeyCompare(view.key(lb), target) == 0) ? lb : lb - 1;
  if (idx < 0) {
    path_ = path;
    return StepBackward();
  }
  if (!InRange(view.key(idx))) {
    if (has_lo_ && KeyCompare(view.key(idx), lo_) < 0) { valid_ = false; return Status::OK(); }
    if (has_hi_ && KeyCompare(view.key(idx), hi_) > 0) {
      path_ = path;
      path_.back().child = idx;
      valid_ = true;
      key_.assign(view.key(idx));
      return StepBackward();
    }
  }
  return EmitAt(path, &leaf, idx);
}

Status SnapshotCursor::StepForward() {
  for (;;) {
    if (!valid_) return Status::OK();
    PageRef leaf;
    Status s = db_->Fetch(leaf_pid_, kLeaf, &leaf);
    if (!s.ok()) return s;
    LeafView view(leaf.raw(), db_->page_bytes());
    int idx = path_.back().child;
    if (idx + 1 < view.count()) {
      int next = idx + 1;
      if (InRange(view.key(next))) return EmitAt(path_, &leaf, next);
      // Out of range (too high): done.
      if (has_hi_ && KeyCompare(view.key(next), hi_) >= 0) { valid_ = false; return Status::OK(); }
      // Too low (below lo): keep advancing.
      path_.back().child = next;
      key_.assign(view.key(next));
      continue;
    }
    // This leaf is exhausted: pop to the nearest ancestor with a next sibling.
    std::vector<Level> path = path_;
    int level = static_cast<int>(path.size()) - 2;
    uint64_t next_pid = kInvalidPage;
    std::string child_lo, child_hi;
    uint64_t cur_pid = path_.back().pid;
    while (level >= 0) {
      PageRef iref;
      s = db_->Fetch(path[level].pid, kInternal, &iref);
      if (!s.ok()) return s;
      InternalView iview(iref.raw(), db_->page_bytes());
      int ci = path[level].child;
      if (ci + 1 < iview.count()) {
        next_pid = iview.child(ci + 1);
        path[level].child = ci + 1;
        child_lo = std::string(iview.key(ci + 1));
        child_hi = (ci + 2 < iview.count()) ? std::string(iview.key(ci + 2))
                                            : path[level].hi;
        // Truncate the path down to this ancestor + descend leftmost.
        path.resize(level + 1);
        break;
      }
      level--;
    }
    if (next_pid == kInvalidPage) { valid_ = false; return Status::OK(); }
    // Descend the chosen sibling to its leftmost leaf.
    std::vector<Level> np = path;
    uint64_t pid = next_pid;
    uint32_t h = path.back().height - 1;
    std::string lo = child_lo, hi = child_hi;
    // Leftmost descent: child 0 covers [lo, key(1)) or [lo, hi) if only child.
    while (h >= 2) {
      PageRef iref;
      s = db_->Fetch(pid, kInternal, &iref);
      if (!s.ok()) return s;
      InternalView iview(iref.raw(), db_->page_bytes());
      if (iview.count() == 0) return Status::Corruption("empty internal page");
      Level lv;
      lv.pid = pid;
      lv.height = h;
      lv.child = 0;
      lv.lo = lo;
      lv.hi = (iview.count() > 1) ? std::string(iview.key(1)) : hi;
      np.push_back(lv);
      hi = lv.hi;
      pid = iview.child(0);
      h--;
    }
    Level lleaf;
    lleaf.pid = pid;
    lleaf.height = 1;
    lleaf.lo = lo;
    lleaf.hi = hi;
    np.push_back(lleaf);
    PageRef lref;
    s = db_->Fetch(pid, kLeaf, &lref);
    if (!s.ok()) return s;
    LeafView lv(lref.raw(), db_->page_bytes());
    if (lv.count() == 0) { path_ = np; return Status::Corruption("empty leaf page"); }
    path_ = np;
    path_.back().child = 0;
    leaf_pid_ = pid;
    if (InRange(lv.key(0))) return EmitAt(path_, &lref, 0);
    if (has_hi_ && KeyCompare(lv.key(0), hi_) >= 0) { valid_ = false; return Status::OK(); }
    // Too low: continue from this position.
    valid_ = true;
    key_.assign(lv.key(0));
    (void)cur_pid;
    continue;
  }
}

Status SnapshotCursor::StepBackward() {
  for (;;) {
    if (!valid_) return Status::OK();
    PageRef leaf;
    Status s = db_->Fetch(leaf_pid_, kLeaf, &leaf);
    if (!s.ok()) return s;
    LeafView view(leaf.raw(), db_->page_bytes());
    int idx = path_.back().child;
    if (idx > 0) {
      int prev = idx - 1;
      if (InRange(view.key(prev))) return EmitAt(path_, &leaf, prev);
      if (has_lo_ && KeyCompare(view.key(prev), lo_) < 0) { valid_ = false; return Status::OK(); }
      path_.back().child = prev;
      key_.assign(view.key(prev));
      continue;
    }
    // Exhausted at the start: pop to ancestor with a previous sibling.
    std::vector<Level> path = path_;
    int level = static_cast<int>(path.size()) - 2;
    uint64_t prev_pid = kInvalidPage;
    std::string child_lo, child_hi;
    while (level >= 0) {
      PageRef iref;
      s = db_->Fetch(path[level].pid, kInternal, &iref);
      if (!s.ok()) return s;
      InternalView iview(iref.raw(), db_->page_bytes());
      int ci = path[level].child;
      if (ci > 0) {
        prev_pid = iview.child(ci - 1);
        path[level].child = ci - 1;
        child_lo = (ci - 1 > 0) ? std::string(iview.key(ci - 1)) : path[level].lo;
        child_hi = std::string(iview.key(ci));
        path.resize(level + 1);
        break;
      }
      level--;
    }
    if (prev_pid == kInvalidPage) { valid_ = false; return Status::OK(); }
    // Rightmost descent: child last covers [key(last), hi).
    std::vector<Level> np = path;
    uint64_t pid = prev_pid;
    uint32_t h = path.back().height - 1;
    std::string lo = child_lo, hi = child_hi;
    while (h >= 2) {
      PageRef iref;
      s = db_->Fetch(pid, kInternal, &iref);
      if (!s.ok()) return s;
      InternalView iview(iref.raw(), db_->page_bytes());
      if (iview.count() == 0) return Status::Corruption("empty internal page");
      int last = iview.count() - 1;
      Level lv;
      lv.pid = pid;
      lv.height = h;
      lv.child = last;
      lv.lo = (last > 0) ? std::string(iview.key(last)) : lo;
      lv.hi = hi;
      np.push_back(lv);
      lo = lv.lo;
      pid = iview.child(last);
      h--;
    }
    Level lleaf;
    lleaf.pid = pid;
    lleaf.height = 1;
    lleaf.lo = lo;
    lleaf.hi = hi;
    np.push_back(lleaf);
    PageRef lref;
    s = db_->Fetch(pid, kLeaf, &lref);
    if (!s.ok()) return s;
    LeafView lv(lref.raw(), db_->page_bytes());
    if (lv.count() == 0) { path_ = np; return Status::Corruption("empty leaf page"); }
    int last = lv.count() - 1;
    path_ = np;
    path_.back().child = last;
    leaf_pid_ = pid;
    if (InRange(lv.key(last))) return EmitAt(path_, &lref, last);
    if (has_lo_ && KeyCompare(lv.key(last), lo_) < 0) { valid_ = false; return Status::OK(); }
    valid_ = true;
    key_.assign(lv.key(last));
    continue;
  }
}

void SnapshotCursor::Next() {
  if (!valid_) return;
  status_ = Status::OK();
  if (!opts_.reverse) {
    Status s = StepForward();
    if (!s.ok()) Fail(s);
  } else {
    Status s = StepBackward();
    if (!s.ok()) Fail(s);
  }
}

void SnapshotCursor::Prev() {
  if (!valid_) return;
  status_ = Status::OK();
  if (!opts_.reverse) {
    Status s = StepBackward();
    if (!s.ok()) Fail(s);
  } else {
    Status s = StepForward();
    if (!s.ok()) Fail(s);
  }
}

}  // namespace internal
}  // namespace kv
