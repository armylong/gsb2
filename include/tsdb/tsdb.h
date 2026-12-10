// tsdb.h — public API.
//
// Consistency model:
//  * Each mutation gets a strictly increasing LSN under the engine lock and
//    is WAL-durable (fsync) before the call returns.
//  * A point (series, ts, lsn P) is visible unless a tombstone
//    (series, [b,e], lsn T) exists with T > P and b <= ts <= e. Equal
//    timestamps resolve by LSN, so "later write wins" holds across levels,
//    memtables and restarts.
//  * Compaction may drop a tombstone T only when no point with lsn < T can
//    exist outside the merge. The bound is derived from segment LSN ranges,
//    never from timestamps or wall clock, so out-of-order backfill points are
//    handled correctly.
//  * All persistent files are immutable or generation-numbered, written to a
//    temp name, fsynced and renamed. Manifests are checksummed and several
//    generations are kept so a torn or bit-flipped one falls back safely.
//  * Startup recovers the newest fully verifiable manifest, replays WAL
//    records above its durability floor (a prefix, never a hole), removes
//    orphan temp and segment files, then exposes the store.
#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <vector>

namespace tsdb {

struct Point {
  std::string series;
  int64_t ts = 0;
  std::string value;
};

struct Options {
  std::string dir;
  size_t memtable_bytes = 1u << 20;  // active table size that triggers flush
  size_t flush_entries = 1u << 14;   // ...or this many records
  int max_level = 3;                 // live levels 0 .. max_level-1
  size_t level0_trigger = 4;         // L0 segments that trigger compaction
  size_t level_fanout = 4;           // target fan-in per deeper level
  size_t full_merge_threshold = 16;  // segment count that forces a full merge
  size_t manifest_retain = 8;        // manifest generations kept
  bool fsync_wal_on_commit = true;   // durability: fsync WAL before ack
  // Read the just-appended WAL frame back and CRC-check it before ack. Costs
  // one extra read per commit but turns silently corrupted acks into errors.
  bool verify_wal_writes = true;
  bool fsync_files = true;
  bool rebuild_indexes = true;  // rebuild missing/corrupt sparse indexes
};

struct LevelStat {
  int level = 0;
  size_t segments = 0;
  uint64_t bytes = 0;
  uint64_t records = 0;
};

struct Stats {
  uint64_t last_lsn = 0;
  uint64_t wal_floor = 0;
  uint64_t synced_lsn = 0;
  size_t memtable_records = 0;
  size_t sealed_records = 0;
  size_t total_segments = 0;
  uint64_t flushes = 0;
  uint64_t compactions = 0;
  std::vector<LevelStat> levels;
};

struct Error : std::runtime_error {
  using std::runtime_error::runtime_error;
};

// Signals that a crash hook deliberately interrupted a durable write, or that
// a later operation observed the resulting inconsistency. The caller discards
// the handle and reopens the directory, which is exactly the crash/restart
// under test.
struct SimulatedCrash : Error {
  using Error::Error;
};

enum class RecType : uint8_t { kPoint = 0, kDelete = 1, kTomb = 2 };

// One physical record. Tombstones use `end_ts` (inclusive) to mark a range.
struct Rec {
  RecType type = RecType::kPoint;
  uint64_t lsn = 0;
  std::string series;
  int64_t ts = 0;
  std::optional<int64_t> end_ts;
  std::optional<std::string> value;
};

uint32_t Crc32c(const void* data, size_t len, uint32_t seed = 0);
uint32_t Crc32c(const std::string& s);

// Encoding: [u32 body_len][u32 body_crc][body]. The body is a tagged blob.
std::string EncodeRec(const Rec& r);
bool DecodeRec(const char* buf, size_t len, Rec* out);

// Crash injection hooks, consulted only when installed.
//  before_write(path, offset, chunk): may edit `chunk` (bit flip) and returns
//    the byte count to actually write; returning -1 simulates a crash at
//    exactly `offset`, leaving the staging file torn there.
//  after_sync(path, &truncate_to): may shorten a file that has reached its
//    final name.
struct CrashHooks {
  std::function<int64_t(const std::string& path, uint64_t offset,
                        std::string* chunk)>
      before_write;
  std::function<void(const std::string& path, uint64_t* truncate_to)>
      after_sync;
};

namespace detail {
class Engine;
}

class DB {
 public:
  // Opens or creates a store, recovering from any prior crash before
  // returning. `hooks` must outlive the DB.
  static std::unique_ptr<DB> Open(const Options& opts,
                                  CrashHooks* hooks = nullptr);
  ~DB();
  DB(const DB&) = delete;
  DB& operator=(const DB&) = delete;

  // Writable path; returns the largest LSN assigned. Throws Error or
  // SimulatedCrash on fatal I/O.
  uint64_t Put(const std::string& series, int64_t ts, const std::string& value);
  uint64_t PutBatch(const std::vector<Point>& points);
  uint64_t DeleteRange(const std::string& series, int64_t t0, int64_t t1);

  // Snapshot reads over active + sealed tables and every segment.
  std::vector<Point> Range(const std::string& series, int64_t t0,
                           int64_t t1) const;
  std::optional<std::string> Get(const std::string& series, int64_t ts) const;

  void Flush();
  void CompactAll();
  void WaitIdle();
  Stats GetStats() const;

  // Clean shutdown: flush and publish, then stop the background worker.
  void Close();
  // Crash-like shutdown: stop the worker with no flush and no publish, so the
  // next Open() exercises WAL recovery.
  void Abort();

 private:
  explicit DB(std::unique_ptr<detail::Engine> e);
  std::unique_ptr<detail::Engine> engine_;
};

}  // namespace tsdb
