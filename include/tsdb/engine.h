// engine.h — internal engine behind tsdb::DB.
#pragma once

#include "tsdb/internal.h"
#include "tsdb/segment.h"

#include <atomic>
#include <condition_variable>
#include <functional>
#include <memory>
#include <mutex>
#include <set>
#include <shared_mutex>
#include <string>
#include <thread>
#include <vector>

namespace tsdb::detail {

class Wal;

// Decrements a reader pin and, when the last reader leaves, drains deferred
// segment garbage. Declared after Engine so DrainGarbageIfIdle is visible.
struct ReleasePin {
  std::atomic<uint64_t>* pin;
  std::function<void()> on_last;
  ~ReleasePin() {
    if (pin->fetch_sub(1, std::memory_order_acq_rel) == 1) on_last();
  }
};

// Locking:
//   op_mu_     serialises maintenance (flush, compaction, publish, reaping).
//   commit_mu_ serialises LSN reservation with WAL append (leaf lock).
//   mu_        guards in-memory state; released around I/O so reads continue.
//
// Snapshot rule: a reader copies shared_ptrs to segments/sealed tables under
// mu_. Segment files are unlinked only in ReapFilesLocked, after a manifest
// excluding them has been published; a reader still holding the shared_ptr
// keeps the loaded records valid regardless.
class MemTable {
 public:
  struct Series {
    std::map<int64_t, Rec> points;  // ts -> max-lsn record
    std::vector<Rec> tombs;
  };
  std::map<std::string, Series> series;
  size_t bytes = 0;
  size_t count = 0;
  uint64_t min_lsn = UINT64_MAX;
  uint64_t max_lsn = 0;

  void Add(const Rec& r);
  void Collect(const std::string& name, int64_t t0, int64_t t1,
               std::vector<Rec>* out) const;
  std::vector<Rec> ToRecords() const;  // RecLess order
};

class Engine {
 public:
  Engine(const Options& opt, CrashHooks* hooks);
  ~Engine();
  static std::unique_ptr<Engine> Open(const Options& opt, CrashHooks* hooks);

  uint64_t Put(const Point& p);
  uint64_t PutBatch(const std::vector<Point>& points);
  uint64_t DeleteRange(const std::string& series, int64_t t0, int64_t t1);

  std::vector<Point> Range(const std::string& series, int64_t t0,
                           int64_t t1) const;
  std::optional<std::string> Get(const std::string& series, int64_t ts) const;

  void Flush();
  void CompactAll();
  void WaitIdle();
  void Close();
  void Abort();
  Stats GetStats() const;
  std::vector<SegmentInfo> SegmentsForTest() const;
  std::vector<std::string> ManifestFilesForTest() const;

 private:
  struct Plan {
    std::vector<std::shared_ptr<Segment>> victims;
    int output_level = 0;
    bool full = false;
  };

  void Recover(std::string* err);
  void StartWorker();
  void WorkerLoop();
  void SetFailed(const std::string& what);
  void ShutdownWorker();

  void FlushOnce();                                  // op_mu_ held
  bool SelectCompaction(Plan* plan, bool force) const;  // op_mu_ held
  bool RunCompaction(const Plan& plan);              // op_mu_ held
  void Publish();                                     // op_mu_ held
  void ReapFiles();                                   // op_mu_ held
  void DrainGarbageIfIdle() const;                    // called when a pin drops
  bool WriteTable(const std::shared_ptr<const MemTable>& mt, int level,
                  SegmentInfo* info, std::string* err);
  void ThrowIfFailed() const;
  const CrashHooks& Hooks() const { return hooks_ ? *hooks_ : no_hooks_; }

  Options opt_;
  CrashHooks* hooks_ = nullptr;
  CrashHooks no_hooks_;  // used when no injection hooks are installed
  std::string seg_dir_, wal_dir_, meta_dir_;

  std::mutex commit_mu_;
  mutable std::mutex fail_mu_;  // guards failure_ (usable from any context)
  mutable std::shared_mutex mu_;
  std::mutex op_mu_;
  std::condition_variable_any cv_work_;
  std::condition_variable_any cv_idle_;

  std::atomic<uint64_t> next_lsn_{1};
  std::atomic<bool> failed_{false};
  // Number of live query snapshots. Reaping never unlinks a segment file
  // while any snapshot exists, and defers to garbage_ instead. A snapshot
  // holds shared_ptrs, but a segment loads its records lazily, so the file
  // must physically survive until the last pin is released.
  mutable std::atomic<uint64_t> active_readers_{0};
  mutable std::vector<std::string> garbage_ids_;  // mu_: retire ids awaiting reap
  mutable bool garbage_pending_ = false;          // mu_
  std::string failure_;  // guarded by fail_mu_

  MemTable active_;                                      // mu_
  std::vector<std::shared_ptr<const MemTable>> sealed_;  // mu_
  std::vector<std::shared_ptr<Segment>> segments_;       // mu_
  uint64_t wal_floor_ = 0;                               // mu_
  uint64_t tombstone_horizon_ = 0;                       // mu_
  uint64_t last_generation_ = 0;                         // mu_
  bool flush_requested_ = false;                         // mu_
  bool stop_ = false;                                    // mu_
  bool idle_ = true;                                     // mu_
  bool closed_ = false;                                  // op_mu_
  uint64_t flushes_ = 0;                                 // mu_
  uint64_t compactions_ = 0;                             // mu_

  std::unique_ptr<Wal> wal_;  // commit_mu_
  std::thread worker_;
};

}  // namespace tsdb::detail
