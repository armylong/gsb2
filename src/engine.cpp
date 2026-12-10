// engine.cpp — write path, recovery, flush, compaction, snapshot queries.
//
// Durability and manifest selection:
//  * A manifest's wal_floor means "every WAL record with lsn <= floor is
//    represented by this manifest's segment list". It is computed while
//    holding commit_mu_, so no acknowledged-but-not-in-memory record can be
//    below it.
//  * Recovery selects the newest manifest that verifies *and* whose segment
//    files all exist and agree; it then replays WAL above that floor.
//  * Files are only deleted when no retained (verifying) manifest references
//    them, and WAL files only when their successor start lsn is at or below
//    the *minimum* floor of all retained manifests. Any retained manifest can
//    therefore be selected on a later restart and still reconstruct the exact
//    same state.
//  * Compaction drops a tombstone with lsn T only when every record not in
//    the merge has lsn > T (computed under commit_mu_ + mu_ so in-flight
//    acknowledged writes count), or when every live record is in the merge.
#include "tsdb/engine.h"
#include "tsdb/wal.h"

#include <algorithm>
#include <optional>
#include <map>
#include <utility>

namespace tsdb::detail {

// ---------------------------------------------------------------------------
// MemTable
// ---------------------------------------------------------------------------
void MemTable::Add(const Rec& r) {
  bytes += r.series.size() + 2 * sizeof(int64_t) + 16 +
           (r.value ? r.value->size() : 0);
  ++count;
  min_lsn = std::min(min_lsn, r.lsn);
  max_lsn = std::max(max_lsn, r.lsn);
  Series& s = series[r.series];
  if (r.type == RecType::kPoint) {
    auto it = s.points.find(r.ts);
    if (it == s.points.end()) s.points.emplace(r.ts, r);
    else if (r.lsn > it->second.lsn) it->second = r;  // later write wins
  } else {
    s.tombs.push_back(r);
  }
}

void MemTable::Collect(const std::string& name, int64_t t0, int64_t t1,
                       std::vector<Rec>* out) const {
  auto sit = series.find(name);
  if (sit == series.end()) return;
  const Series& s = sit->second;
  for (auto it = s.points.lower_bound(t0);
       it != s.points.end() && it->first <= t1; ++it)
    out->push_back(it->second);
  for (const auto& t : s.tombs) {
    int64_t end = t.end_ts.value_or(t.ts);
    // Any tombstone whose range intersects the window may hide a point in it.
    if (t.ts <= t1 && end >= t0) out->push_back(t);
  }
}

std::vector<Rec> MemTable::ToRecords() const {
  std::vector<Rec> out;
  out.reserve(count);
  for (const auto& kv : series) {
    for (const auto& pt : kv.second.points) out.push_back(pt.second);
    for (const auto& t : kv.second.tombs) out.push_back(t);
  }
  std::sort(out.begin(), out.end(), RecLess());
  return out;
}

// ---------------------------------------------------------------------------
// Lifetime
// ---------------------------------------------------------------------------
Engine::Engine(const Options& opt, CrashHooks* hooks)
    : opt_(opt), hooks_(hooks) {
  seg_dir_ = opt_.dir + "/segments";
  wal_dir_ = opt_.dir + "/wal";
  meta_dir_ = opt_.dir + "/meta";
}

Engine::~Engine() {
  try {
    Abort();
  } catch (...) {
  }
}

std::unique_ptr<Engine> Engine::Open(const Options& opt, CrashHooks* hooks) {
  std::unique_ptr<Engine> e(new Engine(opt, hooks));
  std::string err;
  e->Recover(&err);
  if (!err.empty()) throw Error(err);
  e->StartWorker();
  return e;
}

void Engine::StartWorker() {
  worker_ = std::thread([this] { WorkerLoop(); });
}

void Engine::SetFailed(const std::string& what) {
  failed_.store(true);
  {
    std::lock_guard<std::mutex> lk(fail_mu_);
    failure_ = what;
  }
  {
    std::unique_lock<std::shared_mutex> lk(mu_);
    flush_requested_ = false;
    idle_ = true;
  }
  cv_idle_.notify_all();
  cv_work_.notify_all();
}

void Engine::ThrowIfFailed() const {
  if (!failed_.load()) return;
  std::string msg;
  {
    std::lock_guard<std::mutex> lk(fail_mu_);
    msg = failure_;
  }
  throw SimulatedCrash(msg);
}

// ---------------------------------------------------------------------------
// Recovery
// ---------------------------------------------------------------------------
namespace {
std::vector<std::pair<uint64_t, std::string>> ManifestFiles(
    const std::string& meta_dir) {
  std::vector<std::string> names;
  fs::List(meta_dir, &names);
  std::vector<std::pair<uint64_t, std::string>> out;
  for (const auto& n : names) {
    uint64_t g = ManifestGenFromName(n);
    if (g != 0) out.emplace_back(g, meta_dir + "/" + n);
  }
  return out;
}

bool SegmentMatches(const std::string& seg_dir, const SegmentInfo& s) {
  std::vector<Rec> recs;
  uint64_t a = 0, b = 0;
  std::string err;
  if (!ReadSegmentFiles(seg_dir, s.id, &recs, &a, &b, &err)) return false;
  return a == s.min_lsn && b == s.max_lsn &&
         recs.size() == static_cast<size_t>(s.n_recs);
}
}  // namespace

void Engine::Recover(std::string* err) {
  if (!fs::Mkdirs(seg_dir_, err) || !fs::Mkdirs(wal_dir_, err) ||
      !fs::Mkdirs(meta_dir_, err))
    return;

  // 0. Torn staging files can never be valid; drop them first.
  {
    std::vector<std::string> ns;
    fs::List(seg_dir_, &ns);
    for (const auto& n : ns)
      if (n.find(".tmp") != std::string::npos) fs::Remove(seg_dir_ + "/" + n);
    ns.clear();
    fs::List(meta_dir_, &ns);
    for (const auto& n : ns)
      if (n.find(".tmp") != std::string::npos) fs::Remove(meta_dir_ + "/" + n);
    ns.clear();
    fs::List(wal_dir_, &ns);
    for (const auto& n : ns) {
      if (n.find(".tmp") != std::string::npos ||
          !(n.rfind("WAL-", 0) == 0 && n.size() == 20))
        fs::Remove(wal_dir_ + "/" + n);
    }
  }

  // 1. Newest fully-verifiable manifest wins; otherwise fall back.
  auto gens = ManifestFiles(meta_dir_);
  std::sort(gens.begin(), gens.end(),
            [](const auto& a, const auto& b) { return a.first > b.first; });
  Manifest chosen;
  for (const auto& gp : gens) {
    VerifiedManifest v = ReadVerifiedManifest(gp.second);
    if (!v.ok) continue;
    bool ok = true;
    for (const auto& s : v.manifest.segments)
      if (!SegmentMatches(seg_dir_, s)) {
        ok = false;
        break;
      }
    if (!ok) continue;
    chosen = v.manifest;
    break;
  }
  {
    std::unique_lock<std::shared_mutex> lk(mu_);
    last_generation_ = chosen.generation;
    wal_floor_ = chosen.wal_floor;
    tombstone_horizon_ = chosen.tombstone_horizon;
    segments_.clear();
    for (const auto& info : chosen.segments) {
      std::vector<Rec> recs;
      uint64_t a = 0, b = 0;
      std::string lerr;
      if (!ReadSegmentFiles(seg_dir_, info.id, &recs, &a, &b, &lerr)) {
        *err = "recovery: unreadable segment " + info.id + ": " + lerr;
        return;
      }
      if (!EnsureIndexFile(seg_dir_, info.id, recs, opt_.fsync_files, Hooks(),
                           &lerr)) {
        *err = "recovery: index rebuild failed: " + lerr;
        return;
      }
      segments_.push_back(MakeSegment(seg_dir_, info, true));
    }
  }

  // 2. Prefix-only WAL replay above the selected floor.
  WalReplay replay = ReplayWal(wal_dir_, wal_floor_);
  std::sort(replay.records.begin(), replay.records.end(),
            [](const Rec& a, const Rec& b) { return a.lsn < b.lsn; });
  if (!replay.corrupt.empty()) {
    *err = "recovery: WAL corruption in " + replay.corrupt.front() +
           " (refusing to truncate acknowledged history)";
    return;
  }
  uint64_t max_lsn = std::max(chosen.last_lsn, replay.max_lsn);
  std::vector<Rec> tail;
  for (const auto& r : replay.records) {
    tail.push_back(r);
    max_lsn = std::max(max_lsn, r.lsn);
  }
  next_lsn_.store(max_lsn + 1);
  // Torn tail files are NOT deleted here. Their good prefix may only be
  // superseded by a *published* manifest; until ReapFiles proves every
  // retained manifest covers it, a fallback restart could still need it.

  // 3. Persist the replayed tail to an L0 segment so later publishes can
  //    raise the floor and retire WAL.
  if (!tail.empty()) {
    auto mt = std::make_shared<MemTable>();
    for (const auto& r : tail) mt->Add(r);
    SegmentInfo info;
    std::string werr;
    if (!WriteTable(mt, 0, &info, &werr)) {
      *err = "recovery: replay flush failed: " + werr;
      return;
    }
    std::unique_lock<std::shared_mutex> lk(mu_);
    segments_.push_back(MakeSegment(seg_dir_, info, true));
    flushes_++;
  }

  // 4. Fresh WAL epoch covering everything after the recovered LSN.
  {
    std::lock_guard<std::mutex> cl(commit_mu_);
    wal_.reset(new Wal(wal_dir_, opt_.fsync_wal_on_commit, opt_.verify_wal_writes));
    std::string werr;
    if (!wal_->Open(next_lsn_.load(), hooks_, &werr)) {
      *err = "recovery: wal open failed: " + werr;
      return;
    }
  }

  // 5. Publish the recovered state. This also reaps orphan segment files and
  //    retires WAL generations whose coverage is now guaranteed.
  Publish();
  if (failed_.load()) {
    std::lock_guard<std::mutex> lk(fail_mu_);
    *err = "recovery: publish failed: " + failure_;
  }
}

// ---------------------------------------------------------------------------
// Write path
// ---------------------------------------------------------------------------
uint64_t Engine::Put(const Point& p) { return PutBatch({p}); }

uint64_t Engine::PutBatch(const std::vector<Point>& points) {
  if (points.empty()) return next_lsn_.load() - 1;
  std::vector<Rec> recs;
  recs.reserve(points.size());
  uint64_t first = 0;
  {
    // WAL bytes must be ordered by LSN, and the in-memory apply must happen
    // before this critical section ends so a concurrent manifest publish
    // never computes a floor over an acknowledged but unapplied record.
    std::lock_guard<std::mutex> cl(commit_mu_);
    ThrowIfFailed();
    first = next_lsn_.load();
    for (size_t i = 0; i < points.size(); ++i) {
      Rec r;
      r.type = RecType::kPoint;
      r.lsn = first + i;
      r.series = points[i].series;
      r.ts = points[i].ts;
      r.value = points[i].value;
      recs.push_back(std::move(r));
    }
    std::string err;
    if (!wal_->Append(recs, &err)) {
      SetFailed(err.empty() ? "wal append failed" : err);
      ThrowIfFailed();
      return 0;
    }
    next_lsn_.store(first + recs.size());
    std::unique_lock<std::shared_mutex> mk(mu_);
    bool need = false;
    for (const auto& r : recs) {
      active_.Add(r);
      if (active_.count >= opt_.flush_entries ||
          active_.bytes >= opt_.memtable_bytes)
        need = true;
    }
    if (need) flush_requested_ = true;
  }
  cv_work_.notify_one();
  return first + recs.size() - 1;
}

uint64_t Engine::DeleteRange(const std::string& series, int64_t t0, int64_t t1) {
  if (t0 > t1) throw Error("DeleteRange: t0 > t1");
  Rec r;
  r.type = RecType::kTomb;
  r.series = series;
  r.ts = t0;
  r.end_ts = t1;
  {
    std::lock_guard<std::mutex> cl(commit_mu_);
    ThrowIfFailed();
    r.lsn = next_lsn_.load();
    std::string err;
    if (!wal_->Append({r}, &err)) {
      SetFailed(err.empty() ? "wal append failed" : err);
      ThrowIfFailed();
      return 0;
    }
    next_lsn_.store(r.lsn + 1);
    std::unique_lock<std::shared_mutex> mk(mu_);
    active_.Add(r);
    if (active_.count >= opt_.flush_entries || active_.bytes >= opt_.memtable_bytes)
      flush_requested_ = true;
  }
  cv_work_.notify_one();
  return r.lsn;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------
std::vector<Point> Engine::Range(const std::string& series, int64_t t0,
                                 int64_t t1) const {
  // Capture (in-memory rows + segment list + reader pin) atomically under the
  // shared lock, then scan immutable segment files without holding it.
  //  * The pin is taken while still holding mu_, so the reaper (which takes
  //    the unique lock) either sees this reader or this reader cannot see the
  //    reaper's retired segment.
  //  * A concurrent flush is never double counted: the table is either in
  //    sealed_/active_ or already in segments_, never both.
  std::vector<Rec> recs;
  std::vector<std::shared_ptr<Segment>> segs;
  // The guard is engaged immediately after the pin is taken so an allocation
  // failure while collecting cannot leak the pin and stall garbage collection.
  std::optional<ReleasePin> release;
  {
    std::shared_lock<std::shared_mutex> lk(mu_);
    active_readers_.fetch_add(1, std::memory_order_acq_rel);
    release.emplace(&active_readers_, [this] { DrainGarbageIfIdle(); });
    active_.Collect(series, t0, t1, &recs);
    for (const auto& mt : sealed_) mt->Collect(series, t0, t1, &recs);
    segs = segments_;
  }
  for (const auto& seg : segs) {
    std::string err;
    if (!seg->Scan(series, t0, t1, &recs, &err)) throw Error("segment scan: " + err);
  }
  recs = MergeRecords(std::move(recs), UINT64_MAX);
  std::vector<Point> out;
  out.reserve(recs.size());
  for (const auto& r : recs)
    if (r.type == RecType::kPoint)
      out.push_back(Point{r.series, r.ts, r.value.value_or(std::string())});
  return out;
}

std::optional<std::string> Engine::Get(const std::string& series,
                                       int64_t ts) const {
  auto pts = Range(series, ts, ts);
  if (pts.empty()) return std::nullopt;
  return pts.front().value;
}

// ---------------------------------------------------------------------------
// Flush and compaction
// ---------------------------------------------------------------------------
bool Engine::WriteTable(const std::shared_ptr<const MemTable>& mt, int level,
                        SegmentInfo* info, std::string* err) {
  std::vector<Rec> recs = mt->ToRecords();
  if (recs.empty()) return false;
  uint64_t mn = UINT64_MAX, mx = 0;
  for (const auto& r : recs) {
    mn = std::min(mn, r.lsn);
    mx = std::max(mx, r.lsn);
  }
  std::string id = NewId(recs.size());
  uint64_t size = 0;
  if (!WriteSegmentFiles(seg_dir_, id, recs, mn, mx, opt_.fsync_files, Hooks(),
                         &size, err))
    return false;
  info->level = level;
  info->id = id;
  info->min_lsn = mn;
  info->max_lsn = mx;
  info->size = size;
  info->n_recs = recs.size();
  info->min_series = recs.front().series;
  info->max_series = recs.back().series;
  return true;
}

void Engine::FlushOnce() {
  std::vector<std::shared_ptr<const MemTable>> tables;
  {
    std::unique_lock<std::shared_mutex> lk(mu_);
    if (active_.count > 0) {
      auto mt = std::make_shared<const MemTable>(std::move(active_));
      active_ = MemTable{};
      sealed_.push_back(mt);
    }
    tables = sealed_;
  }
  std::vector<SegmentInfo> infos;
  for (const auto& mt : tables) {
    if (mt->count == 0) continue;
    SegmentInfo info;
    std::string err;
    if (!WriteTable(mt, 0, &info, &err)) {
      SetFailed("flush: " + err);
      return;
    }
    infos.push_back(info);
  }
  {
    std::unique_lock<std::shared_mutex> lk(mu_);
    for (const auto& info : infos)
      segments_.push_back(MakeSegment(seg_dir_, info, true));
    sealed_.clear();
    flushes_ += infos.size();
  }
  Publish();
  if (failed_.load()) return;
  const size_t kMaxRounds = 64;
  for (size_t round = 0; round < kMaxRounds; ++round) {
    Plan plan;
    if (!SelectCompaction(&plan, false)) break;
    if (!RunCompaction(plan)) break;
  }
}

bool Engine::SelectCompaction(Plan* plan, bool force) const {
  std::shared_lock<std::shared_mutex> lk(mu_);
  plan->victims.clear();
  plan->full = false;
  if (segments_.empty()) return false;
  if (force) {
    if (segments_.size() == 1 && segments_.front()->level() > 0) return false;
    plan->victims = segments_;
    plan->output_level = std::max(0, opt_.max_level - 1);
    plan->full = true;
    return true;
  }
  std::vector<std::shared_ptr<Segment>> l0;
  for (const auto& s : segments_)
    if (s->level() == 0) l0.push_back(s);
  if (l0.size() >= opt_.level0_trigger) {
    std::sort(l0.begin(), l0.end(), [](const auto& a, const auto& b) {
      return a->info().min_lsn < b->info().min_lsn;
    });
    // Merge all of L0 once it crosses the trigger; this keeps the number of
    // overlapping L0 runs bounded without a read-amp explosion.
    plan->victims = l0;
    plan->output_level = std::min(1, std::max(0, opt_.max_level - 1));
    return true;
  }
  for (int lv = 1; lv + 1 < opt_.max_level; ++lv) {
    std::vector<std::shared_ptr<Segment>> at;
    for (const auto& s : segments_)
      if (s->level() == lv) at.push_back(s);
    if (at.size() > opt_.level_fanout && at.size() >= 2) {
      std::sort(at.begin(), at.end(), [](const auto& a, const auto& b) {
        return a->info().min_lsn < b->info().min_lsn;
      });
      plan->victims = at;
      plan->output_level = lv + 1;
      return true;
    }
  }
  return false;
}

bool Engine::RunCompaction(const Plan& plan) {
  if (plan.victims.empty()) return false;
  std::vector<Rec> input;
  uint64_t min_outside = UINT64_MAX;
  {
    std::lock_guard<std::mutex> cl(commit_mu_);
    std::shared_lock<std::shared_mutex> lk(mu_);
    if (failed_.load()) return false;
    std::set<const Segment*> victims;
    for (const auto& v : plan.victims) victims.insert(v.get());
    for (const auto& s : segments_)
      if (!victims.count(s.get())) min_outside = std::min(min_outside, s->info().min_lsn);
    for (const auto& mt : sealed_)
      if (mt->count > 0) min_outside = std::min(min_outside, mt->min_lsn);
    if (active_.count > 0) min_outside = std::min(min_outside, active_.min_lsn);
  }
  for (const auto& v : plan.victims) {
    std::vector<Rec> recs;
    std::string err;
    if (!v->AllRecords(&recs, &err)) {
      SetFailed("compaction read: " + err);
      return false;
    }
    input.insert(input.end(), recs.begin(), recs.end());
  }
  // A tombstone with lsn T is droppable when every record outside the merge
  // has lsn > T, i.e. T <= min_outside - 1. With nothing outside, all records
  // the tombstone could hide are in the merge, so drop everything.
  uint64_t drop_below =
      (min_outside == UINT64_MAX)
          ? UINT64_MAX
          : (min_outside == 0 ? 0 : min_outside - 1);
  std::vector<Rec> merged = MergeRecords(std::move(input), drop_below);
  uint64_t mn = UINT64_MAX, mx = 0;
  for (const auto& r : merged) {
    mn = std::min(mn, r.lsn);
    mx = std::max(mx, r.lsn);
  }
  if (merged.empty()) mn = mx = 0;
  std::string id = NewId(merged.size());
  uint64_t size = 0;
  std::string err;
  if (!WriteSegmentFiles(seg_dir_, id, merged, mn, mx, opt_.fsync_files, Hooks(),
                         &size, &err)) {
    SetFailed("compaction write: " + err);
    return false;
  }
  {
    std::unique_lock<std::shared_mutex> lk(mu_);
    std::set<const Segment*> victims;
    for (const auto& v : plan.victims) victims.insert(v.get());
    std::vector<std::shared_ptr<Segment>> keep;
    for (const auto& s : segments_)
      if (!victims.count(s.get())) keep.push_back(s);
    SegmentInfo info;
    info.level = plan.output_level;
    info.id = id;
    info.min_lsn = mn;
    info.max_lsn = mx;
    info.size = size;
    info.n_recs = merged.size();
    info.min_series = merged.empty() ? std::string() : merged.front().series;
    info.max_series = merged.empty() ? std::string() : merged.back().series;
    keep.push_back(MakeSegment(seg_dir_, info, true));
    segments_.swap(keep);
    if (drop_below != UINT64_MAX)
      tombstone_horizon_ = std::max(tombstone_horizon_, drop_below);
    compactions_++;
  }
  Publish();
  return !failed_.load();
}

void Engine::Publish() {
  Manifest m;
  uint64_t floor;
  {
    // commit_mu_ makes the floor exact: every acknowledged WAL record has
    // already been applied to active_/sealed_ under the same lock.
    std::lock_guard<std::mutex> cl(commit_mu_);
    std::shared_lock<std::shared_mutex> lk(mu_);
    if (failed_.load()) return;
    m.generation = last_generation_ + 1;
    m.last_lsn = next_lsn_.load() - 1;
    floor = m.last_lsn;
    if (active_.count > 0) floor = std::min(floor, active_.min_lsn - 1);
    for (const auto& mt : sealed_)
      if (mt->count > 0) floor = std::min(floor, mt->min_lsn - 1);
    m.wal_floor = floor;
    m.tombstone_horizon = tombstone_horizon_;
    for (const auto& s : segments_) m.segments.push_back(s->info());
  }
  std::sort(m.segments.begin(), m.segments.end(),
            [](const SegmentInfo& a, const SegmentInfo& b) {
              if (a.level != b.level) return a.level < b.level;
              if (a.min_lsn != b.min_lsn) return a.min_lsn < b.min_lsn;
              return a.id < b.id;
            });
  std::string serr;
  if (!WriteManifestFile(meta_dir_, m, opt_.fsync_files, Hooks(), &serr)) {
    SetFailed("manifest: " + serr);
    return;
  }
  {
    std::unique_lock<std::shared_mutex> lk(mu_);
    last_generation_ = std::max(last_generation_, m.generation);
    wal_floor_ = std::max(wal_floor_, m.wal_floor);
  }
  ReapFiles();
}

void Engine::ReapFiles() {
  // Step 1: retire segment ids the just-published manifest no longer
  // references. They are recorded as garbage rather than deleted at once,
  // because a query snapshot may still hold a shared_ptr whose records were
  // not yet loaded from disk.
  uint64_t min_floor = UINT64_MAX;
  {
    std::unique_lock<std::shared_mutex> lk(mu_);
    std::set<std::string> live;
    for (const auto& s : segments_) live.insert(s->info().id);
    // Retained manifests protect their segments for fallback selection.
    std::vector<std::pair<uint64_t, std::string>> mans = ManifestFiles(meta_dir_);
    std::sort(mans.begin(), mans.end(),
              [](const auto& a, const auto& b) { return a.first > b.first; });
    size_t kept = 0;
    for (const auto& mp : mans) {
      if (kept >= opt_.manifest_retain) {
        fs::Remove(mp.second);
        continue;
      }
      VerifiedManifest v = ReadVerifiedManifest(mp.second);
      if (!v.ok) {
        fs::Remove(mp.second);  // corrupt: unreachable, safe to drop
        continue;
      }
      ++kept;
      for (const auto& si : v.manifest.segments) live.insert(si.id);
      min_floor = std::min(min_floor, v.manifest.wal_floor);
    }
    std::vector<std::string> names;
    fs::List(seg_dir_, &names);
    for (const auto& n : names) {
      if (n.find(".tmp") != std::string::npos) {
        fs::Remove(seg_dir_ + "/" + n);
        continue;
      }
      std::string base;
      if (n.size() > 4 && n.compare(n.size() - 4, 4, ".sst") == 0)
        base = n.substr(0, n.size() - 4);
      else if (n.size() > 4 && n.compare(n.size() - 4, 4, ".idx") == 0)
        base = n.substr(0, n.size() - 4);
      else continue;
      if (!live.count(base)) garbage_ids_.push_back(base);
    }
    garbage_pending_ = !garbage_ids_.empty();
  }
  // WAL files may be deleted once their successor starts at or below the
  // minimum wal_floor of every retained manifest: any retained manifest can
  // then be paired with the surviving WAL to rebuild the same state.
  // commit_mu_ is taken with mu_ released: the write path takes them in the
  // opposite nesting, and holding both here would deadlock.
  if (min_floor != UINT64_MAX) {
    std::string keep;
    std::lock_guard<std::mutex> cl(commit_mu_);
    if (wal_) {
      keep = wal_->path();
      CollectWalGarbage(wal_dir_, min_floor, keep);
    }
  }
  DrainGarbageIfIdle();
}

void Engine::DrainGarbageIfIdle() const {
  if (active_readers_.load(std::memory_order_acquire) != 0) return;
  std::vector<std::string> ids;
  {
    std::unique_lock<std::shared_mutex> lk(mu_);
    if (!garbage_pending_) return;
    // Re-check under the lock: a reader may have pinned between the atomic
    // read above and this acquisition. If so, leave the garbage for its
    // unpin to drain; it will call us again.
    if (active_readers_.load(std::memory_order_acquire) != 0) return;
    ids.swap(garbage_ids_);
    garbage_pending_ = false;
  }
  for (const auto& id : ids) {
    fs::Remove(seg_dir_ + "/" + SegDataName(id));
    fs::Remove(seg_dir_ + "/" + SegIndexName(id));
  }
}

// ---------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------
void Engine::WorkerLoop() {
  std::unique_lock<std::shared_mutex> lk(mu_);
  while (true) {
    cv_work_.wait(lk, [this] {
      return stop_ || flush_requested_ || failed_.load();
    });
    if (stop_) break;
    lk.unlock();
    // Lock order op_mu_ -> mu_, never the reverse, so shutdown (which takes
    // op_mu_ then releases it before joining) cannot deadlock here.
    {
      std::lock_guard<std::mutex> op(op_mu_);
      bool stopping;
      {
        std::unique_lock<std::shared_mutex> il(mu_);
        stopping = stop_;
        if (!stopping) {
          flush_requested_ = false;
          idle_ = false;
        }
      }
      if (!stopping && !closed_) FlushOnce();
      {
        std::unique_lock<std::shared_mutex> il(mu_);
        idle_ = true;
      }
    }
    cv_idle_.notify_all();
    lk.lock();
  }
  idle_ = true;
  cv_idle_.notify_all();
}

void Engine::Flush() {
  std::lock_guard<std::mutex> op(op_mu_);
  if (closed_) return;
  {
    std::unique_lock<std::shared_mutex> lk(mu_);
    idle_ = false;
    flush_requested_ = false;
  }
  FlushOnce();
  {
    std::unique_lock<std::shared_mutex> lk(mu_);
    idle_ = true;
  }
  cv_idle_.notify_all();
}

void Engine::CompactAll() {
  std::lock_guard<std::mutex> op(op_mu_);
  if (closed_) return;
  {
    std::unique_lock<std::shared_mutex> lk(mu_);
    idle_ = false;
    flush_requested_ = false;
  }
  FlushOnce();
  Plan plan;
  if (SelectCompaction(&plan, /*force=*/true)) RunCompaction(plan);
  {
    std::unique_lock<std::shared_mutex> lk(mu_);
    idle_ = true;
  }
  cv_idle_.notify_all();
}

void Engine::WaitIdle() {
  std::unique_lock<std::shared_mutex> lk(mu_);
  cv_idle_.wait(lk, [this] { return idle_ || failed_.load(); });
}

void Engine::Close() {
  {
    std::lock_guard<std::mutex> op(op_mu_);
    if (closed_) return;
    {
      std::unique_lock<std::shared_mutex> lk(mu_);
      idle_ = false;
      flush_requested_ = false;
    }
    FlushOnce();  // op_mu_ held; any error is captured by SetFailed
    closed_ = true;
  }  // release op_mu_ before joining: the worker may be waiting for it
  ShutdownWorker();
}

void Engine::Abort() {
  {
    std::lock_guard<std::mutex> op(op_mu_);
    if (closed_) return;
    closed_ = true;  // future maintenance calls become no-ops
  }
  ShutdownWorker();
}

void Engine::ShutdownWorker() {
  {
    std::unique_lock<std::shared_mutex> lk(mu_);
    stop_ = true;
    idle_ = true;
  }
  cv_work_.notify_all();
  if (worker_.joinable() && worker_.get_id() != std::this_thread::get_id())
    worker_.join();
  std::lock_guard<std::mutex> cl(commit_mu_);
  if (wal_) wal_->Close();
}

// ---------------------------------------------------------------------------
// Introspection
// ---------------------------------------------------------------------------
Stats Engine::GetStats() const {
  Stats st;
  std::shared_lock<std::shared_mutex> lk(mu_);
  st.last_lsn = next_lsn_.load() - 1;
  st.wal_floor = wal_floor_;
  st.synced_lsn = st.last_lsn;
  st.memtable_records = active_.count;
  for (const auto& mt : sealed_) st.sealed_records += mt->count;
  st.total_segments = segments_.size();
  st.flushes = flushes_;
  st.compactions = compactions_;
  std::map<int, LevelStat> by_level;
  std::map<int, std::pair<uint64_t, uint64_t>> recs_by_level;
  for (const auto& s : segments_) {
    LevelStat& ls = by_level[s->level()];
    ls.level = s->level();
    ls.segments++;
    ls.bytes += s->info().size;
    ls.records += s->info().n_recs;
  }
  for (const auto& kv : by_level) st.levels.push_back(kv.second);
  return st;
}

std::vector<SegmentInfo> Engine::SegmentsForTest() const {
  std::shared_lock<std::shared_mutex> lk(mu_);
  std::vector<SegmentInfo> out;
  for (const auto& s : segments_) out.push_back(s->info());
  return out;
}

std::vector<std::string> Engine::ManifestFilesForTest() const {
  auto mans = ManifestFiles(meta_dir_);
  std::sort(mans.begin(), mans.end());
  std::vector<std::string> out;
  for (const auto& m : mans) out.push_back(m.second);
  return out;
}

}  // namespace tsdb::detail
