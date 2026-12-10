// crash_sim.cpp — independent crash-injection harness.
//
// Drives a randomized workload against the public API, arms crash hooks that
// truncate or bit-flip a chosen durable file at an arbitrary byte offset, then
// abandons the handle (crash semantics) and reopens. After every restart the
// full contents are compared with an in-memory oracle that recorded exactly
// the operations the store acknowledged; then compaction and range scans run
// again to prove no ghost / resurrected data exists.
//
// Injection modes:
//   truncate-before  hook returns -1 mid-write, leaving a torn temp file
//   truncate-after   hook truncates the finalised file to an arbitrary offset
//   bitflip          one bit of a chunk is inverted before it lands on disk
#include "model.h"
#include "tsdb/internal.h"
#include "tsdb/tsdb.h"

#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <random>
#include <string>
#include <vector>

namespace {
int g_failed = 0;
int g_fired = 0;

#define REQUIRE(cond)                                                      \
  do {                                                                     \
    if (!(cond)) {                                                         \
      std::fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); \
      ++g_failed;                                                          \
    }                                                                      \
  } while (0)

std::string g_dir;

void FreshDir(const std::string& tag) {
  g_dir = "/tmp/tsdb_crash_" + tag + "_" + std::to_string(getpid());
  std::system(("rm -rf '" + g_dir + "'").c_str());
}

tsdb::Options Opts() {
  tsdb::Options o;
  o.dir = g_dir;
  o.memtable_bytes = 4u << 10;
  o.flush_entries = 48;
  o.level0_trigger = 2;
  o.level_fanout = 3;
  o.full_merge_threshold = 8;
  o.manifest_retain = 5;
  o.fsync_wal_on_commit = true;
  o.fsync_files = true;
  return o;
}

enum class Mode { kTruncateBefore, kTruncateAfter, kBitFlip };

struct Injection {
  Mode mode = Mode::kTruncateAfter;
  std::string kind;  // "sst", "idx", "manifest", "wal", "any"
  uint64_t chunk_index = 0;   // for before/flip: which chunk to hit
  uint64_t target_byte = 0;   // for truncate-after: absolute offset
  bool flip_low = true;
  bool armed = true;
  std::atomic<bool> fired{false};
};

bool KindMatches(const std::string& path, const std::string& kind) {
  if (kind == "any") return true;
  // Staged files arrive as "<name>.tmp"; strip that before classifying.
  std::string p = path;
  if (p.size() > 4 && p.compare(p.size() - 4, 4, ".tmp") == 0)
    p.resize(p.size() - 4);
  size_t n = p.size();
  if (kind == "sst") return n > 4 && p.compare(n - 4, 4, ".sst") == 0;
  if (kind == "idx") return n > 4 && p.compare(n - 4, 4, ".idx") == 0;
  if (kind == "manifest") return p.find("/meta/MANIFEST-") != std::string::npos;
  if (kind == "wal") return p.find("/wal/WAL-") != std::string::npos;
  return false;
}

class Driver {
 public:
  Driver(model::Reference* ref, Injection* inj)
      : ref_(ref), inj_(inj), rng_(1234567) {}

  bool DoOne() {
    // Runs one workload step. Returns false when the store signalled a crash.
    int op = static_cast<int>(rng_() % 100);
    std::string s = "s" + std::to_string(rng_() % 5);
    int64_t ts = static_cast<int64_t>(rng_() % 600);
    try {
      if (op < 60) {
        std::string v = "v" + std::to_string(++counter_);
        db_->Put(s, ts, v);
        ref_->Put(s, ts, v);
      } else if (op < 75) {
        int64_t lo = ts;
        int64_t hi = lo + static_cast<int64_t>(rng_() % 80);
        db_->DeleteRange(s, lo, hi);
        ref_->Delete(s, lo, hi);
      } else if (op < 82) {
        std::vector<tsdb::Point> batch;
        for (int i = 0; i < 20; ++i) {
          int64_t bts = static_cast<int64_t>(rng_() % 600);
          batch.push_back({s, bts, "b" + std::to_string(++counter_)});
        }
        // Oracle is updated only after the batch is acknowledged.
        db_->PutBatch(batch);
        for (const auto& p : batch) ref_->Put(p.series, p.ts, p.value);
      } else if (op < 90) {
        db_->Flush();
      } else if (op < 96) {
        db_->CompactAll();
      } else {
        db_->WaitIdle();
      }
    } catch (const tsdb::SimulatedCrash&) {
      return false;
    } catch (const std::exception& e) {
      std::fprintf(stderr, "unexpected exception: %s\n", e.what());
      return false;
    }
    return true;
  }

