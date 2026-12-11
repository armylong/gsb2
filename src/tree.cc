#include <algorithm>
#include <set>

#include "engine.h"

namespace kv {
namespace internal {

static uint64_t PlainEntryBytes(const DecodedEntry& e) {
  uint64_t stored = e.overflow == kInvalidPage ? e.value.size() : 0;
  return kLeafEntryHdr + e.key.size() + stored;
}

// First index in [b,e) whose op key is >= `key`.
static size_t FirstOpAtOrAbove(const WriteBatch::Op* ops, size_t b, size_t e,
                               std::string_view key) {
  size_t lo = b, hi = e;
  while (lo < hi) {
    size_t mid = lo + (hi - lo) / 2;
    if (KeyCompare(ops[mid].key, key) < 0) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

Status DBImpl::DecodeLeaf(const PageRef& leaf, std::vector<DecodedEntry>* out) {
  LeafView view(leaf.raw(), opts_.page_bytes);
  out->clear();
  out->reserve(view.count());
  for (int i = 0; i < view.count(); i++) {
    const char* e = view.entry(i);
    DecodedEntry d;
    d.key = std::string(LeafView::KeyOf(e));
    d.value_len = LeafView::ValueLenOf(e);
    d.overflow = LeafView::OverflowOf(e);
    if (d.overflow == kInvalidPage) {
      d.value.assign(LeafView::InlineValueOf(e), d.value_len);
    }
    out->push_back(std::move(d));
  }
  return Status::OK();
}

Status DBImpl::WriteOverflowChain(Tx* tx, std::string_view value, uint64_t* head,
                                  uint32_t* value_len) {
  uint32_t cap = OverflowCapacity(opts_.page_bytes);
  size_t n = (value.size() + cap - 1) / cap;
  std::vector<uint64_t> pids(n);
  for (size_t i = 0; i < n; i++) {
    Status s = AllocPageId(&pids[i]);
    if (!s.ok()) return s;
    tx->allocated_.push_back(pids[i]);
    tx->pages_[pids[i]] = std::vector<char>(opts_.page_bytes);
  }
  for (size_t i = 0; i < n; i++) {
    size_t off = i * cap;
    uint32_t len = static_cast<uint32_t>(
        std::min<size_t>(cap, value.size() - off));
    uint64_t next = i + 1 < n ? pids[i + 1] : kInvalidPage;
    SerializeOverflow(value.data() + off, len, next, tx->pages_[pids[i]].data(),
                      pids[i], opts_.page_bytes);
  }
  *head = pids[0];
  *value_len = static_cast<uint32_t>(value.size());
  return Status::OK();
}

Status DBImpl::DeferOverflowChain(Tx* tx, uint64_t head) {
  uint64_t pid = head;
  std::set<uint64_t> seen;
  while (pid != kInvalidPage) {
    if (!seen.insert(pid).second) {
      return Status::Corruption("overflow cycle while freeing");
    }
    tx->Defer(pid);
    char* pending = nullptr;
    uint64_t next;
    if (tx->PendingPage(pid, &pending)) {
      next = Decode64(pending + kHdrNext);
    } else {
      PageRef ref;
      Status s = Fetch(pid, kOverflow, &ref);
      if (!s.ok()) return s;
      next = Decode64(ref.raw() + kHdrNext);
    }
    pid = next;
  }
  return Status::OK();
}

Status DBImpl::EmitLeaves(Tx* tx, const std::vector<DecodedEntry>& entries,
                          std::vector<ChildRef>* out, uint32_t* level) {
  out->clear();
  *level = 1;
  uint32_t cap = LeafCapacity(opts_.page_bytes);
  size_t i = 0;
  while (i < entries.size()) {
    uint32_t used = 0;
    size_t j = i;
    while (j < entries.size()) {
      uint32_t need = static_cast<uint32_t>(PlainEntryBytes(entries[j]));
      if (j > i && used + need > cap - 8) break;
      used += need;
      j++;
    }
    if (j == i) {
      return Status::InvalidArgument("entry too large for a leaf page");
    }
    std::vector<LeafEntry> le;
    le.reserve(j - i);
    for (size_t k = i; k < j; k++) {
      LeafEntry e;
      e.key = entries[k].key;
      e.value = entries[k].value;
      e.value_len = entries[k].value_len;
      e.overflow = entries[k].overflow;
      le.push_back(std::move(e));
    }
    uint64_t pid;
    Status s = AllocPageId(&pid);
    if (!s.ok()) return s;
    tx->allocated_.push_back(pid);
    tx->pages_[pid] = std::vector<char>(opts_.page_bytes);
    SerializeLeaf(le, 0, le.size(), tx->pages_[pid].data(), pid, opts_.page_bytes);
    ChildRef c;
    c.pid = pid;
    c.first_key = entries[i].key;
    out->push_back(std::move(c));
    i = j;
  }
  return Status::OK();
}

Status DBImpl::EmitInternal(Tx* tx, const std::vector<ChildRef>& children,
                            std::vector<ChildRef>* out, uint32_t child_level,
                            uint32_t* level) {
  out->clear();
  if (children.empty()) {
    *level = child_level;
    return Status::OK();
  }
  if (children.size() == 1) {
    // Exactly one child: wrap it in a fresh internal page *unless the caller
    // explicitly asks not to (level 0)*.  Wrapping keeps the root height stable
    // and avoids the trap where a collapsed root silently loses a level.
    // A single-child root is legal and keeps descent simple.
    uint64_t pid;
    Status s = AllocPageId(&pid);
    if (!s.ok()) return s;
    tx->allocated_.push_back(pid);
    tx->pages_[pid] = std::vector<char>(opts_.page_bytes);
    std::vector<InternalEntry> ie;
    InternalEntry e;
    e.child = children[0].pid;
    e.key.clear();
    ie.push_back(std::move(e));
    SerializeInternal(ie, 0, ie.size(), tx->pages_[pid].data(), pid, opts_.page_bytes);
    ChildRef c;
    c.pid = pid;
    c.first_key = children[0].first_key;
    out->push_back(std::move(c));
    *level = child_level + 1;
    return Status::OK();
  }
  *level = child_level + 1;
  uint32_t cap = LeafCapacity(opts_.page_bytes);
  size_t i = 0;
  while (i < children.size()) {
    uint32_t used = 0;
    size_t j = i;
    while (j < children.size()) {
      // Entry i of a page stores an empty key (sentinel), later entries store
      // the child's true first key.
      uint32_t need = static_cast<uint32_t>(
          kInternalEntryHdr + (j == i ? 0 : children[j].first_key.size()));
      if (j > i && used + need > cap - 8) break;
      used += need;
      j++;
    }
    if (j == i) return Status::InvalidArgument("key too large for internal page");
    std::vector<InternalEntry> ie;
    ie.reserve(j - i);
    for (size_t k = i; k < j; k++) {
      InternalEntry e;
      e.child = children[k].pid;
      e.key = (k == i) ? std::string() : children[k].first_key;
      ie.push_back(std::move(e));
    }
    uint64_t pid;
    Status s = AllocPageId(&pid);
    if (!s.ok()) return s;
    tx->allocated_.push_back(pid);
    tx->pages_[pid] = std::vector<char>(opts_.page_bytes);
    SerializeInternal(ie, 0, ie.size(), tx->pages_[pid].data(), pid, opts_.page_bytes);
    ChildRef c;
    c.pid = pid;
    c.first_key = children[i].first_key;
    out->push_back(std::move(c));
    i = j;
  }
  return Status::OK();
}

Status DBImpl::ApplyLeaf(Tx* tx, const PageRef& leaf, const WriteBatch::Op* ops,
                         size_t begin, size_t end, ModResult* out) {
  std::vector<DecodedEntry> existing;
  Status s = DecodeLeaf(leaf, &existing);
  if (!s.ok()) return s;

  bool changed = false;
  int64_t key_delta = 0;
  int64_t byte_delta = 0;
  std::vector<DecodedEntry> merged;
  merged.reserve(existing.size() + (end - begin));
  size_t oi = begin;

  auto make_new = [&](const WriteBatch::Op& op, DecodedEntry* d) -> Status {
    d->key = op.key;
    if (op.value.size() > MaxInlineValue(opts_.page_bytes)) {
      Status st = WriteOverflowChain(tx, op.value, &d->overflow, &d->value_len);
      if (!st.ok()) return st;
    } else {
      d->value = op.value;
      d->value_len = static_cast<uint32_t>(op.value.size());
    }
    return Status::OK();
  };

  for (size_t i = 0; i < existing.size(); i++) {
    DecodedEntry& ex = existing[i];
    while (oi < end && KeyCompare(ops[oi].key, ex.key) < 0) {
      if (!ops[oi].is_delete) {
        DecodedEntry d;
        s = make_new(ops[oi], &d);
        if (!s.ok()) return s;
        key_delta++;
        byte_delta += static_cast<int64_t>(d.key.size()) + d.value_len;
        merged.push_back(std::move(d));
        changed = true;
      }
      oi++;
    }
    if (oi < end && KeyCompare(ops[oi].key, ex.key) == 0) {
      changed = true;
      if (ops[oi].is_delete) {
        key_delta--;
        byte_delta -= static_cast<int64_t>(ex.key.size()) + ex.value_len;
        if (ex.overflow != kInvalidPage) {
          s = DeferOverflowChain(tx, ex.overflow);
          if (!s.ok()) return s;
        }
      } else {
        if (ex.overflow != kInvalidPage) {
          s = DeferOverflowChain(tx, ex.overflow);
          if (!s.ok()) return s;
        }
        DecodedEntry d;
        s = make_new(ops[oi], &d);
        if (!s.ok()) return s;
        byte_delta += static_cast<int64_t>(d.value_len) -
                      static_cast<int64_t>(ex.value_len);
        merged.push_back(std::move(d));
      }
      oi++;
    } else {
      merged.push_back(std::move(ex));
    }
  }
  while (oi < end) {
    if (!ops[oi].is_delete) {
      DecodedEntry d;
      s = make_new(ops[oi], &d);
      if (!s.ok()) return s;
      key_delta++;
      byte_delta += static_cast<int64_t>(d.key.size()) + d.value_len;
      merged.push_back(std::move(d));
      changed = true;
    }
    oi++;
  }

  if (!changed) {
    out->changed = false;
    return Status::OK();
  }
  tx->Defer(leaf.pid);
  tx->AddStats(key_delta, byte_delta);
  out->changed = true;
  if (merged.empty()) {
    out->children.clear();
    out->level = 1;
    return Status::OK();
  }
  return EmitLeaves(tx, merged, &out->children, &out->level);
}

Status DBImpl::ModifySubtree(Tx* tx, uint64_t pid, uint32_t height,
                             std::string_view subtree_first,
                             const WriteBatch::Op* ops, size_t begin, size_t end,
                             ModResult* out) {
  if (height <= 1) {
    PageRef leaf;
    Status s = Fetch(pid, kLeaf, &leaf);
    if (!s.ok()) return s;
    return ApplyLeaf(tx, leaf, ops, begin, end, out);
  }
  PageRef page;
  Status s = Fetch(pid, kInternal, &page);
  if (!s.ok()) return s;
  InternalView view(page.raw(), opts_.page_bytes);
  int count = view.count();
  if (count == 0) return Status::Corruption("empty internal page");

  std::vector<ChildRef> children;
  children.reserve(count);
  bool changed = false;
  uint32_t child_level = height - 1;
  // Each child covers the key interval [lo_i, lo_{i+1}).  Only descend where at
  // least one operation falls; everything else is carried over untouched.  This
  // is what keeps a point write O(height) rather than O(nodes).
  for (int i = 0; i < count; i++) {
    size_t b = (i == 0) ? begin : FirstOpAtOrAbove(ops, begin, end, view.key(i));
    size_t e = (i + 1 < count) ? FirstOpAtOrAbove(ops, begin, end, view.key(i + 1))
                               : end;
    if (e < b) e = b;
    std::string first = (i == 0) ? std::string(subtree_first) : std::string(view.key(i));
    if (b == e) {
      // No operation touches this subtree.
      ChildRef c;
      c.pid = view.child(i);
      c.first_key = std::move(first);
      children.push_back(std::move(c));
      continue;
    }
    ModResult child;
    s = ModifySubtree(tx, view.child(i), height - 1, first, ops, b, e, &child);
    if (!s.ok()) return s;
    if (child.changed) {
      changed = true;
      for (auto& c : child.children) children.push_back(std::move(c));
      child_level = child.level;
    } else {
      ChildRef c;
      c.pid = view.child(i);
      c.first_key = std::move(first);
      children.push_back(std::move(c));
      if (i == 0) child_level = height - 1;
    }
  }
  if (!changed) {
    out->changed = false;
    out->level = height;
    return Status::OK();
  }
  tx->Defer(pid);
  out->changed = true;
  if (children.empty()) {
    out->children.clear();
    out->level = height;
    return Status::OK();
  }
  return EmitInternal(tx, children, &out->children, child_level, &out->level);
}

}  // namespace internal
}  // namespace kv
