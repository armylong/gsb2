// segment.h — immutable on-disk segment, loaded on demand.
#pragma once

#include "tsdb/internal.h"

#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

namespace tsdb::detail {

// A segment owns immutable files (<id>.sst and <id>.idx). Its records are
// loaded lazily under an internal mutex; concurrent range scans share the
// loaded vector. Its files are unlinked only after the manifest no longer
// references them, so a shared_ptr held by a reader keeps the data valid.
class Segment {
 public:
  Segment(std::string seg_dir, SegmentInfo info, bool verify)
      : dir_(std::move(seg_dir)), info_(std::move(info)), verify_(verify) {
    (void)verify_;
  }

  const SegmentInfo& info() const { return info_; }
  std::string id() const { return info_.id; }
  int level() const { return info_.level; }

  // Loads the data file if not loaded yet. Returns false on corruption
  // (CRC failure at rest), in which case the segment must be treated as gone.
  bool Load(std::string* err) const;

  // Appends records of `series` whose ts is in [t0, t1]. Tombstones are
  // included when their range may intersect the window.
  bool Scan(const std::string& series, int64_t t0, int64_t t1,
            std::vector<Rec>* out, std::string* err) const;

  // Returns every record (copy) for compaction.
  bool AllRecords(std::vector<Rec>* out, std::string* err) const;

  // Unlinks both files (after manifest detach).
  void RemoveFiles() const;

 private:
  std::string dir_;
  SegmentInfo info_;
  bool verify_;
  mutable std::mutex load_mu_;
  mutable bool loaded_ = false;
  mutable bool load_failed_ = false;
  mutable std::vector<Rec> recs_;
  mutable std::vector<IndexEntry> index_;  // series -> first record ordinal
  mutable std::string load_error_;
};

std::shared_ptr<Segment> MakeSegment(const std::string& seg_dir,
                                     const SegmentInfo& info, bool verify);

}  // namespace tsdb::detail
