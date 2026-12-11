#include "engine.h"

#include <algorithm>
#include <cerrno>
#include <cstdio>
#include <cstring>

namespace kv {
namespace internal {

void PageRef::release() {
  guard.reset();
  data = nullptr;
  buf.clear();
}

SnapshotGuard& SnapshotGuard::operator=(SnapshotGuard&& o) noexcept {
  if (this != &o) {
    reset();
    db_ = o.db_;
    seq_ = o.seq_;
    o.db_ = nullptr;
  }
  return *this;
}

void SnapshotGuard::reset() {
  if (db_) db_->Unregister(seq_);
  db_ = nullptr;
}

DBImpl::DBImpl() = default;
DBImpl::~DBImpl() = default;

static size_t MaxCachePages(const Options& opts) {
  size_t n = opts.cache_bytes / opts.page_bytes;
  return n < 24 ? 24 : n;
}

// ---- page access -------------------------------------------------------------

Status DBImpl::Fetch(uint64_t pid, uint8_t expected_type, PageRef* out) {
  out->release();
  PageGuard guard;
  bool served = false;
  Status s = cache_->TryGet(
      pid, [this](uint64_t p, char* dst) { return LoadPageBytes(p, dst); },
      &guard, &served);
  if (!s.ok()) return s;
  const char* data = nullptr;
  if (served) {
    data = guard.data();
  } else {
    out->buf.resize(opts_.page_bytes);
    Status rs = LoadPageBytes(pid, out->buf.data());
    if (!rs.ok()) return rs;
    data = out->buf.data();
  }
  uint8_t type = 0;
  uint16_t count = 0;
  s = ValidatePage(data, opts_.page_bytes, pid, &type, &count);
  if (!s.ok()) {
    guard.reset();
    out->buf.clear();
    return s;
  }
  if (expected_type != 0 && type != expected_type) {
    guard.reset();
    out->buf.clear();
    return Status::Corruption("page " + std::to_string(pid) + " type " +
                              std::to_string(type) + ", expected " +
                              std::to_string(expected_type));
  }
  out->data = data;
  out->type = type;
  out->count = count;
  out->pid = pid;
  out->guard = std::move(guard);
  return Status::OK();
}

Status DBImpl::ReadOverflowValue(uint64_t head, uint32_t len, std::string* out) {
  out->clear();
  out->reserve(len);
  uint64_t pid = head;
  std::set<uint64_t> seen;
  while (pid != kInvalidPage) {
    if (!seen.insert(pid).second) {
      return Status::Corruption("overflow chain cycle at " + std::to_string(pid));
    }
    PageRef ref;
    Status s = Fetch(pid, kOverflow, &ref);
    if (!s.ok()) return s;
    uint32_t chunk = Decode32(ref.raw() + kHdrAux);
    if (chunk > OverflowCapacity(opts_.page_bytes)) {
      return Status::Corruption("overflow chunk length invalid");
    }
    out->append(ref.raw() + kPageHeader, chunk);
    pid = Decode64(ref.raw() + kHdrNext);
  }
  if (out->size() != len) {
    return Status::Corruption("overflow chain length " + std::to_string(out->size()) +
                              " != " + std::to_string(len));
  }
  return Status::OK();
}

// ---- meta --------------------------------------------------------------------

Status DBImpl::ReadMeta(MetaRecord* out) {
  bool have = false;
  MetaRecord best;
  for (uint32_t slot = 0; slot < 2; slot++) {
    std::vector<char> buf(kMetaSlotBytes);
    Status s = file_.Read(static_cast<uint64_t>(slot) * kMetaSlotBytes,
                          kMetaSlotBytes, buf.data());
    if (!s.ok()) continue;
    MetaRecord r;
    if (!ParseMeta(buf.data(), &r).ok()) continue;
    if (!have || r.seq > best.seq) {
      best = r;
      have = true;
    }
  }
  if (!have) return Status::Corruption("no valid meta slot");
  *out = best;
  return Status::OK();
}

Status DBImpl::WriteMeta(const MetaRecord& rec) {
  char buf[kMetaSlotBytes];
  SerializeMeta(rec, buf);
  uint64_t slot = rec.seq % 2;
  Status s = file_.Write(slot * kMetaSlotBytes, kMetaSlotBytes, buf);
  if (!s.ok()) return s;
  if (opts_.sync_on_commit) return file_.Sync(opts_.full_fsync);
  return Status::OK();
}

// ---- open / recovery ---------------------------------------------------------

Status DBImpl::CreateFresh() {
  std::string tmp = path_ + ".tmp";
  ::remove(tmp.c_str());
  File tf;
  Status s = tf.Open(tmp, true);
  if (!s.ok()) return s;
  std::vector<char> zeros(kDataStart, 0);
  s = tf.Write(0, zeros.size(), zeros.data());
  if (!s.ok()) { tf.Close(); return s; }
  MetaRecord r;
  r.seq = 1;
  r.page_bytes = opts_.page_bytes;
  r.root = kInvalidPage;
  r.tree_height = 0;
  r.next_page_id = 0;
  char buf[kMetaSlotBytes];
  SerializeMeta(r, buf);
  s = tf.Write(kMetaSlotBytes, kMetaSlotBytes, buf);
  if (!s.ok()) { tf.Close(); return s; }
  s = tf.Sync(opts_.full_fsync);
  if (!s.ok()) { tf.Close(); return s; }
  tf.Close();
  if (::rename(tmp.c_str(), path_.c_str()) != 0) {
    ::remove(tmp.c_str());
    return Status::IOError("rename: " + std::string(std::strerror(errno)));
  }
  Status ds = FsyncDir(path_);
  if (!ds.ok()) return ds;
  s = file_.Open(path_, false);
  if (!s.ok()) return s;
  meta_ = r;
  current_.root = kInvalidPage;
  current_.height = 0;
  current_.seq = 1;
  next_pid_ = 0;
  live_pages_ = 0;
  cache_ = std::unique_ptr<PageCache>(new PageCache(opts_.page_bytes, MaxCachePages(opts_)));
  return Status::OK();
}

Status DBImpl::Open(const std::string& path, const Options& opts) {
  opts_ = opts;
  path_ = path;
  if (!IsPowerOfTwo(opts_.page_bytes) || opts_.page_bytes < 1024 ||
      opts_.page_bytes > 65536) {
    return Status::InvalidArgument(
        "page_bytes must be a power of two in [1024, 65536]");
  }
  Status s = file_.Open(path, opts_.create_if_missing);
  if (!s.ok()) return s;
  if (file_.Size() <= 0) {
    file_.Close();
    return CreateFresh();
  }
  return Recover();
}

Status DBImpl::Recover() {
  MetaRecord rec;
  Status s = ReadMeta(&rec);
  if (!s.ok()) return s;
  if (rec.page_bytes != opts_.page_bytes) {
    return Status::InvalidArgument(
        "on-disk page size " + std::to_string(rec.page_bytes) +
        " differs from requested " + std::to_string(opts_.page_bytes));
  }
  meta_ = rec;
  current_.root = rec.root;
  current_.height = rec.tree_height;
  current_.seq = rec.seq;
  next_pid_ = rec.next_page_id;

  // Walk the committed tree.  Every page below next_page_id that is not reached
  // is garbage from an interrupted commit and is reclaimed.  Torn pages fail
  // their checksum here rather than being served later.
  std::set<uint64_t> used;
  uint64_t keys = 0, bytes = 0;
  s = MarkReachable(rec.root, rec.tree_height, &used, &keys, &bytes);
  if (!s.ok()) return s;
  live_pages_ = used.size();

  {
    std::lock_guard<std::mutex> lk(state_mu_);
    ready_pages_.clear();
    quarantine_.clear();
    for (uint64_t pid = 0; pid < rec.next_page_id; pid++) {
      if (used.find(pid) == used.end()) ready_pages_.insert(pid);
    }
    next_pid_ = rec.next_page_id;
    TrimFreeTailLocked();
  }

  MetaRecord cleaned = rec;
  cleaned.seq = rec.seq + 1;
  cleaned.live_keys = keys;
  cleaned.live_bytes = bytes;
  cleaned.next_page_id = next_pid_;
  s = WriteMeta(cleaned);
  if (!s.ok()) return s;
  meta_ = cleaned;
  current_.seq = cleaned.seq;
  cache_ = std::unique_ptr<PageCache>(new PageCache(opts_.page_bytes, MaxCachePages(opts_)));
  return Status::OK();
}

Status DBImpl::MarkReachable(uint64_t root, uint32_t height,
                             std::set<uint64_t>* used, uint64_t* keys,
                             uint64_t* bytes) {
  if (root == kInvalidPage) return Status::OK();
  if (height == 0) return Status::Corruption("root at height 0");
  std::vector<std::pair<uint64_t, uint32_t>> stack;
  stack.push_back({root, height});
  std::vector<char> buf(opts_.page_bytes);
  while (!stack.empty()) {
    auto top = stack.back();
    stack.pop_back();
    uint64_t pid = top.first;
    uint32_t level = top.second;
    if (pid >= next_pid_) {
      return Status::Corruption("reachable page " + std::to_string(pid) +
                                " >= next_page_id " + std::to_string(next_pid_));
    }
    if (!used->insert(pid).second) {
      return Status::Corruption("page " + std::to_string(pid) + " referenced twice");
    }
    Status s = file_.Read(kDataStart + pid * static_cast<uint64_t>(opts_.page_bytes),
                          opts_.page_bytes, buf.data());
    if (!s.ok()) return s;
    uint8_t type = 0;
    uint16_t count = 0;
    s = ValidatePage(buf.data(), opts_.page_bytes, pid, &type, &count);
    if (!s.ok()) return s;
    if (level == 1) {
      if (type != kLeaf) return Status::Corruption("expected leaf at level 1");
      LeafView view(buf.data(), opts_.page_bytes);
      for (int i = 0; i < view.count(); i++) {
        const char* e = view.entry(i);
        uint64_t ov = LeafView::OverflowOf(e);
        if (ov != kInvalidPage) {
          s = MarkOverflowChain(ov, used);
          if (!s.ok()) return s;
        }
        if (keys) *keys += 1;
        if (bytes) *bytes += LeafView::KeyOf(e).size() + LeafView::ValueLenOf(e);
      }
    } else {
      if (type != kInternal) return Status::Corruption("expected internal page");
      InternalView view(buf.data(), opts_.page_bytes);
      if (view.count() == 0) return Status::Corruption("empty internal page");
      for (int i = 0; i < view.count(); i++) {
        stack.push_back({view.child(i), level - 1});
      }
    }
  }
  return Status::OK();
}

Status DBImpl::MarkOverflowChain(uint64_t head, std::set<uint64_t>* used) {
  uint64_t pid = head;
  std::vector<char> buf(opts_.page_bytes);
  while (pid != kInvalidPage) {
    if (!used->insert(pid).second) {
      return Status::Corruption("overflow page " + std::to_string(pid) +
                                " referenced twice");
    }
    if (pid >= next_pid_) {
      return Status::Corruption("overflow page beyond next_page_id");
    }
    Status s = file_.Read(kDataStart + pid * static_cast<uint64_t>(opts_.page_bytes),
                          opts_.page_bytes, buf.data());
    if (!s.ok()) return s;
    uint8_t type = 0;
    uint16_t count = 0;
    s = ValidatePage(buf.data(), opts_.page_bytes, pid, &type, &count);
    if (!s.ok()) return s;
    if (type != kOverflow) {
      return Status::Corruption("overflow chain hits non-overflow page " +
                                std::to_string(pid));
    }
    pid = Decode64(buf.data() + kHdrNext);
  }
  return Status::OK();
}

// ---- snapshots ---------------------------------------------------------------

Snapshot DBImpl::current() const {
  std::shared_lock<std::shared_mutex> lk(root_mu_);
  return current_;
}

Snapshot DBImpl::CaptureAndRegister() {
  std::shared_lock<std::shared_mutex> lk(root_mu_);
  Snapshot snap = current_;
  std::lock_guard<std::mutex> sl(state_mu_);
  active_snaps_.insert(snap.seq);
  return snap;
}

void DBImpl::Unregister(uint64_t seq) {
  std::lock_guard<std::mutex> lk(state_mu_);
  auto it = active_snaps_.find(seq);
  if (it != active_snaps_.end()) active_snaps_.erase(it);
  ReleaseQuarantineLocked();
}

void DBImpl::ReleaseQuarantineLocked() {
  bool has_active = !active_snaps_.empty();
  uint64_t min_active = has_active ? *active_snaps_.begin() : 0;
  while (!quarantine_.empty()) {
    auto it = quarantine_.begin();
    // Pages dropped by commit S were reachable from snapshots with seq <= S-1.
    // They are reusable once no active snapshot has seq <= S-1, i.e.
    // min_active >= S.  With no active snapshots everything is reusable.
    if (has_active && it->first <= min_active) break;
    for (uint64_t pid : it->second) {
      ready_pages_.insert(pid);
      cache_->EraseIfUnpinned(pid);
    }
    quarantine_.erase(it);
  }
}

void DBImpl::TrimFreeTailLocked() {
  while (next_pid_ > 0 && ready_pages_.count(next_pid_ - 1)) {
    ready_pages_.erase(next_pid_ - 1);
    next_pid_--;
  }
  uint64_t want_size = kDataStart + next_pid_ * static_cast<uint64_t>(opts_.page_bytes);
  if (static_cast<uint64_t>(file_.Size()) > want_size) {
    if (!file_.Truncate(want_size).ok()) {
      // Non-fatal: the space is still accounted as free and will be reused.
    }
  }
}

// ---- allocator ---------------------------------------------------------------

Status DBImpl::AllocPageId(uint64_t* pid) {
  std::lock_guard<std::mutex> lk(state_mu_);
  while (!ready_pages_.empty()) {
    uint64_t id = *ready_pages_.begin();
    if (!cache_->EraseIfUnpinned(id)) {
      // Defensive: a free id must never be pinned.  Skip it rather than corrupt
      // an in-flight reader.
      ready_pages_.erase(ready_pages_.begin());
      ready_pages_.insert(id);  // give back after dropping the pin? Unreachable.
      break;
    }
    ready_pages_.erase(ready_pages_.begin());
    *pid = id;
    return Status::OK();
  }
  *pid = next_pid_++;
  return Status::OK();
}

// ---- commit ------------------------------------------------------------------

Status DBImpl::WriteTxPages(Tx* tx) {
  for (const auto& kv : tx->pages_) {
    Status s = file_.Write(kDataStart + kv.first * static_cast<uint64_t>(opts_.page_bytes),
                           opts_.page_bytes, kv.second.data());
    if (!s.ok()) return s;
  }
  return Status::OK();
}

Status DBImpl::CommitTx(Tx* tx, uint64_t read_seq, uint64_t new_root,
                        uint32_t new_height, bool compaction) {
  Status s = WriteTxPages(tx);
  if (!s.ok()) { AbortTx(tx); return s; }
  if (opts_.sync_on_commit) {
    s = file_.Sync(opts_.full_fsync);
    if (!s.ok()) { AbortTx(tx); return s; }
  }
  MetaRecord rec = meta_;
  rec.seq = read_seq + 1;
  rec.root = new_root;
  rec.tree_height = new_height;
  {
    std::lock_guard<std::mutex> lk(state_mu_);
    rec.next_page_id = next_pid_;
  }
  rec.commits = meta_.commits + 1;
  if (compaction) rec.compactions = meta_.compactions + 1;
  rec.live_keys = static_cast<uint64_t>(
      std::max<int64_t>(0, static_cast<int64_t>(meta_.live_keys) + tx->key_delta_));
  rec.live_bytes = static_cast<uint64_t>(
      std::max<int64_t>(0, static_cast<int64_t>(meta_.live_bytes) + tx->byte_delta_));
  s = WriteMeta(rec);
  if (!s.ok()) { AbortTx(tx); return s; }

  std::unique_lock<std::shared_mutex> wl(root_mu_);
  current_.root = new_root;
  current_.height = new_height;
  current_.seq = rec.seq;
  meta_ = rec;
  {
    std::lock_guard<std::mutex> lk(state_mu_);
    if (!tx->deferred_.empty()) quarantine_[rec.seq] = tx->deferred_;
    live_pages_ = live_pages_ + tx->allocated_.size();
    if (live_pages_ >= tx->deferred_.size()) live_pages_ -= tx->deferred_.size();
    else live_pages_ = 0;
    ReleaseQuarantineLocked();
    TrimFreeTailLocked();
    meta_.next_page_id = next_pid_;
  }
  return Status::OK();
}

void DBImpl::AbortTx(Tx* tx) {
  // The meta was never published, so every allocated page is garbage.  Pages
  // below the committed next_page_id were recycled ids and go back to the pool;
  // fresh ids need no bookkeeping (the next commit publishes next_page_id and
  // recovery reclaims anything unlinked).
  std::lock_guard<std::mutex> lk(state_mu_);
  for (uint64_t pid : tx->allocated_) {
    if (pid < next_pid_) {
      ready_pages_.insert(pid);
      cache_->EraseIfUnpinned(pid);
    }
  }
  tx->allocated_.clear();
  tx->pages_.clear();
}

// ---- reads -------------------------------------------------------------------

Status DBImpl::Get(std::string_view key, std::string* value) {
  Snapshot snap = CaptureAndRegister();
  SnapshotGuard guard(this, snap.seq);
  if (snap.root == kInvalidPage) return Status::NotFound();
  uint64_t pid = snap.root;
  uint32_t height = snap.height;
  while (height >= 2) {
    PageRef ref;
    Status s = Fetch(pid, kInternal, &ref);
    if (!s.ok()) return s;
    InternalView view(ref.raw(), opts_.page_bytes);
    if (view.count() == 0) return Status::Corruption("empty internal page");
    pid = view.child(view.ChildIndex(key));
    height--;
  }
  PageRef ref;
  Status s = Fetch(pid, kLeaf, &ref);
  if (!s.ok()) return s;
  LeafView view(ref.raw(), opts_.page_bytes);
  int idx = view.Find(key);
  if (idx < 0) return Status::NotFound();
  const char* e = view.entry(idx);
  uint64_t ov = LeafView::OverflowOf(e);
  uint32_t len = LeafView::ValueLenOf(e);
  if (ov == kInvalidPage) {
    value->assign(LeafView::InlineValueOf(e), len);
    return Status::OK();
  }
  return ReadOverflowValue(ov, len, value);
}

Status DBImpl::LoadPageBytes(uint64_t pid, char* out) {
  if (pid >= next_pid_) {
    return Status::Corruption("page id " + std::to_string(pid) +
                              " >= next_page_id " + std::to_string(next_pid_));
  }
  return file_.Read(kDataStart + pid * static_cast<uint64_t>(opts_.page_bytes),
                    opts_.page_bytes, out);
}

// ---- write entry points ------------------------------------------------------

Status DBImpl::Put(std::string_view key, std::string_view value) {
  WriteBatch b;
  b.Put(key, value);
  return Write(b);
}

Status DBImpl::Delete(std::string_view key) {
  WriteBatch b;
  b.Delete(key);
  return Write(b);
}

Status DBImpl::Write(const WriteBatch& batch) {
  if (batch.ops().empty()) return Status::OK();
  std::vector<WriteBatch::Op> ops = batch.ops();
  for (const auto& op : ops) {
    if (op.key.size() > MaxKeyBytes(opts_.page_bytes)) {
      return Status::InvalidArgument("key too large: " + std::to_string(op.key.size()));
    }
  }
  std::stable_sort(ops.begin(), ops.end(),
                   [](const WriteBatch::Op& a, const WriteBatch::Op& b) {
                     return KeyCompare(a.key, b.key) < 0;
                   });
  std::vector<WriteBatch::Op> norm;
  for (auto& op : ops) {
    if (!norm.empty() && KeyCompare(norm.back().key, op.key) == 0) {
      norm.back() = std::move(op);
    } else {
      norm.push_back(std::move(op));
    }
  }
  return RunBatch(norm);
}

Status DBImpl::RunBatch(const std::vector<WriteBatch::Op>& ops) {
  std::lock_guard<std::mutex> wl(write_mu_);
  Snapshot snap = current();
  Tx tx(this, snap.seq + 1);
  std::vector<ChildRef> level;
  uint32_t height;
  if (snap.root == kInvalidPage) {
    std::vector<DecodedEntry> entries;
    for (const auto& op : ops) {
      if (op.is_delete) continue;
      DecodedEntry d;
      d.key = op.key;
      if (op.value.size() > MaxInlineValue(opts_.page_bytes)) {
        Status s = WriteOverflowChain(&tx, op.value, &d.overflow, &d.value_len);
        if (!s.ok()) { AbortTx(&tx); return s; }
      } else {
        d.value = op.value;
        d.value_len = static_cast<uint32_t>(op.value.size());
      }
      tx.AddStats(1, static_cast<int64_t>(d.key.size()) + d.value_len);
      entries.push_back(std::move(d));
    }
    if (entries.empty()) return Status::OK();
    uint32_t lv = 1;
    Status s = EmitLeaves(&tx, entries, &level, &lv);
    if (!s.ok()) { AbortTx(&tx); return s; }
    height = lv;
  } else {
    ModResult res;
    Status s = ModifySubtree(&tx, snap.root, snap.height, std::string(), ops.data(),
                             0, ops.size(), &res);
    if (!s.ok()) { AbortTx(&tx); return s; }
    if (!res.changed) { AbortTx(&tx); return Status::OK(); }
    level = std::move(res.children);
    height = res.level;
  }
  // Wrap until exactly one page remains at the root level.  EmitInternal
  // always allocates a new level (even for a single child), so this loop
  // terminates after at most one wrap once level.size() == 1.
  std::vector<ChildRef> next;
  uint32_t target_height = level.empty() ? 0 : height;
  while (level.size() > 1) {
    uint32_t lv = 0;
    Status s = EmitInternal(&tx, level, &next, target_height, &lv);
    if (!s.ok()) { AbortTx(&tx); return s; }
    level = std::move(next);
    next.clear();
    target_height = lv;
    height = lv;
  }
  if (!level.empty() && height < snap.height) {
    // A collapsed subtree must not silently lower the root height.  Wrap the
    // single page until it reaches the old height.
    while (height < snap.height) {
      std::vector<ChildRef> one = level;
      std::vector<ChildRef> wrapped;
      uint32_t lv = 0;
      Status s = EmitInternal(&tx, one, &wrapped, height, &lv);
      if (!s.ok()) { AbortTx(&tx); return s; }
      level = std::move(wrapped);
      height = lv;
    }
  }
  uint64_t new_root = level.empty() ? kInvalidPage : level[0].pid;
  uint32_t new_height = level.empty() ? 0 : height;
  return CommitTx(&tx, snap.seq, new_root, new_height, false);
}

// ---- compaction --------------------------------------------------------------

bool DBImpl::ShouldCompactLocked() {
  // Only free pages that can be reused right now count; quarantined pages are
  // waiting on readers and do not indicate steady-state waste.
  std::lock_guard<std::mutex> lk(state_mu_);
  uint64_t free_now = ready_pages_.size();
  if (free_now <= 64) return false;
  return free_now > live_pages_ + 64;
}

Status DBImpl::Compact() {
  std::lock_guard<std::mutex> cl(compact_mu_);
  return CompactInternal(true);
}

Status DBImpl::CollectLeafPages(uint64_t root, uint32_t height,
                                std::vector<uint64_t>* leaves,
                                std::vector<uint64_t>* internals) {
  leaves->clear();
  internals->clear();
  if (root == kInvalidPage) return Status::OK();
  std::vector<std::pair<uint64_t, uint32_t>> stack;
  stack.push_back({root, height});
  while (!stack.empty()) {
    auto top = stack.back();
    stack.pop_back();
    PageRef ref;
    Status s = Fetch(top.first, 0, &ref);
    if (!s.ok()) return s;
    if (top.second == 1) {
      leaves->push_back(top.first);
    } else {
      internals->push_back(top.first);
      InternalView view(ref.raw(), opts_.page_bytes);
      for (int i = 0; i < view.count(); i++) {
        stack.push_back({view.child(i), top.second - 1});
      }
    }
  }
  return Status::OK();
}

Status DBImpl::CompactInternal(bool force) {
  Snapshot snap = current();
  Tx tx(this, snap.seq + 1);
  std::vector<uint64_t> leaves, internals;
  Status s = CollectLeafPages(snap.root, snap.height, &leaves, &internals);
  if (!s.ok()) return s;

  // Re-encode every live entry into fresh, densely packed leaves.  Old tree
  // pages (and their overflow chains, which we carry over untouched) become
  // deferred and are recycled once no older snapshot needs them.
  std::vector<DecodedEntry> batch;
  std::vector<ChildRef> level;
  {
    std::lock_guard<std::mutex> wl(write_mu_);
    for (uint64_t live : leaves) {
      PageRef ref;
      s = Fetch(live, kLeaf, &ref);
      if (!s.ok()) { AbortTx(&tx); return s; }
      std::vector<DecodedEntry> entries;
      s = DecodeLeaf(ref, &entries);
      if (!s.ok()) { AbortTx(&tx); return s; }
      for (auto& e : entries) batch.push_back(std::move(e));
      tx.Defer(live);
      if (batch.size() >= 512) {
        std::vector<ChildRef> part;
        uint32_t lv = 1;
        s = EmitLeaves(&tx, batch, &part, &lv);
        if (!s.ok()) { AbortTx(&tx); return s; }
        for (auto& c : part) level.push_back(std::move(c));
        batch.clear();
      }
    }
    if (!batch.empty()) {
      std::vector<ChildRef> part;
      uint32_t lv = 1;
      s = EmitLeaves(&tx, batch, &part, &lv);
      if (!s.ok()) { AbortTx(&tx); return s; }
      for (auto& c : part) level.push_back(std::move(c));
    }
    for (uint64_t pid : internals) tx.Defer(pid);
    if (level.empty()) {
      tx.AddStats(0, 0);
      return CommitTx(&tx, snap.seq, kInvalidPage, 0, true);
    }
    uint32_t height = 1;
    std::vector<ChildRef> next;
    while (level.size() > 1) {
      uint32_t lv = 0;
      s = EmitInternal(&tx, level, &next, height, &lv);
      if (!s.ok()) { AbortTx(&tx); return s; }
      level = std::move(next);
      next.clear();
      height = lv;
    }
    // Note: compaction does not change the logical contents, so key/byte deltas
    // are zero (entries were re-encoded verbatim).
    s = CommitTx(&tx, snap.seq, level[0].pid, height, true);
    if (!s.ok()) return s;
  }
  (void)force;
  return Status::OK();
}

Status DBImpl::Shape(std::vector<std::pair<uint32_t,size_t>>* levels) {
  levels->clear();
  Snapshot snap = current();
  if (snap.root == kInvalidPage) return Status::OK();
  std::vector<std::pair<uint64_t,uint32_t>> stack;
  stack.push_back({snap.root, snap.height});
  std::map<uint32_t,size_t> counts;
  std::map<uint32_t,uint64_t> entries;
  while (!stack.empty()) {
    auto t = stack.back(); stack.pop_back();
    counts[t.second]++;
    PageRef ref;
    Status s = Fetch(t.first, 0, &ref);
    if (!s.ok()) return s;
    if (t.second == 1) {
      LeafView v(ref.raw(), opts_.page_bytes);
      entries[t.second] += v.count();
    } else {
      InternalView v(ref.raw(), opts_.page_bytes);
      entries[t.second] += v.count();
      for (int i = 0; i < v.count(); i++) stack.push_back({v.child(i), t.second-1});
    }
  }
  for (auto& kv : counts) levels->push_back({kv.first, kv.second});
  for (auto& kv : entries) printf("  level %u: %zu pages, %llu entries\n", kv.first, counts[kv.second], (unsigned long long)kv.second);
  return Status::OK();
}

void DBImpl::DumpShape() {
  Snapshot snap = current();
  printf("root=%llu height=%u root_state=%s\n", (unsigned long long)snap.root, snap.height,
         snap.root == kInvalidPage ? "empty" : "ok");
  fflush(stdout);
  if (snap.root == kInvalidPage) return;
  std::vector<std::pair<uint64_t,uint32_t>> st;
  st.push_back({snap.root, snap.height});
  while (!st.empty()) {
    auto t = st.back(); st.pop_back();
    PageRef ref; Status s = Fetch(t.first, 0, &ref);
    if (!s.ok()) { printf("  FAIL fetch %llu: %s\n", (unsigned long long)t.first, s.ToString().c_str()); continue; }
    if (t.second == 1) {
      LeafView v(ref.raw(), opts_.page_bytes);
      printf("  L%llu h=%u n=%u first=[%s] last=[%s]\n", (unsigned long long)t.first, t.second, v.count(),
             std::string(v.first_key()).c_str(), std::string(v.last_key()).c_str());
    } else {
      InternalView v(ref.raw(), opts_.page_bytes);
      printf("  I%llu h=%u n=%u\n", (unsigned long long)t.first, t.second, v.count());
      for (int i = 0; i < v.count(); i++) st.push_back({v.child(i), t.second-1});
    }
  }
  fflush(stdout);
}

Status DBImpl::Verify(std::string* report) {
  Snapshot snap = current();
  std::vector<std::string> problems;
  auto note = [&](const std::string& m) { problems.push_back(m); };
  if (snap.root == kInvalidPage) {
    *report = "empty tree";
    return Status::OK();
  }
  std::string header;
  {
    PageRef rr;
    Status rs = Fetch(snap.root, 0, &rr);
    header = "root=" + std::to_string(snap.root) + " height=" + std::to_string(snap.height) +
             " type=" + (rs.ok() ? std::to_string(rr.type) : std::string("?")) +
             " count=" + (rs.ok() ? std::to_string(rr.count) : std::string("?")) + "\n";
  }
  // Depth-first, checking leaf ordering and internal boundaries.
  struct Item { uint64_t pid; uint32_t h; std::string lo, hi; int child_idx; };
  std::vector<Item> st;
  st.push_back({snap.root, snap.height, std::string(), std::string(), 0});
  while (!st.empty()) {
    Item it = st.back(); st.pop_back();
    PageRef ref;
    Status s = Fetch(it.pid, 0, &ref);
    if (!s.ok()) { note("fetch " + std::to_string(it.pid) + ": " + s.ToString()); continue; }
    if (it.h == 1) {
      LeafView v(ref.raw(), opts_.page_bytes);
      if (v.count() == 0) note("empty leaf " + std::to_string(it.pid));
      std::string prev;
      for (int i = 0; i < v.count(); i++) {
        std::string k(v.key(i));
        if (i > 0 && KeyCompare(prev, k) >= 0) note("leaf " + std::to_string(it.pid) + " unsorted at " + k);
        // Empty lo means -infinity; only a non-empty bound is meaningful.
        // (A child's lo is empty exactly when it is the leftmost subtree.)
        prev = k;
      }
    } else {
      InternalView v(ref.raw(), opts_.page_bytes);
      if (v.count() == 0) note("empty internal " + std::to_string(it.pid));
      for (int i = 0; i < v.count(); i++) {
        Item c;
        c.pid = v.child(i);
        c.h = it.h - 1;
        c.child_idx = i;
        c.lo = (i == 0) ? it.lo : std::string(v.key(i));
        c.hi = (i + 1 < v.count()) ? std::string(v.key(i + 1)) : it.hi;
        if (i > 0) {
          std::string pk(v.key(i - 1));
          std::string k(v.key(i));
          if (KeyCompare(pk, k) >= 0) note("internal " + std::to_string(it.pid) + " boundary unsorted");
        }
        st.push_back(c);
      }
    }
  }
  if (problems.empty()) {
    *report = header + "ok";
    return Status::OK();
  }
  *report = header + problems[0] + " (" + std::to_string(problems.size()) + " problems)";
  return Status::Corruption(*report);
}

Status DBImpl::Sync() {
  return file_.Sync(opts_.full_fsync);
}

Stats DBImpl::GetStats() {
  Stats st;
  std::lock_guard<std::mutex> lk(state_mu_);
  MetaRecord m;
  {
    std::lock_guard<std::mutex> wl(write_mu_);
    m = meta_;
  }
  st.live_keys = m.live_keys;
  st.live_bytes = m.live_bytes;
  st.used_pages = live_pages_;
  st.free_pages = ready_pages_.size();
  for (const auto& q : quarantine_) st.free_pages += q.second.size();
  st.file_bytes = static_cast<uint64_t>(file_.Size());
  st.commits = m.commits;
  st.compactions = m.compactions;
  CacheStats cs = cache_->Stats();
  st.cache_pages = cs.pages;
  st.cache_capacity_pages = cs.capacity;
  st.cache_hits = cs.hits;
  st.cache_misses = cs.misses;
  st.cache_evictions = cs.evictions;
  return st;
}

}  // namespace internal
}  // namespace kv

