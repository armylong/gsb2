#include "av/store.hpp"

#include <algorithm>
#include <set>
#include <string_view>

#include "av/fsutil.hpp"
#include "av/sha256.hpp"

namespace av {

namespace {
constexpr uint64_t kWalCheckpointBytes = 256ull * 1024;
}  // namespace

// ---------- Snapshot ----------

Snapshot::Snapshot(std::shared_ptr<Store> store,
                   std::shared_ptr<const Manifest> manifest,
                   std::shared_ptr<Pin> pin)
    : store_(std::move(store)), manifest_(std::move(manifest)), pin_(std::move(pin)) {}

std::optional<Entry> Snapshot::lookup(const std::string& name) const {
  const Entry* e = manifest_->find(name);
  if (!e) return std::nullopt;
  return *e;
}

Page Snapshot::listPrefix(std::string_view prefix, const std::string& cursor,
                          size_t limit) const {
  return manifest_->prefixPage(prefix, cursor, limit);
}

std::string Snapshot::readContent(const std::string& name) const {
  const Entry* e = manifest_->find(name);
  if (!e) throw Error(ErrCode::NotFound, "asset not in release " +
                                              std::to_string(manifest_->id) + ": " + name);
  return store_->blobs().readAll(e->blob);
}

std::unique_ptr<BlobReader> Snapshot::openContent(const std::string& name) const {
  const Entry* e = manifest_->find(name);
  if (!e) throw Error(ErrCode::NotFound, "asset not in release " +
                                              std::to_string(manifest_->id) + ": " + name);
  return store_->blobs().open(e->blob);
}

// ---------- Store ----------

Store::Store(std::string root) : root_(std::move(root)) {
  fs::mkdirs(root_);
  fs::mkdirs(fs::join(root_, "wal"));
  fs::mkdirs(fs::join(root_, "releases"));
  fs::mkdirs(fs::join(root_, "blobs"));
  fs::mkdirs(fs::join(root_, "pins"));
  fs::mkdirs(fs::join(root_, "locks"));
  lockPath_ = fs::join(root_, "locks/write.lock");
  wal_ = std::make_unique<Wal>(fs::join(root_, "wal/wal.log"));
  blobs_ = std::make_unique<BlobStore>(fs::join(root_, "blobs"));
}

std::shared_ptr<Store> Store::open(const std::string& root) {
  auto store = std::shared_ptr<Store>(new Store(root));
  {
    fs::FileLock lk(store->lockPath_, /*exclusive=*/true);
    store->recoverUnderLock();
  }
  return store;
}

void Store::recoverUnderLock() {
  std::optional<Wal::Record> head = wal_->recover();
  uint64_t h = head ? head->id : 0;

  // Remove staging/temp files left by a process that died mid-transaction.
  fs::sweepTempFiles(root_);

  // A manifest with id > committed head can only be an orphan from a publish
  // that renamed its manifest but never durable-committed its WAL frame.
  for (const std::string& name : fs::listNames(fs::join(root_, "releases"))) {
    uint64_t id = parseReleaseFileName(name);
    if (id != 0 && id > h) {
      fs::removeFile(fs::join(fs::join(root_, "releases"), name));
    }
  }

  headId_.store(h, std::memory_order_release);
}

uint64_t Store::publish(const std::vector<Op>& ops) {
  if (ops.empty()) throw Error(ErrCode::Invalid, "publish batch is empty");

  std::lock_guard<std::mutex> g(mu_);
  fs::FileLock lk(lockPath_, true);

  // Replay under the lock so a concurrent process's commit is visible and a
  // torn tail from a crashed writer is truncated before we append.
  std::optional<Wal::Record> headRec = wal_->recover();
  uint64_t parentId = headRec ? headRec->id : headId_.load(std::memory_order_acquire);

  std::shared_ptr<const Manifest> parent;
  if (parentId != 0) {
    parent = loadManifest(parentId);
  } else {
    parent = std::make_shared<Manifest>();
  }

  const uint64_t newId = parentId + 1;
  const uint64_t ts = nowMillis();

  // Pure validation + application + content hashing: throws before any mutation.
  std::shared_ptr<Manifest> m = buildRelease(*parent, ops, newId, ts);

  // Stage all new bytes (content-addressed, atomic per blob).
  std::set<std::string> touchedShards;
  for (const Op& op : m->ops) {
    if (op.type == OpType::Put) {
      blobs_->put(op.content);
      touchedShards.insert(BlobStore::shardOf(op.blob));
    }
  }
  for (const std::string& shard : touchedShards) {
    fs::fsyncDir(fs::join(fs::join(root_, "blobs"), shard));
  }
  crash::maybe("after_blob");

  // Immutable snapshot manifest becomes visible as a file first.
  const std::string mp = manifestPathFor(newId);
  fs::writeFileAtomic(mp, m->encode());
  crash::maybe("after_manifest");

  // Commit point: the durable WAL frame. Only after this returns is the release
  // confirmed and visible to recovery on reopen.
  wal_->appendCommit(*m);
  crash::maybe("after_wal");

  headId_.store(newId, std::memory_order_release);

  if (wal_->sizeBytes() > kWalCheckpointBytes) {
    Wal::Record rec;
    rec.type = Wal::kCheckpoint;
    rec.id = m->id;
    rec.parentId = m->parentId;
    rec.createdAtMs = m->createdAtMs;
    rec.opCount = static_cast<uint32_t>(m->ops.size());
    rec.manifestFile = releaseFileName(m->id);
    wal_->writeCheckpoint(rec);
    crash::maybe("after_compact");
  }

  return newId;
}

std::shared_ptr<const Manifest> Store::loadManifest(uint64_t id) const {
  std::string bytes = fs::readFile(manifestPathFor(id));
  return Manifest::decode(bytes);
}

std::vector<uint64_t> Store::listReleaseIds() const {
  std::vector<uint64_t> ids;
  for (const std::string& name : fs::listNames(fs::join(root_, "releases"))) {
    uint64_t id = parseReleaseFileName(name);
    if (id != 0) ids.push_back(id);
  }
  std::sort(ids.begin(), ids.end());
  return ids;
}

std::shared_ptr<Snapshot> Store::headSnapshot() {
  std::lock_guard<std::mutex> g(mu_);
  fs::FileLock lk(lockPath_, true);
  uint64_t id = headId_.load(std::memory_order_acquire);
  if (id == 0) throw Error(ErrCode::NotFound, "repository has no committed release");
  return makeSnapshotLocked(id);
}

std::shared_ptr<Snapshot> Store::snapshot(uint64_t id) {
  std::lock_guard<std::mutex> g(mu_);
  // Hold the cross-process write lock while validating the manifest and
  // creating the pin: GC (same lock) can then neither delete the release nor
  // miss the freshly-created pin.
  fs::FileLock lk(lockPath_, true);
  return makeSnapshotLocked(id);
}

std::shared_ptr<Snapshot> Store::makeSnapshotLocked(uint64_t id) {
  std::shared_ptr<const Manifest> m = loadManifest(id);
  auto pin = std::make_shared<Pin>(fs::join(root_, "pins"), id);
  return std::make_shared<Snapshot>(shared_from_this(), std::move(m), std::move(pin));
}

GcReport Store::gc(const GcOptions& opts) {
  std::lock_guard<std::mutex> g(mu_);
  fs::FileLock lk(lockPath_, true);

  GcReport rep;
  rep.diskBeforeAllocated = fs::walkUsage(root_).allocatedBytes;

  std::optional<Wal::Record> headRec = wal_->recover();
  uint64_t head = headRec ? headRec->id : headId_.load(std::memory_order_acquire);
  rep.headId = head;
  if (head == 0) {
    rep.diskAfterAllocated = rep.diskBeforeAllocated;
    return rep;
  }
  headId_.store(head, std::memory_order_release);

  uint64_t stalePins = 0;
  std::vector<uint64_t> pinned =
      Pin::livePinnedReleases(fs::join(root_, "pins"), opts.pinTtlMs, &stalePins);
  rep.stalePinsRemoved = stalePins;

  std::set<uint64_t> rootIds;
  rootIds.insert(head);
  uint64_t windowStart = opts.keepRecent >= head ? 1 : head - opts.keepRecent + 1;
  for (uint64_t id = windowStart; id <= head; ++id) rootIds.insert(id);
  for (uint64_t p : pinned) {
    if (p >= 1 && p <= head) rootIds.insert(p);
  }

  // Resolve roots to the exact set of blobs they reference (union).
  std::set<BlobId> reachable;
  std::vector<uint64_t> retained;
  const std::string releasesDir = fs::join(root_, "releases");
  for (uint64_t id : rootIds) {
    if (!fs::exists(releasePath(root_, id))) continue;
    std::shared_ptr<const Manifest> m;
    try {
      m = Manifest::decode(fs::readFile(releasePath(root_, id)));
    } catch (const Error&) {
      continue;  // corrupt root: leave it for checkIntegrity to report
    }
    retained.push_back(id);
    for (const Entry& e : m->entries) reachable.insert(e.blob);
  }
  std::sort(retained.begin(), retained.end());
  rep.retainedReleases = retained;

  for (const BlobId& b : reachable) {
    std::string bp = blobs_->pathFor(b);
    rep.retainedContentLogical += fs::fileLogicalSize(bp);
    rep.retainedContentAllocated += fs::fileAllocatedSize(bp);
  }

  // Crash leftovers anywhere in the tree.
  rep.tempFilesRemoved += fs::sweepTempFiles(root_);

  // Sweep manifests not in the retained root set.
  std::set<uint64_t> retainedSet(retained.begin(), retained.end());
  for (const std::string& name : fs::listNames(releasesDir)) {
    uint64_t id = parseReleaseFileName(name);
    if (id == 0) continue;  // non-manifest file
    if (retainedSet.count(id)) continue;
    std::string p = fs::join(releasesDir, name);
    rep.manifestsRemoved++;
    rep.bytesFreedLogical += fs::fileLogicalSize(p);
    rep.bytesFreedAllocated += fs::fileAllocatedSize(p);
    fs::removeFile(p);
  }
  fs::fsyncDir(releasesDir);

  // Sweep unreachable / staging blobs.
  blobs_->sweep(reachable, rep);

  rep.diskAfterAllocated = fs::walkUsage(root_).allocatedBytes;
  return rep;
}

DiskUsage Store::usage() const {
  return fs::walkUsage(root_);
}

bool Store::checkIntegrity(std::vector<std::string>* errors, uint64_t* checkedReleases) {
  // Shared lock: block while a publish/GC is mutating, and give a stable view.
  fs::FileLock lk(lockPath_, /*exclusive=*/false);

  bool ok = true;
  uint64_t h = headId_.load(std::memory_order_acquire);
  uint64_t checked = 0;

  // Only manifests still present are in scope: GC may legitimately have
  // reclaimed older releases outside the retention/pin set. The head manifest
  // must always exist (head is a permanent GC root).
  if (h != 0 && !fs::exists(releasePath(root_, h))) {
    ok = false;
    if (errors) errors->push_back("head release " + std::to_string(h) + ": manifest missing");
  }

  for (uint64_t id : listReleaseIds()) {
    std::string mp = releasePath(root_, id);
    if (!fs::exists(mp)) {
      ok = false;
      if (errors) errors->push_back("release " + std::to_string(id) + ": manifest missing");
      continue;
    }
    std::shared_ptr<const Manifest> m;
    try {
      m = Manifest::decode(fs::readFile(mp));
    } catch (const Error& e) {
      ok = false;
      if (errors) errors->push_back("release " + std::to_string(id) + ": " + e.what());
      continue;
    }
    if (m->id != id) {
      ok = false;
      if (errors) errors->push_back("release file id mismatch: name says " + std::to_string(m->id));
    }
    ++checked;
    for (const Entry& e : m->entries) {
      std::string bp = blobs_->pathFor(e.blob);
      if (!fs::exists(bp)) {
        ok = false;
        if (errors)
          errors->push_back("release " + std::to_string(id) + " asset " + e.name +
                            ": blob " + e.blob + " missing");
        continue;
      }
      uint64_t actualSize = fs::fileLogicalSize(bp);
      if (actualSize != e.size) {
        ok = false;
        if (errors)
          errors->push_back("release " + std::to_string(id) + " asset " + e.name +
                            ": size " + std::to_string(actualSize) +
                            " != manifest " + std::to_string(e.size));
      }
      std::string actualHash;
      try {
        actualHash = Sha256::fileHex(bp);
      } catch (const Error& e) {
        ok = false;
        if (errors) errors->push_back("hash failed for " + bp + ": " + e.what());
        continue;
      }
      if (actualHash != e.blob) {
        ok = false;
        if (errors)
          errors->push_back("release " + std::to_string(id) + " asset " + e.name +
                            ": blob hash mismatch");
      }
    }
  }
  if (checkedReleases) *checkedReleases = checked;
  return ok;
}

}  // namespace av
