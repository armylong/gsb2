// merge.cpp — LSN-aware resolution of points, overwrites and range tombstones.
//
// MergeRecords is the only place delete visibility is decided. Queries and
// compaction call it with the records that are in scope, so a point can never
// be visible to a scan while a merge erases it, or vice versa.
//
// Rules:
//  * At (series, ts) the point with the largest LSN wins over other points.
//  * A tombstone with lsn T hides a point with lsn P iff P < T. Equal timestamps
//    are irrelevant: visibility is ordered by LSN only, which also makes
//    backfilled out-of-order points behave like normal writes.
//  * A tombstone is omitted when lsn <= drop_below. The caller guarantees every
//    record not in the merge has lsn > drop_below, so an omitted tombstone
//    could not have hidden anything outside.
#include "tsdb/internal.h"

#include <algorithm>
#include <vector>

namespace tsdb::detail {

bool RecLess::operator()(const Rec& a, const Rec& b) const {
  if (a.series != b.series) return a.series < b.series;
  if (a.ts != b.ts) return a.ts < b.ts;
  if (a.type != b.type) return a.type < b.type;
  return a.lsn < b.lsn;
}

bool RecEqual(const Rec& a, const Rec& b) {
  return a.series == b.series && a.ts == b.ts && a.type == b.type && a.lsn == b.lsn;
}

std::vector<Rec> MergeRecords(std::vector<Rec> input, uint64_t drop_below) {
  std::sort(input.begin(), input.end(), RecLess());

  // Collapse identical records (the same record copied into two inputs) and,
  // per (series, ts) and per series, keep only the point with the max LSN.
  std::vector<Rec> pts, tombs;
  pts.reserve(input.size());
  for (auto& r : input) {
    if (r.type == RecType::kPoint) {
      if (pts.empty() || pts.back().series != r.series || pts.back().ts != r.ts ||
          pts.back().lsn != r.lsn) {
        pts.push_back(std::move(r));
      }
    } else {
      if (tombs.empty() || !RecEqual(tombs.back(), r)) tombs.push_back(std::move(r));
    }
  }
  // Keep the highest-LSN point at each (series, ts).
  {
    std::vector<Rec> keep;
    keep.reserve(pts.size());
    for (auto& p : pts) {
      if (!keep.empty() && keep.back().series == p.series && keep.back().ts == p.ts) {
        if (p.lsn > keep.back().lsn) keep.back() = std::move(p);
      } else {
        keep.push_back(std::move(p));
      }
    }
    pts.swap(keep);
  }

  std::vector<Rec> out;
  out.reserve(pts.size() + tombs.size());
  size_t p = 0, t = 0;
  while (p < pts.size() || t < tombs.size()) {
    // Pick the smaller series name; tombstones only exist per series.
    bool have_p = p < pts.size();
    bool have_t = t < tombs.size();
    std::string series;
    if (have_p && (!have_t || pts[p].series <= tombs[t].series)) series = pts[p].series;
    else series = tombs[t].series;
    size_t pend = p, tend = t;
    while (pend < pts.size() && pts[pend].series == series) ++pend;
    // Advance the tombstone window for this series (tombstones sort by ts).
    size_t tstart = tend;
    while (tend < tombs.size() && tombs[tend].series == series) ++tend;
    // Tombstones in this series ordered by ts then lsn (already, by RecLess).
    // Sweep active tombstones for points in time order.
    size_t enter = tstart;
    std::vector<const Rec*> active;
    active.reserve(8);
    for (size_t i = p; i < pend; ++i) {
      const Rec& pt = pts[i];
      while (enter < tend && tombs[enter].ts <= pt.ts) {
        active.push_back(&tombs[enter]);
        ++enter;
      }
      size_t w = 0;
      uint64_t hide = 0;
      for (size_t k = 0; k < active.size(); ++k) {
        const Rec* tm = active[k];
        if (tm->end_ts.value_or(tm->ts) >= pt.ts) {
          active[w++] = tm;
          if (tm->lsn > hide) hide = tm->lsn;
        }
      }
      active.resize(w);
      if (pt.lsn < hide) continue;
      out.push_back(pt);
    }
    // Tombstones that survive the drop bound.
    for (size_t i = tstart; i < tend; ++i) {
      if (tombs[i].lsn > drop_below) out.push_back(tombs[i]);
    }
    p = pend;
    t = tend;
  }
  std::sort(out.begin(), out.end(), RecLess());
  out.erase(std::unique(out.begin(), out.end(), RecEqual), out.end());
  return out;
}

}  // namespace tsdb::detail
