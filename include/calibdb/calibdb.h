// calibdb - bitemporal calibration record store for an acquisition host.
//
// Two time axes:
//   * valid time  [vt_start, vt_end) - acquisition samples a calibration covers.
//   * transaction time - when a record physically entered the store.
//
// A report is pinned to a physical commit position (snapshot sequence).  A
// report a shift is holding therefore never changes, even when a later
// retroactive batch carries an earlier 录入 label (txn_time).  Head reports
// always expose the latest fully committed batch, never a half-applied one.
//
// Record ids, batch ids and report ids are supplied by the caller and are
// stable: they survive checkpointing, crash recovery and reopen.
#pragma once

#include <cstdint>
#include <exception>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace calibdb {

using u8 = std::uint8_t;
using u16 = std::uint16_t;
using u32 = std::uint32_t;
using u64 = std::uint64_t;
using i64 = std::int64_t;

constexpr u64 kHeadReport = 0;   // pseudo report: reads current head
constexpr u64 kNoEnd = ~u64{0};  // record still active

enum class Op : u8 {
  Assert = 0,     // add a calibration interval
  Supersede = 1,  // retire `target` and add this interval, one atomic record
  Revoke = 2,     // withdraw `target`; carries no interval
};

std::string_view op_name(Op op);

// One input record inside a batch.
struct RecordInput {
  u64 id = 0;        // stable record identity, non-zero, never reused
  u32 device = 0;    // device identity, non-zero
  i64 vt_start = 0;  // inclusive
  i64 vt_end = 0;    // exclusive; must be > vt_start for Assert/Supersede
  i64 txn_time = 0;  // 录入 label only; physical commit order decides
  Op op = Op::Assert;
  u64 target = 0;    // record retired by Supersede/Revoke (same device)
};

// A retroactive entry batch.  All records in one batch become visible together.
struct Batch {
  u64 id = 0;  // idempotency key; non-zero
  std::vector<RecordInput> records;
};

enum class ApplyStatus : u8 {
  Applied = 0,        // batch committed and became visible
  AlreadyApplied = 1, // known batch id, nothing changed
};

struct ApplyOutcome {
  ApplyStatus status = ApplyStatus::Applied;
  u64 seq = 0;  // physical commit position of the batch
};

// A fixed view.  All queries with the same Snapshot are mutually consistent
// even across devices, regardless of concurrent batches.
struct Snapshot {
  u64 seq = 0;
};

struct Hit {
  u64 record_id = 0;
  u32 device = 0;
  i64 vt_start = 0;
  i64 vt_end = 0;
  i64 txn_time = 0;
};

// An ownership segment over valid time.  record_id == 0 means a gap: no
// calibration covers that segment at the chosen report time.
struct Segment {
  i64 start = 0;
  i64 end = 0;  // exclusive
  u64 record_id = 0;
  u32 device = 0;
  i64 txn_time = 0;
};

struct Options {
  // Auto-checkpoint after this many committed batches; 0 disables.
  u64 checkpoint_every_batches = 0;
  // Keep at most this many named reports; 0 = unlimited.
  u32 max_reports = 0;
};

class Store;

// Thrown on I/O, corruption or invalid input.  Invalid input never mutates.
class Error : public std::exception {
 public:
  explicit Error(std::string what);
  const char* what() const noexcept override;

 private:
  std::string what_;
};

class Store {
 public:
  static std::unique_ptr<Store> open(const std::string& dir,
                                     const Options& options = {});
  ~Store();
  Store(const Store&) = delete;
  Store& operator=(const Store&) = delete;

  // Atomically commit a batch.  Validation errors throw and change nothing.
  ApplyOutcome apply_batch(const Batch& batch);

  // Pin a report id at the current head, or return its original pin if the
  // id already exists.  Idempotent, including across reopen.
  u64 pin_report(u64 report_id);
  bool has_report(u64 report_id) const;
  std::vector<u64> report_ids() const;
  // Drop a named report pin (the data itself is immutable and retained).
  void retire_report(u64 report_id);

  Snapshot head() const;
  // Snapshot of a named report; pinning is caller's responsibility.
  Snapshot report_snapshot(u64 report_id) const;
  u64 report_seq(u64 report_id) const;

  // Point query: the calibration owning acquisition time `t` for `device`.
  std::optional<Hit> point(Snapshot at, u32 device, i64 t) const;

  // Range export: contiguous ownership segments over [from, to), gaps
  // included when include_gaps is set.  The owner of every segment agrees
  // with point() at that segment's start.
  std::vector<Segment> range(Snapshot at, u32 device, i64 from, i64 to,
                             bool include_gaps = true) const;
  // Streaming variant: avoids materialising a large export.  Return false
  // from `visit` to stop early.
  void range_each(Snapshot at, u32 device, i64 from, i64 to,
                  const std::function<bool(const Segment&)>& visit,
                  bool include_gaps = true) const;

  // True when the record is live at the snapshot.
  std::optional<Hit> record_at(Snapshot at, u64 record_id) const;

  u64 head_seq() const;
  u64 batch_count() const;
  u64 record_count() const;

  // Flush and compact: atomically replace the checkpoint, then start a fresh
  // log.  Safe to kill at any point; reopen yields the same reports.
  void checkpoint();
  void close();

 private:
  struct Impl;
  explicit Store(std::unique_ptr<Impl> impl);
  std::unique_ptr<Impl> impl_;
};

#ifdef CALIBDB_TEST_HOOKS
// Fault injection for crash tests; compiled out unless CALIBDB_TEST_HOOKS is
// defined (the test target defines it).  Never enable in production.
//   g_wal_fault_hook:       after a WAL entry is written, before fsync.
//   g_checkpoint_fault_hook: after the checkpoint is renamed, before the
//                            WAL reset.
extern void (*g_wal_fault_hook)(void);
extern void (*g_checkpoint_fault_hook)(void);
#endif

}  // namespace calibdb
