#include "model.h"

#include <algorithm>

namespace calibdb::internal {
namespace {

inline u64 mix(u64 x) {
  x ^= x >> 33;
  x *= 0xff51afd7ed558ccdull;
  x ^= x >> 33;
  x *= 0xc4ceb9fe1a85ec53ull;
  x ^= x >> 33;
  return x;
}

void recompute_block(LiveBlock& b, const std::vector<Version>& v) {
  if (b.items.empty()) {
    b.max_start = 0;
    b.max_end = 0;
    return;
  }
  i64 ms = v[b.items.front()].vt_start;
  i64 me = v[b.items.front()].vt_end;
  for (u32 ver : b.items) {
    ms = std::max(ms, v[ver].vt_start);
    me = std::max(me, v[ver].vt_end);
  }
  b.max_start = ms;
  b.max_end = me;
}

// First index with vt_start >= start (items ascending).
std::size_t lower_bound_start(const LiveBlock& b, const std::vector<Version>& v,
                              i64 start) {
  std::size_t lo = 0, hi = b.items.size();
  while (lo < hi) {
    std::size_t mid = (lo + hi) / 2;
    if (v[b.items[mid]].vt_start < start) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

}  // namespace

// ---- U64Map ---------------------------------------------------------------

U64Map::U64Map() { grow_to(16); }

bool U64Map::get(u64 key, u64& value) const {
  std::size_t i = mix(key) & mask_;
  while (true) {
    if (keys_[i] == 0) return false;
    if (keys_[i] == key) {
      value = vals_[i];
      return true;
    }
    i = (i + 1) & mask_;
  }
}

void U64Map::grow_to(std::size_t cap) {
  std::vector<u64> nk(cap, 0), nv(cap, 0);
  std::size_t mask = cap - 1;
  for (std::size_t i = 0; i < keys_.size(); ++i) {
    if (keys_[i] == 0) continue;
    std::size_t j = mix(keys_[i]) & mask;
    while (nk[j] != 0) j = (j + 1) & mask;
    nk[j] = keys_[i];
    nv[j] = vals_[i];
  }
  keys_.swap(nk);
  vals_.swap(nv);
  mask_ = mask;
}

void U64Map::put(u64 key, u64 value) {
  if ((size_ + 1) * 10 > (mask_ + 1) * 7) grow_to((mask_ + 1) * 2);
  std::size_t i = mix(key) & mask_;
  while (keys_[i] != 0 && keys_[i] != key) i = (i + 1) & mask_;
  if (keys_[i] == 0) ++size_;
  keys_[i] = key;
  vals_[i] = value;
}

void U64Map::for_each(const std::function<void(u64, u64)>& fn) const {
  for (std::size_t i = 0; i < keys_.size(); ++i) {
    if (keys_[i] != 0) fn(keys_[i], vals_[i]);
  }
}

void U64Map::clear_and_reserve(std::size_t n) {
  std::size_t cap = 16;
  while (cap < n * 2) cap *= 2;
  keys_.assign(cap, 0);
  vals_.assign(cap, 0);
  mask_ = cap - 1;
  size_ = 0;
}

// ---- BatchMap -------------------------------------------------------------

BatchMap::BatchMap() { grow_to(16); }

bool BatchMap::get(u64 key, BatchStamp& out) const {
  std::size_t i = mix(key) & mask_;
  while (true) {
    if (keys_[i] == 0) return false;
    if (keys_[i] == key) {
      out.seq = seqs_[i];
      out.fingerprint = fps_[i];
      return true;
    }
    i = (i + 1) & mask_;
  }
}

void BatchMap::grow_to(std::size_t cap) {
  std::vector<u64> nk(cap, 0), ns(cap, 0), nf(cap, 0);
  std::size_t mask = cap - 1;
  for (std::size_t i = 0; i < keys_.size(); ++i) {
    if (keys_[i] == 0) continue;
    std::size_t j = mix(keys_[i]) & mask;
    while (nk[j] != 0) j = (j + 1) & mask;
    nk[j] = keys_[i];
    ns[j] = seqs_[i];
    nf[j] = fps_[i];
  }
  keys_.swap(nk);
  seqs_.swap(ns);
  fps_.swap(nf);
  mask_ = mask;
}

void BatchMap::put(u64 key, BatchStamp stamp) {
  if ((size_ + 1) * 10 > (mask_ + 1) * 7) grow_to((mask_ + 1) * 2);
  std::size_t i = mix(key) & mask_;
  while (keys_[i] != 0 && keys_[i] != key) i = (i + 1) & mask_;
  if (keys_[i] == 0) ++size_;
  keys_[i] = key;
  seqs_[i] = stamp.seq;
  fps_[i] = stamp.fingerprint;
}

void BatchMap::for_each(const std::function<void(u64, BatchStamp)>& fn) const {
  for (std::size_t i = 0; i < keys_.size(); ++i) {
    if (keys_[i] != 0) fn(keys_[i], BatchStamp{seqs_[i], fps_[i]});
  }
}

void BatchMap::clear_and_reserve(std::size_t n) {
  std::size_t cap = 16;
  while (cap < n * 2) cap *= 2;
  keys_.assign(cap, 0);
  seqs_.assign(cap, 0);
  fps_.assign(cap, 0);
  mask_ = cap - 1;
  size_ = 0;
}

// ---- live index -----------------------------------------------------------

void live_insert(LiveIndex& li, const std::vector<Version>& v, u32 ver) {
  i64 start = v[ver].vt_start;

  if (li.blocks.empty()) {
    LiveBlock b;
    b.items.push_back(ver);
    recompute_block(b, v);
    li.blocks.push_back(std::move(b));
    return;
  }

  // Blocks keep their first vt_start ascending.  The new item belongs in the
  // last block whose first start <= start (or a new leading block when the
  // start is smaller than every existing one).
  std::size_t target = li.blocks.size();
  for (std::size_t i = 0; i < li.blocks.size(); ++i) {
    if (!li.blocks[i].items.empty() &&
        v[li.blocks[i].items.front()].vt_start <= start) {
      target = i;
    } else if (!li.blocks[i].items.empty()) {
      break;
    }
  }
  if (target == li.blocks.size()) {
    LiveBlock b;
    b.items.push_back(ver);
    recompute_block(b, v);
    li.blocks.insert(li.blocks.begin(), std::move(b));
    return;
  }

  LiveBlock& b = li.blocks[target];
  std::size_t pos = lower_bound_start(b, v, start);
  b.items.insert(b.items.begin() + static_cast<long>(pos), ver);
  recompute_block(b, v);
  if (b.items.size() > kLiveBlockCap) {
    LiveBlock right;
    std::size_t half = b.items.size() / 2;
    right.items.assign(b.items.begin() + static_cast<long>(half), b.items.end());
    b.items.resize(half);
    recompute_block(b, v);
    recompute_block(right, v);
    li.blocks.insert(li.blocks.begin() + static_cast<long>(target) + 1,
                     std::move(right));
  }
}

void live_erase(LiveIndex& li, const std::vector<Version>& v, u32 ver) {
  for (std::size_t bi = 0; bi < li.blocks.size(); ++bi) {
    LiveBlock& b = li.blocks[bi];
    auto it = std::find(b.items.begin(), b.items.end(), ver);
    if (it == b.items.end()) continue;
    b.items.erase(it);
    if (b.items.empty()) {
      li.blocks.erase(li.blocks.begin() + static_cast<long>(bi));
      return;
    }
    recompute_block(b, v);
    if (bi + 1 < li.blocks.size() &&
        b.items.size() + li.blocks[bi + 1].items.size() <= kLiveBlockCap) {
      LiveBlock& nxt = li.blocks[bi + 1];
      b.items.insert(b.items.end(), nxt.items.begin(), nxt.items.end());
      recompute_block(b, v);
      li.blocks.erase(li.blocks.begin() + static_cast<long>(bi) + 1);
    }
    return;
  }
}

u32 live_point(const LiveIndex& li, const std::vector<Version>& v, i64 t) {
  for (std::size_t bi = li.blocks.size(); bi-- > 0;) {
    const LiveBlock& b = li.blocks[bi];
    if (b.items.empty() || b.max_end <= t) continue;
    std::size_t pos = lower_bound_start(b, v, t);
    if (pos < b.items.size() && v[b.items[pos]].vt_start == t) {
      return b.items[pos];
    }
    for (std::size_t i = pos; i-- > 0;) {
      if (v[b.items[i]].covers(t)) return b.items[i];
    }
  }
  return kNoVersion;
}

u32 live_conflict(const LiveIndex& li, const std::vector<Version>& v, i64 start,
                  i64 end, u32 skip_ver) {
  for (std::size_t bi = 0; bi < li.blocks.size(); ++bi) {
    const LiveBlock& b = li.blocks[bi];
    if (b.items.empty() || b.max_end <= start) continue;  // cannot reach start
    for (u32 ver : b.items) {
      if (ver == skip_ver) continue;
      const Version& vv = v[ver];
      if (vv.vt_start >= end) return kNoVersion;  // no later item can overlap
      if (vv.vt_end > start) return ver;
    }
  }
  return kNoVersion;
}

void live_range(const LiveIndex& li, const std::vector<Version>& v, i64 from,
                i64 to, std::vector<u32>& out) {
  // The interval covering `from` (if any) may start before it.
  u32 owner = live_point(li, v, from);
  if (owner != kNoVersion) out.push_back(owner);
  // Every later live interval with start in [from, to) intersects the range.
  for (std::size_t bi = 0; bi < li.blocks.size(); ++bi) {
    const LiveBlock& b = li.blocks[bi];
    if (b.items.empty() || b.max_start < from) continue;
    std::size_t pos = lower_bound_start(b, v, from);
    for (std::size_t i = pos; i < b.items.size(); ++i) {
      u32 ver = b.items[i];
      if (v[ver].vt_start >= to) return;
      if (ver != owner) out.push_back(ver);
    }
  }
}

// ---- sorted historical index ----------------------------------------------

void sorted_rebuild(DeviceData& dev) {
  SortedIndex& s = dev.sorted;
  s.order.resize(dev.versions.size());
  for (u32 i = 0; i < dev.versions.size(); ++i) s.order[i] = i;
  std::sort(s.order.begin(), s.order.end(), [&](u32 a, u32 b) {
    const Version& va = dev.versions[a];
    const Version& vb = dev.versions[b];
    if (va.vt_start != vb.vt_start) return va.vt_start < vb.vt_start;
    return a < b;
  });
  s.prefix_max_end.resize(s.order.size());
  i64 run = 0;
  for (std::size_t i = 0; i < s.order.size(); ++i) {
    i64 e = dev.versions[s.order[i]].vt_end;
    run = (i == 0) ? e : std::max(run, e);
    s.prefix_max_end[i] = run;
  }
  s.dirty = false;
}

void sorted_range(const DeviceData& dev, i64 from, i64 to, u64 snap,
                  std::vector<u32>& out) {
  // At any snapshot the live set is disjoint, so at most one interval that
  // starts before `from` can intersect the range: the one covering `from`.
  u32 owner = sorted_point(dev, from, snap);
  if (owner != kNoVersion) out.push_back(owner);
  const SortedIndex& s = dev.sorted;
  std::size_t lo = 0, hi = s.order.size();
  while (lo < hi) {
    std::size_t mid = (lo + hi) / 2;
    if (dev.versions[s.order[mid]].vt_start < from) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  for (std::size_t i = lo; i < s.order.size(); ++i) {
    u32 ver = s.order[i];
    const Version& vv = dev.versions[ver];
    if (vv.vt_start >= to) break;
    if (ver != owner && vv.live_at(snap)) out.push_back(ver);
  }
}

u32 sorted_point(const DeviceData& dev, i64 t, u64 snap) {
  const SortedIndex& s = dev.sorted;
  if (s.order.empty()) return kNoVersion;
  std::size_t lo = 0, hi = s.order.size();
  while (lo < hi) {
    std::size_t mid = (lo + hi) / 2;
    if (dev.versions[s.order[mid]].vt_start <= t) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  for (std::size_t k = lo; k-- > 0;) {
    if (s.prefix_max_end[k] <= t) break;
    u32 ver = s.order[k];
    const Version& vv = dev.versions[ver];
    if (vv.covers(t) && vv.live_at(snap)) return ver;
  }
  return kNoVersion;
}

}  // namespace calibdb::internal
