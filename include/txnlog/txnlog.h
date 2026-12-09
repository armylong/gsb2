#pragma once
// txnlog - high-concurrency, low-latency, locally persisted transaction log.
//
// Guarantees
// ----------
// * append() returns only after the record's frame has been written and
//   fsynced to the current segment file (group commit: concurrent submitters
//   are coalesced into one write()/fsync batch). A successful return means
//   the transaction survives any later process kill / crash.
// * Sequence numbers are globally monotonic and contiguous in commit order;
//   the single writer thread assigns and persists order.
// * Recovery is scan-based and self-validating: torn tails are truncated,
//   bad frames stop the scan at the last legal boundary, duplicate sequence
//   copies (archive handoff leftovers) are de-duplicated, and the log resumes
//   at the last legal consistent point.
// * Online archival atomically renames sealed segments into archive/ and
//   rewrites an atomic manifest; foreground appends never stop and replay
//   sees a stable, de-duplicated ordered stream.
//
// Pure C++17 + POSIX. No external middleware.

#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

namespace txnlog {

class TxnLogError : public std::runtime_error {
public:
    explicit TxnLogError(const std::string& what) : std::runtime_error(what) {}
};

struct Config {
    // Root directory holding segments/, archive/, snapshots/, manifest and lock.
    std::string root = "txnlog-data";

    // Rotate the active segment once it reaches this many bytes.
    uint64_t segment_max_bytes = 64ull * 1024 * 1024;

    // Group-commit limits for one writer batch.
    uint32_t batch_max_bytes = 1ull * 1024 * 1024;
    uint32_t batch_max_records = 1024;
    // Max time the writer waits after the first queued record to coalesce
    // concurrent arrivals. Bounds added tail latency; 0 disables waiting.
    uint32_t coalesce_us = 64;

    // Durability: fsync the segment after each batch. Set false only for
    // synthetic benchmarks that do not need crash durability.
    bool fsync = true;
    // On macOS use F_FULLFSYNC (stronger than fsync; slower).
    bool full_fsync = false;

    // Hold an exclusive flock on <root>/txnlog.lock for the process lifetime.
    bool use_lock = true;
};

// Per-record callback invoked on the writer thread AFTER the batch fsync and
// BEFORE the corresponding append() call is allowed to return. Exceptions
// thrown here are caught and put the log into a fatal state.
using CommitListener =
    std::function<void(uint64_t seq, const uint8_t* data, size_t len)>;

using ReplayFn =
    std::function<bool(uint64_t seq, const uint8_t* data, size_t len)>;

struct SegmentRef {
    std::string path;
    uint64_t base_seq = 0; // first sequence contained in the file
    uint64_t last_seq = 0; // last valid sequence scanned (0 if empty)
};

struct SnapshotInfo {
    uint64_t seq = 0;
    std::string path;
};

struct RecoveryStats {
    uint64_t files_scanned = 0;
    uint64_t records_valid = 0;
    uint64_t duplicate_records = 0;
    uint64_t truncated_files = 0;
    uint64_t bad_frames = 0;
    uint64_t temp_files_removed = 0;
    uint64_t quarantined_files = 0;
    uint64_t consistent_last_seq = 0;
    uint64_t snapshot_anchor_seq = 0;
};

struct RuntimeStats {
    uint64_t appended = 0;
    uint64_t durable_batches = 0;
    uint64_t fsync_calls = 0;
    uint64_t bytes_written = 0;
    uint64_t archive_moves = 0;
    uint64_t rotations = 0;
    uint64_t pruned_files = 0;
    uint64_t queue_depth_max = 0;
};

class TxnLog {
public:
    // Open (or create) the log at cfg.root and run crash recovery.
    // `listener` is invoked for every committed record on the writer thread.
    static std::unique_ptr<TxnLog> open(const Config& cfg,
                                        CommitListener listener = nullptr);

