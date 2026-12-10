// Store internals: in-memory state, validation, write-ahead log, checkpoint
// and recovery.  The on-disk format is documented in FORMAT.md.
#pragma once

#include "atomic_writer.h"
#include "fileio.h"
#include "model.h"

#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

namespace calibdb {

struct Store::Impl {
  // ---- layout ----
  std::string dir;
  std::string ckpt_path;
  std::string ckpt_tmp_path;
  std::string wal_path;
  std::string lock_path;
  Options opts;

  // ---- in-memory state ----
  std::mutex mu;
  std::map<u32, internal::DeviceData> devices;
  internal::BatchMap batches;
  // record id -> (device << 32 | version).  A low word of kNoVersion is a
  // tombstone: the id of a Revoke operation, which owns no interval.
  internal::U64Map record_locations;
  std::map<u64, internal::ReportPin> reports;
  u64 report_generation = 0;
  u64 head = 0;  // sequence of the last committed batch; 0 = empty store

  // ---- persistence ----
  std::unique_ptr<io::AppendFile> log;
  io::FileLock lock;
  u64 ckpt_seq = 0;
  u64 ckpt_batches = 0;
  u64 batches_since_ckpt = 0;
  bool closed = false;

  // ---- lifecycle ----
  void open();
  void close_locked();
  void ensure_open() const;
  void ensure_valid_snapshot(u64 seq) const;

  // ---- write path ----
  ApplyOutcome apply(const Batch& batch);
  void validate(const Batch& batch) const;  // throws without mutating
  // Apply a decoded batch.  Used by apply() and by crash replay; assumes the
  // records are valid against the state produced by all earlier batches.
  void apply_delta(u64 seq, u64 batch_id, u64 fingerprint,
                   const std::vector<RecordInput>& records);

  // ---- persistence ----
  void write_checkpoint_locked();
  void load_checkpoint();
  void replay_wal(u64 wal_bytes);
  void open_wal();
  void reset_wal_locked();
  void append_wal_batch(u64 seq, u64 batch_id, u64 fingerprint,
                        const std::vector<RecordInput>& records);
  void append_wal_pin(u64 report_id, u64 seq, u64 generation);
  void append_wal_retire(u64 report_id);
  void truncate_wal(u64 bytes);
  u64 wal_bytes() const;

  // ---- queries (mutex held) ----
  u32 find_at(u32 device, i64 t, u64 snap) const;
  std::optional<Hit> point_internal(u32 device, i64 t, u64 snap) const;
  void ensure_sorted(internal::DeviceData& dev) const;
  void gather_candidates(u32 device, i64 from, i64 to, u64 snap,
                         std::vector<u32>& out) const;
  void range_each_internal(u32 device, i64 from, i64 to, u64 snap,
                           const std::function<bool(const Segment&)>& visit,
                           bool include_gaps, bool& any) const;
  u64 pin_report_locked(u64 report_id);
  Snapshot snapshot_of(u64 report_id) const;
  u64 record_count_locked() const;
};

// Shared encoding helpers.
u64 pack_location(u32 device, u32 version);
u32 location_device(u64 loc);
u32 location_version(u64 loc);
u64 fingerprint_of(const Batch& batch);

// WAL decoding helpers shared with replay (wal.cpp).
bool decode_wal_record(codec::Reader& r, RecordInput& in);
std::size_t wal_header_bytes();
std::size_t wal_record_bytes();
std::size_t wal_body_bytes(std::uint8_t type, u32 n);
bool wal_is_batch(std::uint8_t type);
bool wal_is_pin(std::uint8_t type);
bool wal_is_retire(std::uint8_t type);

// Fault-injection hooks (always defined; the test target sets them).
extern void (*g_wal_fault_hook)(void);
extern void (*g_checkpoint_fault_hook)(void);

}  // namespace calibdb
