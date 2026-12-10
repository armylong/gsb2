// Internal data model and in-memory indexes.
//
// A Version is one immutable calibration interval as it entered the store.
// Its transaction-time bounds are physical sequence numbers (commit positions):
//   live at snapshot S  <=>  create_seq <= S < retire_seq
// with retire_seq == kNoEnd while the record is not superseded/revoked.
//
// Invariant (validated on every batch, and preserved by replay/checkpoint):
// for one device, at any snapshot the live intervals are pairwise disjoint
// half-open ranges.  This makes point and range ownership unique.
#pragma once

#include "calibdb/calibdb.h"

#include <cstddef>
#include <functional>
#include <vector>

namespace calibdb::internal {

constexpr u64 kNoEnd = ~u64{0};
constexpr u32 kNoVersion = ~u32{0};
constexpr std::size_t kLiveBlockCap = 256;

struct Version {
  u64 id = 0;
  i64 vt_start = 0;
  i64 vt_end = 0;
  i64 txn_time = 0;
  u64 create_seq = 0;
  u64 retire_seq = kNoEnd;

  bool live_at(u64 s) const { return create_seq <= s && s < retire_seq; }
  bool covers(i64 t) const { return vt_start <= t && t < vt_end; }
};

// Blocks partition the live-at-head intervals of one device in ascending
// vt_start order.  Fixed-size blocks keep 1M entries at a few bytes each
// instead of a tree node per entry.  max_end is the largest vt_end in the
// block: backward scans stop as soon as max_end <= t, so a point lookup
// touches only blocks that can actually cover t.
struct LiveBlock {
  std::vector<u32> items;  // version indexes, ascending vt_start
  i64 max_start = 0;       // == vt_start of the last item (ascending)
  i64 max_end = 0;
};

struct LiveIndex {
  std::vector<LiveBlock> blocks;
  bool empty() const { return blocks.empty(); }
};

// Sorted view over all historical versions of a device, rebuilt lazily after
// writes.  prefix_max_end[k] is the maximum vt_end over order[0..k], letting
// point queries stop early once no earlier-starting version can cover t.
struct SortedIndex {
  std::vector<u32> order;
  std::vector<i64> prefix_max_end;
  bool dirty = true;
};

struct DeviceData {
  std::vector<Version> versions;
  LiveIndex live;
  SortedIndex sorted;
};

// Compact open-addressing map u64 -> u64; key 0 is the empty sentinel (all
// record and batch ids are required to be non-zero).
class U64Map {
 public:
  U64Map();
  U64Map(const U64Map&) = delete;
  U64Map& operator=(const U64Map&) = delete;

  bool get(u64 key, u64& value) const;
  void put(u64 key, u64 value);  // insert or overwrite
  std::size_t size() const { return size_; }
  void for_each(const std::function<void(u64, u64)>& fn) const;
  void clear_and_reserve(std::size_t n);

 private:
  void grow_to(std::size_t cap);
  std::vector<u64> keys_;
  std::vector<u64> vals_;
  std::size_t size_ = 0;
  std::size_t mask_ = 0;
};

// Applied-batch bookkeeping: original commit sequence + payload fingerprint.
// A resubmitted id is idempotent; a reused id with different content is
// rejected rather than silently overloaded.
struct BatchStamp {
  u64 seq = 0;
  u64 fingerprint = 0;
};

class BatchMap {
 public:
  BatchMap();
  bool get(u64 key, BatchStamp& out) const;
  void put(u64 key, BatchStamp stamp);
  std::size_t size() const { return size_; }
  void for_each(const std::function<void(u64, BatchStamp)>& fn) const;
  void clear_and_reserve(std::size_t n);

 private:
  void grow_to(std::size_t cap);
  std::vector<u64> keys_;
  std::vector<u64> seqs_;
  std::vector<u64> fps_;
  std::size_t size_ = 0;
  std::size_t mask_ = 0;
};

// Report registry entry.
struct ReportPin {
  u64 seq = 0;
  u64 generation = 0;  // insertion order, for max_reports eviction
};

// ---- live index (model.cpp) -------------------------------------------------
void live_insert(LiveIndex& li, const std::vector<Version>& v, u32 ver);
void live_erase(LiveIndex& li, const std::vector<Version>& v, u32 ver);
u32 live_point(const LiveIndex& li, const std::vector<Version>& v, i64 t);

// A live interval (other than skip_ver) intersecting [start, end), or
// kNoVersion.
u32 live_conflict(const LiveIndex& li, const std::vector<Version>& v, i64 start,
                  i64 end, u32 skip_ver);
// All live intervals intersecting [from, to).  O(log n + k) via the block
// index; the live set is disjoint so `from` is covered by at most one
// interval that started before it.
void live_range(const LiveIndex& li, const std::vector<Version>& v, i64 from,
                i64 to, std::vector<u32>& out);

template <typename Fn>
void live_for_each(const LiveIndex& li, const std::vector<Version>& v, Fn&& fn) {
  for (const LiveBlock& b : li.blocks) {
    for (u32 ver : b.items) fn(v[ver]);
  }
}

// ---- sorted historical index ----------------------------------------------
void sorted_rebuild(DeviceData& dev);
u32 sorted_point(const DeviceData& dev, i64 t, u64 snap);
// Historical equivalents: live-at-`snap` intervals intersecting [from,to).
void sorted_range(const DeviceData& dev, i64 from, i64 to, u64 snap,
                  std::vector<u32>& out);

}  // namespace calibdb::internal
