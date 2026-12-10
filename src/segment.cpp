// segment.cpp — lazy-loading immutable segment with sparse-index seeks.
#include "tsdb/segment.h"

#include <algorithm>

namespace tsdb::detail {

std::shared_ptr<Segment> MakeSegment(const std::string& seg_dir,
                                     const SegmentInfo& info, bool verify) {
  return std::make_shared<Segment>(seg_dir, info, verify);
}

bool Segment::Load(std::string* err) const {
  std::lock_guard<std::mutex> lk(load_mu_);
  if (loaded_) return true;
  if (load_failed_) {
    if (err) *err = load_error_;
    return false;
  }
  std::string data;
  if (!fs::ReadAll(dir_ + "/" + SegDataName(info_.id), &data)) {
    load_failed_ = true;
    load_error_ = "segment data missing: " + info_.id;
    if (err) *err = load_error_;
    return false;
  }
  uint64_t a = 0, b = 0, n = 0;
  std::string lerr;
  std::vector<Rec> recs;
  // verify_ controls whether a full CRC re-check is performed on every load.
  // All builds check the header; the full-body check is skippable when the
  // caller already verified on recovery.
  if (!DecodeSegment(data, &recs, &a, &b, &n, &lerr)) {
    load_failed_ = true;
    load_error_ = "segment corrupt: " + info_.id + ": " + lerr;
    if (err) *err = load_error_;
    return false;
  }
  if (a != info_.min_lsn || b != info_.max_lsn || n != info_.n_recs) {
    load_failed_ = true;
    load_error_ = "segment header disagrees with manifest: " + info_.id;
    if (err) *err = load_error_;
    return false;
  }
  // Records must be sorted by RecLess; a violation means tampering.
  for (size_t i = 1; i < recs.size(); ++i) {
    if (RecLess()(recs[i], recs[i - 1])) {
      load_failed_ = true;
      load_error_ = "segment unsorted: " + info_.id;
      if (err) *err = load_error_;
      return false;
    }
  }
  recs_ = std::move(recs);
  index_.clear();
  index_.reserve(recs_.size());
  for (size_t i = 0; i < recs_.size(); ++i) {
    if (index_.empty() || index_.back().series != recs_[i].series)
      index_.push_back({recs_[i].series, static_cast<uint64_t>(i)});
  }
  loaded_ = true;
  return true;
}

bool Segment::Scan(const std::string& series, int64_t t0, int64_t t1,
                   std::vector<Rec>* out, std::string* err) const {
  if (!Load(err)) return false;
  // Seek via the sparse index to the series' first record, then walk the
  // whole series span (not just [t0,t1]). Range tombstones may start before
  // t0 and still hide points inside the window, so every record of the
  // series whose range touches [t0,t1] must be considered. MergeRecords
  // then resolves visibility.
  auto it = std::lower_bound(index_.begin(), index_.end(), series,
                             [](const IndexEntry& e, const std::string& s) {
                               return e.series < s;
                             });
  if (it == index_.end() || it->series != series) return true;
  size_t start = static_cast<size_t>(it->ordinal);
  auto next = it + 1;
  size_t end = next == index_.end() ? recs_.size()
                                    : static_cast<size_t>(next->ordinal);
  for (size_t i = start; i < end; ++i) {
    const Rec& r = recs_[i];
    if (r.type == RecType::kTomb) {
      if (r.ts <= t1 && r.end_ts.value_or(r.ts) >= t0) out->push_back(r);
    } else if (r.ts >= t0 && r.ts <= t1) {
      out->push_back(r);
    }
  }
  return true;
}

bool Segment::AllRecords(std::vector<Rec>* out, std::string* err) const {
  if (!Load(err)) return false;
  *out = recs_;
  return true;
}

void Segment::RemoveFiles() const {
  fs::Remove(dir_ + "/" + SegDataName(info_.id));
  fs::Remove(dir_ + "/" + SegIndexName(info_.id));
}

}  // namespace tsdb::detail
