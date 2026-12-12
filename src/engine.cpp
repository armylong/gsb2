#include "engine.h"

#include <algorithm>
#include <atomic>
#include <cstring>
#include <thread>

namespace chainopt {
namespace {

int64_t gcd64(int64_t a, int64_t b) {
  while (b) {
    int64_t t = a % b;
    a = b;
    b = t;
  }
  return a;
}

void sortCandidates(std::vector<Candidate>& v) {
  const size_t n = v.size();
  if (n < 2) return;
  if (n <= 24) {
    for (size_t i = 1; i < n; ++i) {
      Candidate key = v[i];
      size_t j = i;
      while (j > 0) {
        const Candidate& p = v[j - 1];
        bool less;
        if (p.finish != key.finish) {
          less = key.finish < p.finish;
        } else if (p.cost != key.cost) {
          less = key.cost < p.cost;
        } else if (p.parent != key.parent) {
          less = key.parent < p.parent;
        } else {
          less = key.option < p.option;
        }
        if (!less) break;
        v[j] = p;
        --j;
      }
      v[j] = key;
    }
    return;
  }
  std::sort(v.begin(), v.end(), [](const Candidate& a, const Candidate& b) {
    if (a.finish != b.finish) return a.finish < b.finish;
    if (a.cost != b.cost) return a.cost < b.cost;
    if (a.parent != b.parent) return a.parent < b.parent;
    return a.option < b.option;
  });
}

void sortLayerByRank(std::vector<Label>& layer) {
  const size_t n = layer.size();
  if (n < 2) return;
  if (n <= 24) {
    for (size_t i = 1; i < n; ++i) {
      Label key = layer[i];
      size_t j = i;
      while (j > 0) {
        const Label& p = layer[j - 1];
        const bool less = (p.parent != key.parent)
                              ? (key.parent < p.parent)
                              : (key.option < p.option);
        if (!less) break;
        layer[j] = p;
        --j;
      }
      layer[j] = key;
    }
    return;
  }
  std::sort(layer.begin(), layer.end(), [](const Label& a, const Label& b) {
    if (a.parent != b.parent) return a.parent < b.parent;
    return a.option < b.option;
  });
}

}  // namespace

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

Engine* Engine::build(const Problem& p, const co_options* opts,
                      std::string* err) {
  Engine* e = new Engine();
  if (!e->init(p, opts, err)) {
    delete e;
    return nullptr;
  }
  return e;
}

bool Engine::init(const Problem& p, const co_options* opts, std::string* err) {
  start_ = p.start;
  deadline_ = p.deadline;
  numMachines_ = static_cast<int64_t>(p.machines.size());
  numOps_ = static_cast<int64_t>(p.ops.size());
  if (numMachines_ > 1000000 || numOps_ > (int64_t(1) << 30)) {
    *err = "problem dimensions out of range";
    return false;
  }

  machines_.resize(static_cast<size_t>(numMachines_));
  int64_t lcm = 1;
  bool anyAbsolute = false;
  for (int64_t m = 0; m < numMachines_; ++m) {
    const MachineSpec& ms = p.machines[static_cast<size_t>(m)];
    MachineView& mv = machines_[static_cast<size_t>(m)];
    mv.period = ms.period;
    if (mv.period == 0) {
      if (ms.intervals.empty()) {
        mv.always = true;
      } else {
        mv.wa.push_back(ms.intervals[0].first);
        mv.wb.push_back(ms.intervals[0].second);
        anyAbsolute = true;
      }
    } else if (ms.intervals.empty()) {
      mv.never = true;
    } else {
      for (const auto& iv : ms.intervals) {
        mv.wa.push_back(iv.first);
        mv.wb.push_back(iv.second);
      }
      if (lcm > 0) {
        const int64_t g = gcd64(lcm, mv.period);
        const int64_t factor = lcm / g;
        if (factor > (int64_t(1) << 30) / mv.period) {
          lcm = 0;
        } else {
          lcm = factor * mv.period;
          if (lcm > (int64_t(1) << 20)) lcm = 0;
        }
      }
    }
  }
  if (lcm > 0 && !anyAbsolute) {
    periodic_ = true;
    shiftPeriod_ = lcm;
  } else {
    periodic_ = false;
    shiftPeriod_ = 1;
  }

  optOff_.assign(p.ops.size() + 1, 0);
  optOrderOff_.assign(p.ops.size() + 1, 0);
  int64_t total = 0;
  for (size_t i = 0; i < p.ops.size(); ++i) {
    total += static_cast<int64_t>(p.ops[i].size());
    optOff_[i + 1] = total;
    optOrderOff_[i + 1] = total;
  }
  if (total > (int64_t(1) << 31)) {
    *err = "option table too large";
    return false;
  }
  optOption_.resize(static_cast<size_t>(total));
  optUsable_.assign(static_cast<size_t>(total), 0);
  optOrder_.resize(static_cast<size_t>(total));

  for (size_t i = 0; i < p.ops.size(); ++i) {
    const std::vector<Option>& src = p.ops[i];
    std::vector<int32_t> order(src.size());
    for (size_t k = 0; k < src.size(); ++k) {
      const int32_t g = static_cast<int32_t>(optOff_[i] + static_cast<int64_t>(k));
      order[k] = g;
      const Option& o = src[k];
      optOption_[static_cast<size_t>(g)] = OptionView{o.machine, o.duration, o.cost};
      const MachineView& mv = machines_[static_cast<size_t>(o.machine)];
      bool usable = false;
      if (mv.always) {
        usable = true;
      } else if (!mv.never) {
        int64_t longest = 0;
        for (size_t w = 0; w < mv.wa.size(); ++w) {
          longest = std::max(longest, mv.wb[w] - mv.wa[w]);
        }
        usable = o.duration <= longest;
      }
      optUsable_[static_cast<size_t>(g)] = usable ? 1 : 0;
    }
    std::sort(order.begin(), order.end(), [&](int32_t x, int32_t y) {
      const OptionView& a = optOption_[static_cast<size_t>(x)];
      const OptionView& b = optOption_[static_cast<size_t>(y)];
      if (a.machine != b.machine) return a.machine < b.machine;
      if (a.cost != b.cost) return a.cost < b.cost;
      if (a.duration != b.duration) return a.duration < b.duration;
      return x < y;
    });
    for (size_t k = 0; k < order.size(); ++k) {
      optOrder_[static_cast<size_t>(optOrderOff_[i] + static_cast<int64_t>(k))] =
          order[k];
    }
  }

  explicitTransitions_ = p.transitionsExplicit;
  transAll_ = !explicitTransitions_;
  transGap_.assign(static_cast<size_t>(numMachines_ * numMachines_), 0);
  if (explicitTransitions_) {
    for (int64_t k = 0; k < numMachines_ * numMachines_; ++k) {
      transGap_[static_cast<size_t>(k)] = -1;
    }
    for (const Transition& t : p.transitions) {
      if (t.from < 0 || t.to < 0 || t.from >= numMachines_ ||
          t.to >= numMachines_) {
        *err = "transition references an unknown machine";
        return false;
      }
      transGap_[static_cast<size_t>(static_cast<int64_t>(t.from) * numMachines_ +
                                    t.to)] = t.gap;
    }
    bool all = true;
    for (int64_t a = 0; a < numMachines_ && all; ++a) {
      for (int64_t b = 0; b < numMachines_; ++b) {
        if (transGap_[static_cast<size_t>(a * numMachines_ + b)] != 0) {
          all = false;
          break;
        }
      }
    }
    if (all) {
      transAll_ = true;
      explicitTransitions_ = false;
    }
  }

  memoryBudget_ = (opts && opts->memory_budget > 0) ? opts->memory_budget
                                                    : (int64_t(128) << 20);
  if (opts && opts->threads > 0) {
    threads_ = opts->threads;
  } else {
    unsigned hc = std::thread::hardware_concurrency();
    threads_ = static_cast<int32_t>(hc == 0 ? 1 : hc);
  }
  // Split the budget across worker workspaces so the aggregate stays inside
  // the advertised bound.  A label costs 24 bytes in the current layer, 24 in
  // history and a few bytes of index scratch; the 3x factor covers all of it.
  // A small floor keeps a mis-set budget from making every query fail.
  {
    const int64_t perThread =
        std::max<int64_t>(int64_t(64) << 10, memoryBudget_ / threads_);
    maxLabels_ = std::max<int64_t>(1024, perThread / (3 * int64_t(sizeof(Label))));
  }

  detectStructural();
  return true;
}

void Engine::detectStructural() {
  structuralConflict_ = -1;
  structuralReason_ = kReasonNone;
  if (numOps_ == 0) return;

  for (int64_t i = 0; i < numOps_; ++i) {
    bool any = false;
    for (int64_t o = optOff_[static_cast<size_t>(i)];
         o < optOff_[static_cast<size_t>(i + 1)]; ++o) {
      if (optUsable_[static_cast<size_t>(o)]) {
        any = true;
        break;
      }
    }
    if (!any) {
      structuralConflict_ = static_cast<int32_t>(i);
      structuralReason_ = kReasonNoUsableOption;
      return;
    }
  }

  std::vector<uint8_t> reach(static_cast<size_t>(numMachines_), 0);
  bool anyFirst = false;
  for (int64_t o = optOff_[0]; o < optOff_[1]; ++o) {
    if (!optUsable_[static_cast<size_t>(o)]) continue;
    reach[static_cast<size_t>(optOption_[static_cast<size_t>(o)].machine)] = 1;
    anyFirst = true;
  }
  if (!anyFirst) {
    structuralConflict_ = 0;
    structuralReason_ = kReasonNoUsableOption;
    return;
  }
  for (int64_t i = 1; i < numOps_; ++i) {
    std::vector<uint8_t> next(static_cast<size_t>(numMachines_), 0);
    bool any = false;
    for (int64_t o = optOff_[static_cast<size_t>(i)];
         o < optOff_[static_cast<size_t>(i + 1)]; ++o) {
      if (!optUsable_[static_cast<size_t>(o)]) continue;
      const int32_t b = optOption_[static_cast<size_t>(o)].machine;
      for (int64_t a = 0; a < numMachines_; ++a) {
        if (!reach[static_cast<size_t>(a)]) continue;
        if (transAll_ ||
            transGap_[static_cast<size_t>(a * numMachines_ + b)] >= 0) {
          next[static_cast<size_t>(b)] = 1;
          any = true;
        }
      }
    }
    if (!any) {
      structuralConflict_ = static_cast<int32_t>(i);
      structuralReason_ = kReasonDependency;
      return;
    }
    reach.swap(next);
  }
}

// ---------------------------------------------------------------------------
// Time logic
// ---------------------------------------------------------------------------

int64_t Engine::nextStart(int32_t machine, int64_t ready, int64_t dur) const {
  const MachineView& mv = machines_[static_cast<size_t>(machine)];
  if (ready < 0) ready = 0;
  if (mv.always) {
    if (ready > kMaxTime - dur) return -1;
    return ready;
  }
  if (mv.never) return -1;
  if (mv.period == 0) {
    const int64_t a = mv.wa[0], b = mv.wb[0];
    const int64_t s = ready > a ? ready : a;
    if (s > kMaxTime - dur) return -1;
    return (s + dur <= b) ? s : -1;
  }
  const int64_t P = mv.period;
  const int64_t q = ready / P;
  const int64_t r = ready - q * P;
  for (size_t k = 0; k < mv.wa.size(); ++k) {
    const int64_t a = mv.wa[k], b = mv.wb[k];
    const int64_t x = r > a ? r : a;
    if (x + dur <= b) {
      const int64_t s = q * P + x;
      if (s > kMaxTime) return -1;
      return s;
    }
  }
  if (q + 2 > kMaxTime / P) return -1;
  for (size_t k = 0; k < mv.wa.size(); ++k) {
    if (mv.wb[k] - mv.wa[k] >= dur) return (q + 1) * P + mv.wa[k];
  }
  return -1;
}

int64_t Engine::gapOf(int32_t from, int32_t to) const {
  return transGap_[static_cast<size_t>(static_cast<int64_t>(from) * numMachines_ +
                                       to)];
}

// ---------------------------------------------------------------------------
// DP
// ---------------------------------------------------------------------------

bool Engine::pruneInto(std::vector<Candidate>& cand, std::vector<Label>& layer,
                       EngineStats* stats, int64_t cap) {
  if (cand.empty()) return true;
  sortCandidates(cand);
  int64_t best = kInf;
  const int64_t before = static_cast<int64_t>(layer.size());
  for (const Candidate& c : cand) {
    if (c.cost < best) {
      Label lb;
      lb.finish = c.finish;
      lb.cost = c.cost;
      lb.parent = c.parent;
      lb.option = c.option;
      lb.first = c.first;
      layer.push_back(lb);
      best = c.cost;
    }
  }
  const int64_t kept = static_cast<int64_t>(layer.size()) - before;
  if (stats) stats->labelsDropped += static_cast<int64_t>(cand.size()) - kept;
  cand.clear();
  return before + kept <= cap;
}

void Engine::rankLayer(std::vector<Label>& layer) { sortLayerByRank(layer); }

void Engine::reduceFinal(const std::vector<Label>& layer,
                         std::vector<Label>& out) {
  out.clear();
  if (layer.empty()) return;
  std::vector<int32_t> order(layer.size());
  for (size_t i = 0; i < order.size(); ++i) order[i] = static_cast<int32_t>(i);
  std::sort(order.begin(), order.end(), [&](int32_t x, int32_t y) {
    const Label& a = layer[static_cast<size_t>(x)];
    const Label& b = layer[static_cast<size_t>(y)];
    if (a.finish != b.finish) return a.finish < b.finish;
    if (a.cost != b.cost) return a.cost < b.cost;
    return x < y;
  });
  int64_t best = kInf;
  for (int32_t idx : order) {
    const Label& lb = layer[static_cast<size_t>(idx)];
    if (lb.cost < best) {
      out.push_back(lb);
      best = lb.cost;
    }
  }
}

Status Engine::runDp(int64_t baseStart, int64_t deadlineLimit,
                     bool keepHistory, Workspace& ws,
                     EngineStats* stats) const {
  ws.layer.clear();
  ws.hist.clear();
  ws.histOff.clear();
  if (numOps_ == 0) return kEmptyChain;
  if (baseStart > kMaxTime) return kNoPathInWindow;

  const int64_t K = numMachines_;

  bool historyOverflow = false;
  auto finishLayer = [&]() {
    rankLayer(ws.layer);
    if (stats) {
      stats->layers++;
      stats->labelsKept += static_cast<int64_t>(ws.layer.size());
      stats->maxFrontier =
          std::max(stats->maxFrontier, static_cast<int64_t>(ws.layer.size()));
    }
    if (keepHistory) {
      ws.histOff.push_back(static_cast<int64_t>(ws.hist.size()));
      ws.hist.insert(ws.hist.end(), ws.layer.begin(), ws.layer.end());
      if (static_cast<int64_t>(ws.hist.size() * sizeof(Label)) > memoryBudget_) {
        // Reconstruction history no longer fits: report the resource limit
        // instead of returning a chain that cannot be rebuilt.
        keepHistory = false;
        historyOverflow = true;
        ws.hist.clear();
        ws.hist.shrink_to_fit();
        ws.histOff.clear();
      }
    }
  };

  // With unrestricted transitions the upstream machine never influences the
  // future (zero gap to every machine), so dominance is global within a
  // layer.  With explicit transitions the gap depends on the machine pair,
  // so dominance is checked only between labels on the same machine.
  std::vector<std::vector<Candidate>> buckets(static_cast<size_t>(K));

  auto buildLayer = [&]() -> bool {
    ws.layer.clear();
    if (transAll_) {
      ws.cand.clear();
      for (int64_t m = 0; m < K; ++m) {
        ws.cand.insert(ws.cand.end(), buckets[static_cast<size_t>(m)].begin(),
                       buckets[static_cast<size_t>(m)].end());
      }
      return pruneInto(ws.cand, ws.layer, stats, maxLabels_);
    }
    for (int64_t m = 0; m < K; ++m) {
      if (!pruneInto(buckets[static_cast<size_t>(m)], ws.layer, stats,
                     maxLabels_)) {
        return false;
      }
    }
    return true;
  };

  // ---- Layer 0 ------------------------------------------------------------
  {
    for (auto& b : buckets) b.clear();
    for (int64_t k = optOrderOff_[0]; k < optOrderOff_[1]; ++k) {
      const int32_t o = optOrder_[static_cast<size_t>(k)];
      if (!optUsable_[static_cast<size_t>(o)]) continue;
      const OptionView& ov = optOption_[static_cast<size_t>(o)];
      const int64_t s = nextStart(ov.machine, baseStart, ov.duration);
      if (s < 0) continue;
      const int64_t fin = s + ov.duration;
      if (fin > deadlineLimit) continue;
      Candidate c;
      c.finish = fin;
      c.cost = ov.cost;
      c.parent = -1;
      c.option = o;
      c.first = o;
      buckets[static_cast<size_t>(ov.machine)].push_back(c);
    }
    if (!buildLayer()) return kResourceLimit;
  }
  if (ws.layer.empty()) return kNoPathInWindow;
  finishLayer();

  std::vector<int32_t> activePrev;

  for (int64_t i = 1; i < numOps_; ++i) {
    // Bucket the previous layer by machine so each candidate option only
    // visits the labels it can actually follow.
    ws.machineOff.assign(static_cast<size_t>(K) + 1, 0);
    for (const Label& lb : ws.layer) {
      ws.machineOff[static_cast<size_t>(
                        optOption_[static_cast<size_t>(lb.option)].machine) + 1]++;
    }
    for (int64_t m = 0; m < K; ++m) {
      ws.machineOff[static_cast<size_t>(m) + 1] += ws.machineOff[static_cast<size_t>(m)];
    }
    ws.grouped.resize(ws.layer.size());
    {
      std::vector<int32_t> cur(ws.machineOff.begin(), ws.machineOff.end() - 1);
      for (size_t idx = 0; idx < ws.layer.size(); ++idx) {
        const int32_t mach =
            optOption_[static_cast<size_t>(ws.layer[idx].option)].machine;
        ws.grouped[static_cast<size_t>(cur[static_cast<size_t>(mach)]++)] =
            static_cast<int32_t>(idx);
      }
    }

    if (transAll_) {
      // Every label can follow every option, so no machine bucketing is
      // needed on the option side either: each option scans the whole layer.
      for (auto& b : buckets) b.clear();
      const int64_t ob = optOrderOff_[static_cast<size_t>(i)];
      const int64_t oe = optOrderOff_[static_cast<size_t>(i) + 1];
      for (int64_t k = ob; k < oe; ++k) {
        const int32_t o = optOrder_[static_cast<size_t>(k)];
        if (!optUsable_[static_cast<size_t>(o)]) continue;
        const OptionView& ov = optOption_[static_cast<size_t>(o)];
        std::vector<Candidate>& out = buckets[static_cast<size_t>(ov.machine)];
        for (int64_t j = 0; j < static_cast<int64_t>(ws.layer.size()); ++j) {
          const Label& prev = ws.layer[static_cast<size_t>(j)];
          const int64_t s = nextStart(ov.machine, prev.finish, ov.duration);
          if (s < 0) continue;
          const int64_t fin = s + ov.duration;
          if (fin > deadlineLimit) continue;
          Candidate c;
          c.finish = fin;
          c.cost = prev.cost + ov.cost;
          if (c.cost >= kInf) continue;
          c.parent = static_cast<int32_t>(j);
          c.option = o;
          c.first = prev.first;
          out.push_back(c);
        }
      }
    } else {
      activePrev.clear();
      for (int64_t m = 0; m < K; ++m) {
        if (ws.machineOff[static_cast<size_t>(m) + 1] >
            ws.machineOff[static_cast<size_t>(m)]) {
          activePrev.push_back(static_cast<int32_t>(m));
        }
      }
      for (auto& b : buckets) b.clear();
      const int64_t ob = optOrderOff_[static_cast<size_t>(i)];
      const int64_t oe = optOrderOff_[static_cast<size_t>(i) + 1];
      for (int64_t k = ob; k < oe; ++k) {
        const int32_t o = optOrder_[static_cast<size_t>(k)];
        if (!optUsable_[static_cast<size_t>(o)]) continue;
        const OptionView& ov = optOption_[static_cast<size_t>(o)];
        std::vector<Candidate>& out = buckets[static_cast<size_t>(ov.machine)];
        for (int32_t a : activePrev) {
          const int64_t gap = gapOf(a, ov.machine);
          if (gap < 0) continue;
          const int64_t lo = ws.machineOff[static_cast<size_t>(a)];
          const int64_t hi = ws.machineOff[static_cast<size_t>(a) + 1];
          for (int64_t j = lo; j < hi; ++j) {
            const int32_t idx = ws.grouped[static_cast<size_t>(j)];
            const Label& prev = ws.layer[static_cast<size_t>(idx)];
            const int64_t s =
                nextStart(ov.machine, prev.finish + gap, ov.duration);
            if (s < 0) continue;
            const int64_t fin = s + ov.duration;
            if (fin > deadlineLimit) continue;
            Candidate c;
            c.finish = fin;
            c.cost = prev.cost + ov.cost;
            if (c.cost >= kInf) continue;
            c.parent = idx;
            c.option = o;
            c.first = prev.first;
            out.push_back(c);
          }
        }
      }
    }

    if (!buildLayer()) return kResourceLimit;
    if (ws.layer.empty()) return kNoPathInWindow;
    finishLayer();
  }

  if (stats) {
    stats->tableBytes =
        std::max(stats->tableBytes,
                 static_cast<int64_t>(ws.hist.capacity() * sizeof(Label) +
                                      ws.layer.capacity() * sizeof(Label)));
  }
  if (historyOverflow) return kResourceLimit;
  return kOk;
}

// ---------------------------------------------------------------------------
// Batch
// ---------------------------------------------------------------------------

void Engine::runBatch(const int64_t* starts, const int64_t* deadlines,
                      int64_t n, QueryResult* out, EngineStats* stats) const {
  if (stats) *stats = EngineStats{};
  if (n <= 0) return;
  for (int64_t i = 0; i < n; ++i) {
    QueryResult qr;
    if (starts[i] < 0 || deadlines[i] < 0) {
      qr.status = kInvalidInput;
    }
    out[i] = qr;
  }
  if (numOps_ == 0) {
    for (int64_t i = 0; i < n; ++i) {
      out[i].status = kEmptyChain;
      out[i].reason = kReasonNone;
      out[i].cost = 0;
      out[i].finish = starts[i];
    }
    return;
  }
  if (structuralConflict_ >= 0) {
    for (int64_t i = 0; i < n; ++i) {
      out[i].status = kNoFeasibleChain;
      out[i].reason = structuralReason_;
      out[i].conflictOp = structuralConflict_;
    }
    if (stats) stats->conflicts = n;
    return;
  }

  struct Group {
    int64_t base = 0;
    std::vector<int64_t> idx;
  };
  std::vector<Group> groups;
  {
    std::vector<std::pair<int64_t, int64_t>> keyed;
    keyed.reserve(static_cast<size_t>(n));
    for (int64_t i = 0; i < n; ++i) {
      if (out[i].status == kInvalidInput) continue;
      const int64_t base = periodic_ ? (starts[i] % shiftPeriod_) : starts[i];
      keyed.emplace_back(base, i);
    }
    std::sort(keyed.begin(), keyed.end());
    for (size_t i = 0; i < keyed.size();) {
      size_t j = i;
      while (j < keyed.size() && keyed[j].first == keyed[i].first) ++j;
      Group g;
      g.base = keyed[i].first;
      g.idx.reserve(j - i);
      for (size_t k = i; k < j; ++k) g.idx.push_back(keyed[k].second);
      groups.push_back(std::move(g));
      i = j;
    }
  }

  std::vector<EngineStats> local(groups.size());

  auto solve = [&](size_t gi) {
    const Group& g = groups[gi];
    Workspace ws;
    EngineStats st;
    // The group's largest local deadline bounds every query in it, so the
    // DP can drop any label that finishes later.
    int64_t maxLocal = -1;
    for (int64_t qi : g.idx) {
      const int64_t shift =
          periodic_ ? ((starts[qi] - g.base) / shiftPeriod_) * shiftPeriod_ : 0;
      const int64_t localDeadline = deadlines[qi] - shift;
      if (localDeadline > maxLocal) maxLocal = localDeadline;
    }
    const Status status = runDp(g.base, maxLocal, /*keepHistory=*/false, ws, &st);
    st.groups = 1;
    // If the deadline-bounded DP is empty, one unbounded probe (paid once per
    // failing group) tells a start constraint from a deadline constraint and
    // supplies the earliest achievable finish for the diagnostics.
    uint8_t emptyReason = kReasonDeadline;
    int64_t emptyBestFinish = -1;
    if (status != kOk) {
      Workspace probe;
      EngineStats probeStats;
      const Status any = runDp(g.base, kMaxTime, /*keepHistory=*/false, probe,
                               &probeStats);
      if (any != kOk) {
        emptyReason = kReasonStart;
      } else {
        reduceFinal(probe.layer, probe.final);
        if (!probe.final.empty()) {
          emptyBestFinish = probe.final.front().finish;
        }
      }
    }
    reduceFinal(ws.layer, ws.final);
    const std::vector<Label>& fin = ws.final;
    for (int64_t qi : g.idx) {
      QueryResult& qr = out[qi];
      int64_t shift = 0;
      if (periodic_) {
        shift = ((starts[qi] - g.base) / shiftPeriod_) * shiftPeriod_;
      }
      if (status == kResourceLimit) {
        qr.status = kResourceLimit;
        qr.reason = kReasonNone;
        continue;
      }
      if (status != kOk || fin.empty()) {
        qr.status = kNoPathInWindow;
        qr.reason = emptyReason;
        if (emptyBestFinish >= 0) qr.bestFinish = emptyBestFinish + shift;
        st.conflicts++;
        continue;
      }
      qr.bestFinish = fin.front().finish + shift;
      const int64_t d = deadlines[qi] - shift;
      if (d < fin.front().finish) {
        qr.status = kNoPathInWindow;
        qr.reason = kReasonDeadline;
        continue;
      }
      int64_t lo = 0, hi = static_cast<int64_t>(fin.size()) - 1, hit = -1;
      while (lo <= hi) {
        const int64_t mid = lo + (hi - lo) / 2;
        if (fin[static_cast<size_t>(mid)].finish <= d) {
          hit = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      if (hit < 0) {
        qr.status = kNoPathInWindow;
        qr.reason = kReasonDeadline;
        continue;
      }
      const Label& lb = fin[static_cast<size_t>(hit)];
      qr.status = kOk;
      qr.reason = kReasonNone;
      qr.cost = lb.cost;
      qr.finish = lb.finish + shift;
      qr.first = lb.first;
      qr.last = lb.option;
    }
    local[gi] = st;
  };

  if (threads_ <= 1 || groups.size() <= 1) {
    for (size_t gi = 0; gi < groups.size(); ++gi) solve(gi);
  } else {
    std::atomic<size_t> next{0};
    const int32_t nt =
        std::min<int32_t>(threads_, static_cast<int32_t>(groups.size()));
    std::vector<std::thread> pool;
    pool.reserve(static_cast<size_t>(nt));
    for (int32_t t = 0; t < nt; ++t) {
      pool.emplace_back([&]() {
        for (;;) {
          const size_t gi = next.fetch_add(1);
          if (gi >= groups.size()) break;
          solve(gi);
        }
      });
    }
    for (auto& th : pool) th.join();
  }

  if (stats) {
    for (const EngineStats& s : local) {
      stats->groups += s.groups;
      stats->layers += s.layers;
      stats->labelsKept += s.labelsKept;
      stats->labelsDropped += s.labelsDropped;
      stats->maxFrontier = std::max(stats->maxFrontier, s.maxFrontier);
      stats->tableBytes = std::max(stats->tableBytes, s.tableBytes);
      stats->conflicts += s.conflicts;
    }
    // Each group ran in its own workspace; at most as many workspaces were
    // live at once as there were worker threads.  Report the aggregate.
    const int64_t live =
        std::min<int64_t>(threads_, static_cast<int64_t>(local.size()));
    stats->tableBytes *= std::max<int64_t>(1, live);
  }
}

// ---------------------------------------------------------------------------
// Explain
// ---------------------------------------------------------------------------

int Engine::explain(int64_t start, int64_t deadline, int32_t* outp,
                    int64_t capacity, int64_t* outLen) const {
  *outLen = 0;
  if (numOps_ == 0) return 0;
  if (structuralConflict_ >= 0) return CO_ERR_NOT_APPLICABLE;
  if (start < 0 || deadline < 0) return CO_ERR_INVALID;
  if (capacity < numOps_) return CO_ERR_CAPACITY;

  const int64_t base = periodic_ ? (start % shiftPeriod_) : start;
  const int64_t shift =
      periodic_ ? ((start - base) / shiftPeriod_) * shiftPeriod_ : 0;
  const int64_t dLocal = deadline - shift;

  Workspace ws;
  EngineStats st;
  const Status status = runDp(base, dLocal, /*keepHistory=*/true, ws, &st);
  if (status == kResourceLimit) return CO_ERR_MEMORY_LIMIT;
  if (status != kOk ||
      static_cast<int64_t>(ws.histOff.size()) != numOps_) {
    return CO_ERR_NOT_APPLICABLE;
  }
  const int64_t finalOff = ws.histOff[static_cast<size_t>(numOps_ - 1)];
  const int64_t finalCount = static_cast<int64_t>(ws.hist.size()) - finalOff;
  if (finalCount <= 0) return CO_ERR_NOT_APPLICABLE;
  const Label* fin = ws.hist.data() + finalOff;

  int64_t bestIdx = -1;
  int64_t bestCost = kInf;
  int64_t bestFinish = -1;
  for (int64_t i = 0; i < finalCount; ++i) {
    const Label& lb = fin[i];
    if (lb.finish > dLocal) continue;
    if (lb.cost < bestCost ||
        (lb.cost == bestCost &&
         (bestIdx < 0 || lb.finish < bestFinish ||
          (lb.finish == bestFinish && i < bestIdx)))) {
      bestCost = lb.cost;
      bestFinish = lb.finish;
      bestIdx = i;
    }
  }
  if (bestIdx < 0) return CO_ERR_NOT_APPLICABLE;

  int64_t idx = bestIdx;
  for (int64_t layerIdx = numOps_ - 1; layerIdx >= 0; --layerIdx) {
    const Label& lb = ws.hist[static_cast<size_t>(
        ws.histOff[static_cast<size_t>(layerIdx)] + idx)];
    outp[layerIdx] = lb.option;
    if (layerIdx > 0) {
      idx = lb.parent;
      if (idx < 0) return CO_ERR_INTERNAL;
    }
  }
  *outLen = numOps_;
  return 0;
}

// ---------------------------------------------------------------------------
// Global diagnostics
// ---------------------------------------------------------------------------

int64_t Engine::earliestFinish(Reason* why) const {
  if (why) *why = kReasonNone;
  if (numOps_ == 0) return start_;
  if (structuralConflict_ >= 0) {
    if (why) *why = static_cast<Reason>(structuralReason_);
    return -1;
  }
  const int64_t base = periodic_ ? (start_ % shiftPeriod_) : start_;
  const int64_t shift =
      periodic_ ? ((start_ - base) / shiftPeriod_) * shiftPeriod_ : 0;
  Workspace ws;
  EngineStats st;
  const Status status = runDp(base, kMaxTime, /*keepHistory=*/false, ws, &st);
  if (status != kOk) {
    if (why) *why = kReasonDependency;
    return -1;
  }
  reduceFinal(ws.layer, ws.final);
  if (ws.final.empty()) {
    if (why) *why = kReasonDependency;
    return -1;
  }
  return ws.final.front().finish + shift;
}

int64_t Engine::minCost() const {
  if (numOps_ == 0) return 0;
  if (structuralConflict_ >= 0) return -1;
  const int64_t base = periodic_ ? (start_ % shiftPeriod_) : start_;
  Workspace ws;
  EngineStats st;
  const Status status = runDp(base, kMaxTime, /*keepHistory=*/false, ws, &st);
  if (status != kOk) return -1;
  reduceFinal(ws.layer, ws.final);
  if (ws.final.empty()) return -1;
  return ws.final.back().cost;
}

}  // namespace chainopt
