// Point and range queries, and report pinning, over a fixed snapshot.
#include "impl.h"

#include <algorithm>
#include <vector>

namespace calibdb {
namespace {

constexpr u32 kNoVer = internal::kNoVersion;

}  // namespace

void Store::Impl::ensure_sorted(internal::DeviceData& dev) const {
  if (dev.sorted.dirty) internal::sorted_rebuild(dev);
}

u32 Store::Impl::find_at(u32 device, i64 t, u64 snap) const {
  auto it = devices.find(device);
  if (it == devices.end()) return kNoVer;
  internal::DeviceData& dev = const_cast<internal::DeviceData&>(it->second);
  if (snap == head) {
    // Fast path: the live index is exactly the live-at-head view.
    return internal::live_point(dev.live, dev.versions, t);
  }
  ensure_sorted(dev);
  return internal::sorted_point(dev, t, snap);
}

std::optional<Hit> Store::Impl::point_internal(u32 device, i64 t,
                                               u64 snap) const {
  u32 ver = find_at(device, t, snap);
  if (ver == kNoVer) return std::nullopt;
  const internal::Version& v = devices.at(device).versions[ver];
  return Hit{v.id, device, v.vt_start, v.vt_end, v.txn_time};
}

// Collect the versions of `device` that were live at `snap` and intersect
// [from, to), in ascending vt_start order.
void Store::Impl::gather_candidates(u32 device, i64 from, i64 to, u64 snap,
                                    std::vector<u32>& out) const {
  out.clear();
  auto it = devices.find(device);
  if (it == devices.end()) return;
  internal::DeviceData& dev = const_cast<internal::DeviceData&>(it->second);

  if (snap == head) {
    internal::live_range(dev.live, dev.versions, from, to, out);
  } else {
    ensure_sorted(dev);
    internal::sorted_range(dev, from, to, snap, out);
  }
  // Historical versions may be out of order when created by later batches that
  // cover earlier intervals; the export must emit ascending vt_start.
  std::sort(out.begin(), out.end(), [&](u32 a, u32 b) {
    return dev.versions[a].vt_start < dev.versions[b].vt_start;
  });
}

namespace {

struct Boundary {
  i64 pos;
  u32 ver;   // kNoVer = end event
  bool is_start;
};

}  // namespace

// Export ownership over [from, to).  Candidate intervals are disjoint (the
// store enforces it), so sweeping their boundaries yields the unique owner of
// each elementary segment; gap segments are emitted when include_gaps is set.
// Segments line up exactly with point() at every offset, including endpoints.
void Store::Impl::range_each_internal(
    u32 device, i64 from, i64 to, u64 snap,
    const std::function<bool(const Segment&)>& visit,
    bool include_gaps, bool& any) const {
  std::vector<u32> cand;
  gather_candidates(device, from, to, snap, cand);

  auto emit = [&](i64 s, i64 e, u32 ver) -> bool {
    if (e <= s) return true;
    Segment seg;
    seg.start = s;
    seg.end = e;
    seg.device = device;
    if (ver == kNoVer) {
      seg.record_id = 0;
      seg.txn_time = 0;
    } else {
      const internal::Version& v = devices.at(device).versions[ver];
      seg.record_id = v.id;
      seg.txn_time = v.txn_time;
    }
    return visit(seg);
  };

  std::vector<Boundary> bounds;
  bounds.reserve(cand.size() * 2);
  for (u32 ver : cand) {
    const internal::Version& v = devices.at(device).versions[ver];
    bounds.push_back(Boundary{std::max(v.vt_start, from), ver, true});
    bounds.push_back(Boundary{std::min(v.vt_end, to), kNoVer, false});
  }
  // Ends sort before starts at the same position so [a,b) and [b,c) export as
  // two segments and never as an empty one.
  std::sort(bounds.begin(), bounds.end(), [](const Boundary& a, const Boundary& b) {
    if (a.pos != b.pos) return a.pos < b.pos;
    return a.is_start < b.is_start;
  });

  i64 cursor = from;
  u32 current = kNoVer;
  bool stopped = false;
  for (const Boundary& b : bounds) {
    if (stopped) break;
    if (b.pos > cursor) {
      if (current != kNoVer || include_gaps) {
        if (!emit(cursor, b.pos, current)) {
          stopped = true;
          break;
        }
        any = true;
      }
      cursor = b.pos;
    }
    current = b.is_start ? b.ver : kNoVer;
  }
  if (!stopped && cursor < to) {
    if (current != kNoVer || include_gaps) {
      if (emit(cursor, to, current)) any = true;
    }
  }
}

}  // namespace calibdb

