#include "engine_internal.h"

#include <unistd.h>

#include <cstdio>

namespace lathebatch {

StoreError::StoreError(ErrorCode code, std::string message)
    : std::runtime_error(std::move(message)), code_(code) {}

Snapshot::~Snapshot() = default;

namespace detail {
SnapshotPin::~SnapshotPin() {
  if (counter) counter->fetch_sub(1);
}

std::string segments_dir(const std::string& dir) { return join_path(dir, kSegmentsDir); }

std::string segment_filename(uint64_t id) {
  char buf[64];
  std::snprintf(buf, sizeof(buf), "seg-%06llu.sst", (unsigned long long)id);
  return buf;
}

std::string segment_path(const std::string& dir, uint64_t id) {
  return join_path(segments_dir(dir), segment_filename(id));
}

std::string segment_tmp_path(const std::string& dir, uint64_t id) {
  return segment_path(dir, id) + ".tmp";
}

std::shared_ptr<SegmentHandle> SegmentHandle::open(uint64_t id, const std::string& path) {
  auto h = std::make_shared<SegmentHandle>();
  h->id = id;
  h->path = path;
  SegmentReader reader(path);
  h->entries = reader.entries();
  h->pos.reserve(h->entries.size() * 2);
  for (size_t i = 0; i < h->entries.size(); ++i) {
    h->entries[i].segment_id = id;
    h->pos[h->entries[i].key] = i;
  }
  struct stat st {};
  if (::stat(path.c_str(), &st) == 0) h->bytes = uint64_t(st.st_size);
  return h;
}

const IndexEntry* SegmentHandle::find(const std::string& key) const {
  auto it = pos.find(key);
  if (it == pos.end()) return nullptr;
  return &entries[it->second];
}

std::vector<uint8_t> SegmentHandle::read_envelope(const IndexEntry& e) const {
  return read_entry_envelope(path, e);
}

std::vector<Record> SegmentHandle::scan_records() const {
  return scan_segment_records(path, entries);
}

const IndexEntry* Version::lookup(const std::string& key) const {
  auto it = index.find(key);
  return it == index.end() ? nullptr : it->second;
}

std::vector<uint8_t> Version::read_envelope(const IndexEntry& e) const {
  for (const auto& seg : segments) {
    if (seg->id == e.segment_id) return seg->read_envelope(e);
  }
  // 兜底：按任意段读取（索引项来自某一段）。
  if (!segments.empty()) return segments.front()->read_envelope(e);
  throw StoreError(ErrorCode::Corruption, "快照段集为空，无法读取记录");
}

std::shared_ptr<Version> build_version(const ManifestData& manifest, const std::string& dir) {
  auto v = std::make_shared<Version>();
  for (const SegmentInfo& si : manifest.segments) {
    std::string path = join_path(dir, si.file);
    v->segments.push_back(SegmentHandle::open(si.id, path));
  }
  for (auto& seg : v->segments) {
    for (IndexEntry& e : seg->entries) v->index[e.key] = &e;
  }
  return v;
}

bool read_envelope_through(const Store::Impl& impl, const std::shared_ptr<Version>& version,
                           const std::string& key, std::vector<uint8_t>& out) {
  {
    std::shared_lock<std::shared_mutex> lk(impl.catalog_mu);
    auto mit = impl.mem.find(key);
    if (mit != impl.mem.end()) {
      out = mit->second;
      return true;
    }
  }
  // 优先读调用方给定的版本集（快照钉住的旧段）。
  if (version) {
    if (const IndexEntry* e = version->lookup(key)) {
      out = version->read_envelope(*e);
      return true;
    }
  }
  // 快照缺该键（如记录在快照之后才落段）时，锁内拷贝当前版本再前向回退；
  // 局部 shared_ptr 保证读取期间段集与文件引用稳定。
  std::shared_ptr<Version> cur;
  {
    std::shared_lock<std::shared_mutex> lk(impl.catalog_mu);
    cur = impl.version;
  }
  if (cur && cur != version) {
    if (const IndexEntry* e = cur->lookup(key)) {
      out = cur->read_envelope(*e);
      return true;
    }
  }
  return false;
}

}  // namespace detail

Store::Impl::Impl(Options options) : opts(std::move(options)), dir(opts.dir) {}

void Store::Impl::open_wal() {
  wal = std::make_unique<detail::WalWriter>(detail::join_path(dir, detail::kWalFile),
                                            opts.fsync_wal);
}

std::unique_ptr<Store> Store::open(const Options& options) {
  if (options.dir.empty()) throw StoreError(ErrorCode::InvalidArgument, "Options.dir 为空");
  auto impl = std::make_unique<Impl>(options);
  impl->recover();
  return std::unique_ptr<Store>(new Store(std::move(impl)));
}

std::unique_ptr<Store> Store::open(const std::string& dir) {
  Options opts;
  opts.dir = dir;
  return open(opts);
}

Store::Store(std::unique_ptr<Impl> impl) : impl_(std::move(impl)) {}

Store::~Store() = default;

const std::string& Store::dir() const { return impl_->dir; }

void Store::sync() {
  impl_->wal->sync();
  detail::fsync_dir(impl_->dir);
}

void Store::flush() {
  std::lock_guard<std::mutex> lk(impl_->commit_mu);
  impl_->flush_locked();
}

void Store::compact() {
  std::lock_guard<std::mutex> lk(impl_->commit_mu);
  impl_->compact_locked();
}

StoreStats Store::stats() const { return impl_->stats(); }

VerifyResult Store::verify_integrity() const { return impl_->verify(); }

}  // namespace lathebatch
