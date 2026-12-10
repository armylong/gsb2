// Public API implementation: thin, locked wrappers over Store::Impl.
#include "impl.h"

#include <algorithm>
#include <cstdio>

namespace calibdb {
void (*g_wal_fault_hook)(void) = nullptr;
void (*g_checkpoint_fault_hook)(void) = nullptr;

Store::Store(std::unique_ptr<Impl> impl) : impl_(std::move(impl)) {}

Store::~Store() {
  try {
    close();
  } catch (...) {
  }
}

std::unique_ptr<Store> Store::open(const std::string& dir,
                                   const Options& options) {
  auto impl = std::make_unique<Impl>();
  impl->dir = dir;
  impl->opts = options;
  try {
    impl->open();
  } catch (...) {
    impl->closed = true;
    throw;
  }
  return std::unique_ptr<Store>(new Store(std::move(impl)));
}

void Store::Impl::ensure_valid_snapshot(u64 seq) const {
  if (seq > head) {
    throw Error("snapshot sequence " + std::to_string(seq) +
                " is ahead of head " + std::to_string(head));
  }
}

Snapshot Store::Impl::snapshot_of(u64 report_id) const {
  if (report_id == kHeadReport) return Snapshot{head};
  auto it = reports.find(report_id);
  if (it == reports.end()) {
    throw Error("unknown report id " + std::to_string(report_id));
  }
  return Snapshot{it->second.seq};
}

u64 Store::Impl::record_count_locked() const {
  u64 n = 0;
  for (const auto& [dev, data] : devices) {
    (void)dev;
    n += data.versions.size();
  }
  return n;
}

void Store::close() {
  std::lock_guard<std::mutex> lk(impl_->mu);
  impl_->close_locked();
}

void Store::Impl::close_locked() {
  if (closed) return;
  closed = true;
  if (log) {
    log->close();
    log.reset();
  }
  lock.release();
}

// ---- reports --------------------------------------------------------------

u64 Store::Impl::pin_report_locked(u64 report_id) {
  if (report_id == 0) throw Error("report id must be non-zero");
  auto it = reports.find(report_id);
  if (it != reports.end()) return it->second.seq;
  internal::ReportPin pin;
  pin.seq = head;
  pin.generation = report_generation + 1;

  // Evict the oldest pin when over the cap.  Durability first: retire entry,
  // then forget the pin; a crash between the two keeps the pin, which is the
  // safe direction.  Queries by a retired id fail cleanly afterward.
  if (opts.max_reports != 0 && reports.size() + 1 > opts.max_reports) {
    auto oldest = reports.begin();
    for (auto i = reports.begin(); i != reports.end(); ++i) {
      if (i->second.generation < oldest->second.generation) oldest = i;
    }
    u64 victim = oldest->first;
    append_wal_retire(victim);
    reports.erase(victim);
  }

  append_wal_pin(report_id, pin.seq, pin.generation);
  report_generation = pin.generation;
  reports[report_id] = pin;
  return pin.seq;
}

u64 Store::pin_report(u64 report_id) {
  std::lock_guard<std::mutex> lk(impl_->mu);
  impl_->ensure_open();
  return impl_->pin_report_locked(report_id);
}

bool Store::has_report(u64 report_id) const {
  std::lock_guard<std::mutex> lk(impl_->mu);
  return impl_->reports.count(report_id) != 0;
}

std::vector<u64> Store::report_ids() const {
  std::lock_guard<std::mutex> lk(impl_->mu);
  std::vector<u64> out;
  out.reserve(impl_->reports.size());
  for (const auto& [id, pin] : impl_->reports) {
    (void)pin;
    out.push_back(id);
  }
  return out;
}

void Store::retire_report(u64 report_id) {
  std::lock_guard<std::mutex> lk(impl_->mu);
  impl_->ensure_open();
  if (!impl_->reports.count(report_id)) return;
  impl_->append_wal_retire(report_id);
  impl_->reports.erase(report_id);
}

Snapshot Store::head() const {
  std::lock_guard<std::mutex> lk(impl_->mu);
  return Snapshot{impl_->head};
}

Snapshot Store::report_snapshot(u64 report_id) const {
  std::lock_guard<std::mutex> lk(impl_->mu);
  return impl_->snapshot_of(report_id);
}

u64 Store::report_seq(u64 report_id) const {
  std::lock_guard<std::mutex> lk(impl_->mu);
  return impl_->snapshot_of(report_id).seq;
}

u64 Store::head_seq() const {
  std::lock_guard<std::mutex> lk(impl_->mu);
  return impl_->head;
}

u64 Store::batch_count() const {
  std::lock_guard<std::mutex> lk(impl_->mu);
  return impl_->batches.size();
}

u64 Store::record_count() const {
  std::lock_guard<std::mutex> lk(impl_->mu);
  return impl_->record_count_locked();
}

// ---- queries --------------------------------------------------------------

std::optional<Hit> Store::point(Snapshot at, u32 device, i64 t) const {
  std::lock_guard<std::mutex> lk(impl_->mu);
  impl_->ensure_valid_snapshot(at.seq);
  return impl_->point_internal(device, t, at.seq);
}

std::optional<Hit> Store::record_at(Snapshot at, u64 record_id) const {
  std::lock_guard<std::mutex> lk(impl_->mu);
  impl_->ensure_valid_snapshot(at.seq);
  u64 loc = 0;
  if (!impl_->record_locations.get(record_id, loc)) return std::nullopt;
  u32 ver = location_version(loc);
  if (ver == internal::kNoVersion) return std::nullopt;
  u32 device = location_device(loc);
  auto it = impl_->devices.find(device);
  if (it == impl_->devices.end() || ver >= it->second.versions.size()) {
    return std::nullopt;
  }
  const internal::Version& v = it->second.versions[ver];
  if (!v.live_at(at.seq)) return std::nullopt;
  return Hit{v.id, device, v.vt_start, v.vt_end, v.txn_time};
}

std::vector<Segment> Store::range(Snapshot at, u32 device, i64 from, i64 to,
                                  bool include_gaps) const {
  std::vector<Segment> out;
  range_each(
      at, device, from, to,
      [&](const Segment& s) {
        out.push_back(s);
        return true;
      },
      include_gaps);
  return out;
}

void Store::range_each(Snapshot at, u32 device, i64 from, i64 to,
                       const std::function<bool(const Segment&)>& visit,
                       bool include_gaps) const {
  std::lock_guard<std::mutex> lk(impl_->mu);
  impl_->ensure_valid_snapshot(at.seq);
  if (from >= to) return;
  bool any = false;
  impl_->range_each_internal(device, from, to, at.seq, visit, include_gaps, any);
  (void)any;
}

// ---- checkpoint -----------------------------------------------------------

void Store::checkpoint() {
  std::lock_guard<std::mutex> lk(impl_->mu);
  impl_->ensure_open();
  impl_->write_checkpoint_locked();
}

ApplyOutcome Store::apply_batch(const Batch& batch) {
  return impl_->apply(batch);
}

}  // namespace calibdb
