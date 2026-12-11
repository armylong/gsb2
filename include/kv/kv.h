// kvstore: crash-safe ordered key/value store with a hard cache budget.
//
// Design in one paragraph:
//   A copy-on-write B+tree ("shadow paging").  Writes never touch pages that
//   belong to the committed tree; they build a new tree rooted in a new page.
//   A commit flushes all new pages, fsync()s, then writes one of two
//   checksummed meta slots and fsync()s again.  A crash at any point therefore
//   leaves either the previous or the new tree intact.  On open, all pages not
//   reachable from the committed root are reclaimed by a full file scan, so
//   space can never leak permanently.
//
//   Readers take a snapshot (root page + commit sequence).  Because committed
//   pages are immutable and page ids are only recycled after every snapshot
//   that could still reference them has gone away, a range scan is strictly
//   ordered and never sees a torn page, even while a writer commits.  The page
//   cache is a strict LRU with byte capacity; pinned pages are never evicted.
//
// Keys and values are variable length.  Values larger than a quarter page are
// stored in overflow-page chains, so the page cache only ever holds one chunk
// at a time.

#ifndef KV_KV_H_
#define KV_KV_H_

#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

namespace kv {

class Status {
 public:
  Status() : code_(kOk) {}
  static Status OK() { return Status(); }
  static Status NotFound();
  static Status Corruption(std::string msg);
  static Status IOError(std::string msg);
  static Status InvalidArgument(std::string msg);
  static Status NotSupported(std::string msg);

  bool ok() const { return code_ == kOk; }
  bool IsNotFound() const { return code_ == kNotFound; }
  bool IsCorruption() const { return code_ == kCorruption; }
  bool IsIOError() const { return code_ == kIOError; }
  bool IsInvalidArgument() const { return code_ == kInvalidArgument; }

  std::string ToString() const;

 private:
  enum Code { kOk, kNotFound, kCorruption, kIOError, kInvalidArgument, kNotSupported };
  Status(Code c, std::string msg) : code_(c), msg_(std::move(msg)) {}
  Code code_;
  std::string msg_;
};

struct Options {
  // Size of every data page (metadata uses a fixed 8 KiB region).  Must be a
  // power of two between 1024 and 65536.  Changing it on an existing DB is an
  // error.
  uint32_t page_bytes = 4096;

  // HARD upper bound (in bytes) for the page cache.  The implementation keeps
  // at most max(32, cache_bytes/page_bytes) page frames.
  size_t cache_bytes = 8u * 1024 * 1024;

  // fsync data pages + meta page on every commit.  With false, a process crash
  // still loses nothing (the OS page cache survives), but a machine crash may.
  bool sync_on_commit = true;

  // On macOS use fcntl(F_FULLFSYNC), which also survives power loss.  Much
  // slower; only meaningful for true machine-crash guarantees.
  bool full_fsync = false;

  // Create the database if the file does not exist.
  bool create_if_missing = true;
};

struct Stats {
  uint64_t live_keys = 0;
  uint64_t live_bytes = 0;       // sum of key + value bytes of live entries
  uint64_t used_pages = 0;       // pages reachable from the root + not free
  uint64_t free_pages = 0;       // pages on the free lists (safe or pending)
  uint64_t file_bytes = 0;
  uint64_t commits = 0;
  uint64_t compactions = 0;
  uint64_t cache_capacity_pages = 0;
  uint64_t cache_pages = 0;
  uint64_t cache_hits = 0;
  uint64_t cache_misses = 0;
  uint64_t cache_evictions = 0;
};

// A batch is applied atomically: either all of its puts/deletes survive a
// crash, or none does.
class WriteBatch {
 public:
  WriteBatch() = default;
  void Put(std::string_view key, std::string_view value);
  void Delete(std::string_view key);
  void Clear();
  size_t Count() const { return ops_.size(); }

  struct Op {
    bool is_delete;
    std::string key;
    std::string value;
  };
  const std::vector<Op>& ops() const { return ops_; }

 private:
  std::vector<Op> ops_;
};

struct ScanOptions {
  std::string lower;          // inclusive
  std::string upper;          // exclusive unless upper_inclusive
  bool upper_inclusive = false;
  bool reverse = false;
  // It is legal to leave lower empty (no lower bound) unless bounded_lower is
  // set, likewise for upper.
  bool bounded_lower = false;
  bool bounded_upper = false;
};

class Cursor {
 public:
  struct Impl;
  ~Cursor();
  Cursor(Cursor&&) noexcept;
  Cursor& operator=(Cursor&&) noexcept;

  bool Valid() const;
  // Views are valid until the next mutation of this cursor.
  std::string_view key() const;
  std::string_view value() const;

  // Position at the first entry >= target (forward) / last entry <= target
  // (reverse).  Respects the cursor's bounds.
  void Seek(std::string_view target);
  void SeekToFirst();   // first entry >= lower (or last if reverse)
  void SeekToLast();    // last entry <= upper  (or first if reverse)
  void Next();
  void Prev();

  // Returns the status of the last operation (NotFound is normal for an
  // exhausted cursor, not an error).
  Status status() const;

 private:
  friend class DB;
  explicit Cursor(std::unique_ptr<Impl> impl);
  std::unique_ptr<Impl> impl_;
  Status status_;
};

class DB {
 public:
  static Status Open(const std::string& path, const Options& options,
                     std::unique_ptr<DB>* out);
  ~DB();
  DB(const DB&) = delete;
  DB& operator=(const DB&) = delete;

  // Each of these is an atomic, durable transaction (one commit).
  Status Put(std::string_view key, std::string_view value);
  Status Delete(std::string_view key);
  Status Write(const WriteBatch& batch);

  // Snapshot point lookup.  Status::IsNotFound() if absent.
  Status Get(std::string_view key, std::string* value) const;

  // Ordered range scan.  `callback` returning false stops the scan early.
  using ScanCallback =
      std::function<bool(std::string_view key, std::string_view value)>;
  Status Scan(const ScanOptions& options, const ScanCallback& callback) const;

  // Creates a snapshot cursor.  Safe to use concurrently with writers; the
  // snapshot is fixed at creation time, so concurrent inserts/deletes/evictions
  // cannot cause skipped or duplicated keys.
  std::unique_ptr<Cursor> NewCursor(const ScanOptions& options = {}) const;
  std::unique_ptr<Cursor> NewCursor(const ScanOptions& options,
                                    Status* status) const;

  // Rebuild the tree densely, reclaiming all pages that the current root does
  // not reach.  Normally unnecessary; the engine compacts automatically when
  // space amplification exceeds its threshold.
  Status Compact();

  // Flush pending work (commits are already flushed unless sync_on_commit was
  // disabled).
  Status Sync();

  Stats GetStats() const;

  // Walks the whole tree and checks structural invariants (sorted keys within
  // a leaf, strictly increasing leaf ranges, parent boundaries matching child
  // lower bounds, page checksums).  Returns Corruption with details on the
  // first violation.  Intended for diagnostics and tests.
  Status Verify(std::string* report) const;

 private:
  DB();
  friend class Cursor;
  struct Impl;
  std::shared_ptr<Impl> impl_;
};

}  // namespace kv

#endif  // KV_KV_H_