    // Register an additional per-record listener (writer thread, after fsync,
    // before append() returns). Must be called before concurrent appends.
    void add_commit_listener(CommitListener listener);

    ~TxnLog();
    TxnLog(const TxnLog&) = delete;
    TxnLog& operator=(const TxnLog&) = delete;

    // Append one variable-length record. Blocks until the containing batch is
    // fsynced and all commit listeners have run. Returns the assigned global
    // sequence number (>= 1, monotonic across restarts).
    uint64_t append(const void* data, size_t len);
    uint64_t append(const std::string& bytes) {
        return append(bytes.data(), bytes.size());
    }
    uint64_t append(const std::vector<uint8_t>& bytes) {
        return append(bytes.data(), bytes.size());
    }

    // Asynchronous pipelined append: assigns the global seq and enqueues the
    // record immediately; returns before durability. Call wait_durable(seq)
    // (or wait_durable(last_seq)) before treating the transaction as committed.
    // Multiple in-flight async records per thread let the writer form large
    // batches and amortize fsync across far more than the thread count.
    uint64_t append_async(const void* data, size_t len);
    uint64_t append_async(const std::vector<uint8_t>& bytes) {
        return append_async(bytes.data(), bytes.size());
    }

    // Block until every record with seq <= `seq` is fsynced and listeners ran.
    // Throws if the log entered a fatal I/O state.
    void wait_durable(uint64_t seq);

    // Run `fn` on the single writer thread at a queue boundary: every append
    // enqueued before this boundary is durable and its listener completed
    // before fn runs. Used to take an exactly-sequenced state snapshot.
    void boundary(std::function<void()> fn);

    // Force a segment rotation at the current batch boundary. Returns the
    // sealed segment (the previously active file). The new active segment is
    // created immediately and subsequent writes go to it.
    SegmentRef rotate();

    // Atomically move every sealed hot segment (segments/seg-*.log except the
    // current active file) into archive/arc-<base>-<last>.log, fsyncing
    // directories and rebuilding manifest.bin. Safe to call concurrently with
    // append(); never moves the active file. Returns number of files moved.
    size_t archive_sealed();

    // Delete archive files whose last valid sequence is <= seq. Used after a
    // snapshot covering that prefix has been durably written. Returns count.
    size_t prune_archive_before(uint64_t seq);

    // Persist an opaque snapshot blob anchored at `seq`
    // (snapshots/snap-<seq>.snap via tmp+rename+dir-fsync).
    void write_snapshot(uint64_t seq, const std::vector<uint8_t>& blob);
    std::optional<SnapshotInfo> latest_snapshot() const;

    // Ordered, de-duplicated replay of valid records with seq >= from_seq.
    // Files are opened and read by fd; concurrent archival renames/unlinks are
    // tolerated (a shared archive lock keeps a replay's file set stable).
    // Return value is the number of records delivered. `fn` may return false
    // to stop early.
    uint64_t replay(uint64_t from_seq, const ReplayFn& fn) const;
    uint64_t replay_all(const ReplayFn& fn) const { return replay(1, fn); }

    // Highest sequence number known to be durable (advances per batch).
    uint64_t durable_seq() const;
    // Sequence the next append will receive (recovery-derived high water + 1).
    uint64_t next_seq() const;

    std::string root() const;
    std::string segments_dir() const;
    std::string archive_dir() const;
    std::string snapshot_dir() const;
    // Path of the active segment currently receiving writes.
    std::string active_segment_path() const;

    const RecoveryStats& recovery_stats() const;
    RuntimeStats runtime_stats() const;

    // Rewrite manifest.bin from the on-disk scan (also done automatically
    // after recovery and archival).
    void rebuild_manifest();

    // Flush + stop the writer thread and close all fds. Idempotent.
    void close();

private:
    struct Impl;
    explicit TxnLog(std::unique_ptr<Impl> impl);
    std::unique_ptr<Impl> impl_;
};

} // namespace txnlog
