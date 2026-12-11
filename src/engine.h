#ifndef KV_SRC_ENGINE_H_
#define KV_SRC_ENGINE_H_

#include <cstdint>
#include <map>
#include <mutex>
#include <set>
#include <shared_mutex>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

#include "cache.h"
#include "file.h"
#include "kv/kv.h"
#include "meta.h"
#include "node.h"

namespace kv {
namespace internal {

class DBImpl;
class SnapshotCursor;

// Status of a page read: a page can be served from either the cache or a
// private buffer, but never both.

struct Snapshot {
  uint64_t root = kInvalidPage;
  uint32_t height = 0;
  uint64_t seq = 0;
};

// One page pinned for one operation.
struct PageRef {
  const char* data = nullptr;
  uint8_t type = 0;
  uint16_t count = 0;
  uint64_t pid = kInvalidPage;
  PageGuard guard;
  std::vector<char> buf;

  const char* raw() const { return data ? data : buf.data(); }
  void release();
};

struct DecodedEntry {
  std::string key;
  std::string value;
  uint32_t value_len = 0;
  uint64_t overflow = kInvalidPage;
};

struct ChildRef {
  uint64_t pid = kInvalidPage;
  std::string first_key;
};

struct ModResult {
  bool changed = false;
  uint32_t level = 0;  // height of each child in `children` (all equal)
  std::vector<ChildRef> children;
};

class SnapshotGuard {
 public:
  SnapshotGuard() = default;
  SnapshotGuard(DBImpl* db, uint64_t seq) : db_(db), seq_(seq) {}
  SnapshotGuard(SnapshotGuard&& o) noexcept : db_(o.db_), seq_(o.seq_) {
    o.db_ = nullptr;
  }
  SnapshotGuard& operator=(SnapshotGuard&& o) noexcept;
  ~SnapshotGuard() { reset(); }
  void reset();
  bool held() const { return db_ != nullptr; }

 private:
  DBImpl* db_ = nullptr;
  uint64_t seq_ = 0;
};

class Tx {
 public:
  Tx(DBImpl* db, uint64_t seq) : db_(db), seq_(seq) {}

  bool PendingPage(uint64_t pid, char** buf) {
    auto it = pages_.find(pid);
    if (it == pages_.end()) return false;
    *buf = it->second.data();
    return true;
  }
  void Defer(uint64_t pid) { deferred_.push_back(pid); }
  void AddStats(int64_t keys, int64_t bytes) {
    key_delta_ += keys;
    byte_delta_ += bytes;
  }

  DBImpl* db_ = nullptr;
  uint64_t seq_ = 0;
  std::unordered_map<uint64_t, std::vector<char>> pages_;
  std::vector<uint64_t> allocated_;
  std::vector<uint64_t> deferred_;
  int64_t key_delta_ = 0;
  int64_t byte_delta_ = 0;
};

class DBImpl {
 public:
  DBImpl();
  ~DBImpl();

  Status Open(const std::string& path, const Options& opts);

  // read
  Status Get(std::string_view key, std::string* value);
  Status Fetch(uint64_t pid, uint8_t expected_type, PageRef* out);
  Status ReadOverflowValue(uint64_t head, uint32_t len, std::string* out);

  // write
  Status Put(std::string_view key, std::string_view value);
  Status Delete(std::string_view key);
  Status Write(const WriteBatch& batch);
  Status Compact();
  Status Sync();
  Stats GetStats();

  // tree primitives
  Status ModifySubtree(Tx* tx, uint64_t pid, uint32_t height,
                       std::string_view subtree_first, const WriteBatch::Op* ops,
                       size_t begin, size_t end, ModResult* out);
  Status ApplyLeaf(Tx* tx, const PageRef& leaf, const WriteBatch::Op* ops,
                   size_t begin, size_t end, ModResult* out);
  Status EmitLeaves(Tx* tx, const std::vector<DecodedEntry>& entries,
                    std::vector<ChildRef>* out, uint32_t* level);
  Status EmitInternal(Tx* tx, const std::vector<ChildRef>& children,
                      std::vector<ChildRef>* out, uint32_t child_level,
                      uint32_t* level);
  Status WriteOverflowChain(Tx* tx, std::string_view value, uint64_t* head,
                            uint32_t* value_len);
  Status DeferOverflowChain(Tx* tx, uint64_t head);
  Status DecodeLeaf(const PageRef& leaf, std::vector<DecodedEntry>* out);

  // snapshots
  Snapshot CaptureAndRegister();
  void Unregister(uint64_t seq);
  Snapshot current() const;

  // allocation / commit
  Status AllocPageId(uint64_t* pid);
  Status CommitTx(Tx* tx, uint64_t read_seq, uint64_t new_root,
                  uint32_t new_height, bool compaction);
  void AbortTx(Tx* tx);

  // Debug/introspection helper.
  Status Shape(std::vector<std::pair<uint32_t,size_t>>* levels);
  Status Verify(std::string* report);
  void DumpShape();
  File* file() { return &file_; }
  PageCache* cache() { return cache_.get(); }
  uint32_t page_bytes() const { return opts_.page_bytes; }
  const Options& options() const { return opts_; }

 private:
  friend class SnapshotGuard;
  friend class SnapshotCursor;
  friend class DB;
  friend class Cursor;

  Status Recover();
  Status CreateFresh();
  Status ReadMeta(MetaRecord* out);
  Status WriteMeta(const MetaRecord& rec);
  Status MarkReachable(uint64_t root, uint32_t height, std::set<uint64_t>* used,
                       uint64_t* keys, uint64_t* bytes);
  Status MarkOverflowChain(uint64_t head, std::set<uint64_t>* used);
  Status LoadPageBytes(uint64_t pid, char* out);
  Status WriteTxPages(Tx* tx);
  void ReleaseQuarantineLocked();
  void TrimFreeTailLocked();
  Status RunBatch(const std::vector<WriteBatch::Op>& ops);
  Status CompactInternal(bool force);
  Status CollectLeafPages(uint64_t root, uint32_t height,
                          std::vector<uint64_t>* leaves,
                          std::vector<uint64_t>* internals);
  bool ShouldCompactLocked();

  Options opts_;
  File file_;
  std::unique_ptr<PageCache> cache_;
  PageCache* Cache() { return cache_.get(); }
  const PageCache* Cache() const { return cache_.get(); }

  mutable std::shared_mutex root_mu_;
  Snapshot current_;

  std::mutex state_mu_;
  std::multiset<uint64_t> active_snaps_;
  std::set<uint64_t> ready_pages_;
  std::map<uint64_t, std::vector<uint64_t>> quarantine_;
  uint64_t next_pid_ = 0;
  uint64_t live_pages_ = 0;

  std::mutex write_mu_;
  MetaRecord meta_;
  std::string path_;

  std::mutex compact_mu_;
};

}  // namespace internal
}  // namespace kv

#endif  // KV_SRC_ENGINE_H_
