// model.h — in-memory reference implementation used as the oracle.
//
// Semantics mirror the documented contract: LSN-ordered writes (later wins at
// equal series+ts), inclusive range tombstones hiding only points written
// before them, backfilled points visible after a delete.
#pragma once

#include "tsdb/tsdb.h"

#include <algorithm>
#include <map>
#include <optional>
#include <string>
#include <utility>
#include <vector>

namespace model {

struct Entry {
  uint64_t lsn = 0;
  std::string value;
  bool deleted = false;  // true when a tombstone covered this ts at write time
};

class Reference {
 public:
  uint64_t Put(const std::string& series, int64_t ts, const std::string& value) {
    uint64_t lsn = ++lsn_;
    auto& cell = data_[{series, ts}];
    cell.lsn = lsn;
    cell.value = value;
    cell.deleted = false;
    // Any tombstone with a larger LSN that covers ts wins at read time; we
    // record it on write so the model is explicit.
    for (const auto& t : tombs_[series]) {
      if (t.lsn > cell.lsn && t.begin <= ts && ts <= t.end) cell.deleted = true;
    }
    return lsn;
  }

  uint64_t Delete(const std::string& series, int64_t t0, int64_t t1) {
    uint64_t lsn = ++lsn_;
    tombs_[series].push_back(Tomb{lsn, t0, t1});
    for (auto& kv : data_) {
      if (kv.first.first != series) continue;
      int64_t ts = kv.first.second;
      if (ts >= t0 && ts <= t1 && kv.second.lsn < lsn) kv.second.deleted = true;
    }
    return lsn;
  }

  // Snapshot read: recompute visibility from the current LSNs.
  std::optional<std::string> Get(const std::string& series, int64_t ts) const {
    auto it = data_.find({series, ts});
    if (it == data_.end()) return std::nullopt;
    uint64_t hide = 0;
    auto tit = tombs_.find(series);
    if (tit != tombs_.end()) {
      for (const auto& t : tit->second)
        if (t.begin <= ts && ts <= t.end && t.lsn > hide) hide = t.lsn;
    }
    if (it->second.lsn >= hide) return it->second.value;
    return std::nullopt;
  }

  std::vector<tsdb::Point> Range(const std::string& series, int64_t t0,
                                 int64_t t1) const {
    std::vector<tsdb::Point> out;
    // data_ is ordered by (series, ts): seek directly to the window.
    auto it = data_.lower_bound({series, t0});
    for (; it != data_.end() && it->first.first == series &&
           it->first.second <= t1; ++it) {
      auto v = Get(series, it->first.second);
      if (v) out.push_back(tsdb::Point{series, it->first.second, *v});
    }
    return out;
  }

 private:
  struct Tomb {
    uint64_t lsn;
    int64_t begin;
    int64_t end;
  };
  uint64_t lsn_ = 0;
  std::map<std::pair<std::string, int64_t>, Entry> data_;
  std::map<std::string, std::vector<Tomb>> tombs_;
};

}  // namespace model