  void Open() {
    db_ = tsdb::DB::Open(Opts(), &hooks_);
    hooks_.before_write = [this](const std::string& path, uint64_t off,
                                 std::string* chunk) -> int64_t {
      if (!inj_->armed || !KindMatches(path, inj_->kind)) return chunk->size();
      size_t idx = chunk_index_[path]++;
      if (inj_->mode == Mode::kBitFlip && idx == inj_->chunk_index) {
        uint64_t within = inj_->target_byte % chunk->size();
        (*chunk)[within] ^= inj_->flip_low ? 0x01 : 0x80;
        inj_->armed = false;
        inj_->fired = true;
        return chunk->size();
      }
      if (inj_->mode == Mode::kTruncateBefore && idx == inj_->chunk_index) {
        uint64_t within = inj_->target_byte % chunk->size();
        if (within == 0) {
          inj_->armed = false;
          inj_->fired = true;
          return -1;  // crash exactly before this chunk
        }
        chunk->resize(within);  // torn: write partial chunk, then crash
        inj_->armed = false;
        inj_->fired = true;
        return static_cast<int64_t>(within);
      }
      return chunk->size();
    };
    hooks_.after_sync = [this](const std::string& path, uint64_t* truncate_to) {
      if (!inj_->armed || !KindMatches(path, inj_->kind)) return;
      if (inj_->mode != Mode::kTruncateAfter) return;
      uint64_t size = tsdb::detail::fs::Size(path);
      if (size == 0) return;
      *truncate_to = inj_->target_byte % size;
      inj_->armed = false;
      inj_->fired = true;
    };
  }

  void Crash() {
    if (db_) {
      db_->Abort();
      db_.reset();
    }
  }

  int64_t counter_ = 0;

 private:
  model::Reference* ref_;
  Injection* inj_;
  std::mt19937_64 rng_;
  tsdb::CrashHooks hooks_;
  std::map<std::string, size_t> chunk_index_;
  std::unique_ptr<tsdb::DB> db_;
};

// Full-space comparison against the oracle, both right after recovery and
// after a full compaction (the ghost-resurrection check).
int VerifyAll(tsdb::DB* db, model::Reference* ref, const char* phase) {
  int bad = 0;
  for (int si = 0; si < 5; ++si) {
    std::string s = "s" + std::to_string(si);
    auto got = db->Range(s, -1, 10000);
    auto want = ref->Range(s, -1, 10000);
    bool equal = got.size() == want.size();
    if (equal) {
      for (size_t k = 0; k < got.size(); ++k)
        if (got[k].ts != want[k].ts || got[k].value != want[k].value) {
          equal = false;
          break;
        }
    }
    if (!equal) {
      if (++bad <= 3)
        std::fprintf(stderr,
                     "MISMATCH[%s] series=%s got=%zu want=%zu\n", phase,
                     s.c_str(), got.size(), want.size());
    }
  }
  return bad;
}

struct Scenario {
  Mode mode;
  std::string kind;
  uint64_t chunk_index;
  uint64_t target_byte;
  uint64_t seed;
};

