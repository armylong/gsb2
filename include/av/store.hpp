#pragma once

#include <atomic>
#include <cstdint>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

#include "av/blob_store.hpp"
#include "av/codec.hpp"
#include "av/pin.hpp"
#include "av/types.hpp"
#include "av/wal.hpp"

namespace av {

class Store;

// One consistent reader view: the Manifest is immutable and shared, and the
// Pin keeps that release (and every blob it references) alive against GC.
// Point lookup, prefix pagination and content reads all go through the same
// Snapshot, so a reader can never mix two releases.
class Snapshot {
public:
  Snapshot(std::shared_ptr<Store> store, std::shared_ptr<const Manifest> manifest,
           std::shared_ptr<Pin> pin);

  uint64_t releaseId() const { return manifest_->id; }
  const Manifest& manifest() const { return *manifest_; }
  const std::shared_ptr<const Manifest>& manifestPtr() const { return manifest_; }

  std::optional<Entry> lookup(const std::string& name) const;
  Page listPrefix(std::string_view prefix, const std::string& cursor, size_t limit) const;

  // Bytes of the entry named `name` in THIS release. Throws NotFound if absent.
  std::string readContent(const std::string& name) const;
  std::unique_ptr<BlobReader> openContent(const std::string& name) const;

  void touchPin() const { pin_->touch(); }

private:
  std::shared_ptr<Store> store_;
  std::shared_ptr<const Manifest> manifest_;
  std::shared_ptr<Pin> pin_;
};

// The version repository root. All paths live under `root`:
//   wal/wal.log            checksummed commit log (checkpointed/bounded)
//   releases/<id>.manifest  immutable per-release snapshot + change set
//   blobs/<ab>/<sha>.blob  content-addressed immutable bytes
//   pins/<pid-...>.pin     reader leases for GC roots
//   locks/write.lock       flock serializing publish/GC/recovery across processes
class Store : public std::enable_shared_from_this<Store> {
public:
  // Open (and recover) a repository. Creates the directory layout if missing.
  // Recovery holds the cross-process write lock briefly: replays the WAL,
  // truncates a torn tail, and removes crash leftovers.
  static std::shared_ptr<Store> open(const std::string& root);

  const std::string& root() const { return root_; }
  uint64_t headId() const { return headId_.load(std::memory_order_acquire); }

  // Atomically publish one batch. Either the whole batch becomes the new head
  // or nothing is committed (an invalid batch throws before any state change).
  uint64_t publish(const std::vector<Op>& ops);

  // Consistent snapshots. headSnapshot() pins the current head; snapshot(id)
  // pins an arbitrary committed release for as long as the Snapshot lives.
  std::shared_ptr<Snapshot> headSnapshot();
  std::shared_ptr<Snapshot> snapshot(uint64_t releaseId);

  // Load a manifest without registering a pin (short-lived operations).
  std::shared_ptr<const Manifest> loadManifest(uint64_t id) const;
  std::vector<uint64_t> listReleaseIds() const;

  // Reclaim unreachable releases/blobs. Honors head, the newest keepRecent
  // releases and all live pins. Safe to call from a background thread.
  GcReport gc(const GcOptions& opts);

  DiskUsage usage() const;

  // Full on-disk integrity sweep: every existing release manifest decodes and
  // every referenced blob exists with matching SHA-256. Appends human-readable
  // problems to `errors`; returns true iff clean. If checkedReleases is non-null
  // it receives the number of manifest files actually scanned.
  bool checkIntegrity(std::vector<std::string>* errors,
                      uint64_t* checkedReleases = nullptr);

  // Exposed for the verification harness.
  std::string manifestPathFor(uint64_t id) const { return releasePath(root_, id); }
  BlobStore& blobs() { return *blobs_; }

private:
  explicit Store(std::string root);

  void recoverUnderLock();
  std::shared_ptr<Snapshot> makeSnapshotLocked(uint64_t id);

  std::string root_;
  std::string lockPath_;
  std::unique_ptr<Wal> wal_;
  std::unique_ptr<BlobStore> blobs_;

  std::mutex mu_;  // serializes publish / gc / pin registration in-process
  std::atomic<uint64_t> headId_{0};
};

}  // namespace av