void RunScenario(const Scenario& sc) {
  FreshDir("sim");
  model::Reference ref;
  Injection inj;
  inj.mode = sc.mode;
  inj.kind = sc.kind;
  inj.chunk_index = sc.chunk_index;
  inj.target_byte = sc.target_byte;

  uint32_t steps_until_fire = 0;
  {
    Driver d(&ref, &inj);
    d.Open();
    // WARMUP: deterministic volume so every injection geometry is reachable.
    for (int i = 0; i < 260; ++i) {
      if (!d.DoOne()) break;
      if (inj.fired.load()) break;
    }
    // Retry the injection target until the workload produces enough chunks:
    // a chunk index beyond the files touched so far would never fire.
    for (int attempt = 0; attempt < 6 && !inj.fired.load() && inj.chunk_index > 0;
         ++attempt) {
      inj.chunk_index = inj.chunk_index > 0 ? inj.chunk_index - 1 : 0;
      for (int i = 0; i < 100; ++i) {
        if (!d.DoOne()) break;
        if (inj.fired.load()) break;
      }
    }
    if (sc.target_byte > 4096) inj.target_byte %= 4096;
    // Keep running until the injection fires or a fixed budget elapses.
    for (int i = 0; i < 400; ++i) {
      if (!d.DoOne()) break;  // crash signalled through an exception
      if (inj.fired.load()) {
        // The crash may have been triggered inside maintenance; a subsequent
        // write surfaces the failure.
        for (int k = 0; k < 3; ++k) {
          try {
            d.DoOne();
          } catch (...) {
            break;
          }
          if (!inj.fired.load()) break;
        }
      }
      if (inj.fired.load() && !d.DoOne()) break;
      if (inj.fired.load()) break;
    }
    steps_until_fire = static_cast<uint32_t>(ref.Range("s0", -1, 10000).size());
    g_fired += inj.fired.load() ? 1 : 0;
    if (!inj.fired.load() && sc.kind != "manifest-skip") {
      // The workload never reached a matching write target: the scenario
      // proved nothing. Count it as a harness miss rather than a pass.
      std::fprintf(stderr,
                   "NO-INJECTION mode=%d kind=%s chunk=%llu byte=%llu\n",
                   static_cast<int>(sc.mode), sc.kind.c_str(),
                   (unsigned long long)sc.chunk_index,
                   (unsigned long long)sc.target_byte);
      ++g_failed;
    }
    d.Crash();
  }

  // Reopen (hooks disarmed) and validate.
  tsdb::Options o = Opts();
  auto db = tsdb::DB::Open(o);
  int bad = VerifyAll(db.get(), &ref, "recover");
  if (bad) {
    std::fprintf(stderr, "  scenario seed=%llu mode=%d kind=%s chunk=%llu byte=%llu\n",
                 (unsigned long long)sc.seed, static_cast<int>(sc.mode),
                 sc.kind.c_str(), (unsigned long long)sc.chunk_index,
                 (unsigned long long)sc.target_byte);
    g_failed += bad;
  }
  // Trigger compaction and scan again: recovery must not leave ghosts behind.
  db->CompactAll();
  db->Flush();
  db->WaitIdle();
  bad = VerifyAll(db.get(), &ref, "post-compact");
  if (bad) {
    std::fprintf(stderr, "  post-compact mismatch scenario seed=%llu\n",
                 (unsigned long long)sc.seed);
    g_failed += bad;
  }
  db->Close();
  // Third reopen validates the post-compaction manifest itself.
  auto db2 = tsdb::DB::Open(o);
  bad = VerifyAll(db2.get(), &ref, "reopen2");
  g_failed += bad;
  db2->Close();
  (void)steps_until_fire;
}

}  // namespace

int main(int argc, char** argv) {
  // The simulator is also usable as a standalone tool:
  //   crash_sim --mode truncate-after --kind manifest --chunk 0 --byte 37
  Mode mode = Mode::kTruncateAfter;
  std::string kind = "any";
  uint64_t chunk = 0, byte = 0;
  int scenarios = 40;
  for (int i = 1; i < argc; ++i) {
    if (!std::strcmp(argv[i], "--mode") && i + 1 < argc) {
      std::string m = argv[++i];
      if (m == "truncate-before") mode = Mode::kTruncateBefore;
      else if (m == "truncate-after") mode = Mode::kTruncateAfter;
      else if (m == "bitflip") mode = Mode::kBitFlip;
    } else if (!std::strcmp(argv[i], "--kind") && i + 1 < argc) {
      kind = argv[++i];
    } else if (!std::strcmp(argv[i], "--chunk") && i + 1 < argc) {
      chunk = std::strtoull(argv[++i], nullptr, 10);
    } else if (!std::strcmp(argv[i], "--byte") && i + 1 < argc) {
      byte = std::strtoull(argv[++i], nullptr, 10);
    } else if (!std::strcmp(argv[i], "--scenarios") && i + 1 < argc) {
      scenarios = static_cast<int>(std::strtoul(argv[++i], nullptr, 10));
    }
  }

  std::vector<Scenario> plan;
  std::mt19937_64 rng(0xC0FFEE);
  const std::vector<std::string> kinds = {"sst", "idx", "manifest", "wal", "any"};
  const Mode modes[3] = {Mode::kTruncateBefore, Mode::kTruncateAfter,
                         Mode::kBitFlip};
  if (kind != "any" || chunk || byte) {
    plan.push_back({mode, kind, chunk, byte, 1});
  } else {
    for (int i = 0; i < scenarios; ++i) {
      Scenario sc;
      sc.mode = modes[rng() % 3];
      sc.kind = kinds[rng() % kinds.size()];
      sc.chunk_index = rng() % 6;
      sc.target_byte = rng() % 2048;
      sc.seed = rng();
      plan.push_back(sc);
    }
  }

  for (const auto& sc : plan) RunScenario(sc);
  if (g_failed) {
    std::fprintf(stderr, "crash_sim: %d failures\n", g_failed);
    return 1;
  }
  std::printf("crash_sim: %zu scenarios passed, %d injections fired\n",
              plan.size(), g_fired);
  return 0;
}
