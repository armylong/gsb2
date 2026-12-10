// test_model.cpp — randomized differential test against an in-memory oracle
// with concurrent writers, flushes, compactions and 100k+ range queries.
#include "model.h"

#include <unistd.h>

#include <atomic>
#include <chrono>
#include <cstdio>
#include <mutex>
#include <random>
#include <thread>
#include <vector>

namespace {
int g_failed = 0;
std::mutex g_fail_mu;

#define CHECK(cond)                                                        \
  do {                                                                     \
    if (!(cond)) {                                                         \
      std::lock_guard<std::mutex> lk(g_fail_mu);                            \
      if (g_failed++ < 50)                                                 \
        std::fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); \
    }                                                                      \
  } while (0)

std::string FreshDir(const std::string& name) {
  std::string dir = "/tmp/tsdb_model_" + name + "_" + std::to_string(getpid());
  std::system(("rm -rf '" + dir + "'").c_str());
  return dir;
}

tsdb::Options SmallOpts(const std::string& dir) {
  tsdb::Options o;
  o.dir = dir;
  o.memtable_bytes = 8u << 10;   // force frequent flushes
  o.flush_entries = 64;
  o.level0_trigger = 2;
  o.level_fanout = 3;
  o.full_merge_threshold = 10;
  o.manifest_retain = 6;
  return o;
}

// Sequential phase: build a history then verify every range query.
void TestSequentialHistory() {
  auto dir = FreshDir("seq");
  auto db = tsdb::DB::Open(SmallOpts(dir));
  model::Reference ref;
  std::mt19937 rng(12345);
  const int kSeries = 6;
  const int kTs = 4000;
  std::vector<std::string> names = {"a", "b", "c", "d", "e", "f"};

  for (int step = 0; step < 30000; ++step) {
    int op = static_cast<int>(rng() % 10);
    std::string s = names[rng() % kSeries];
    int64_t ts = static_cast<int64_t>(rng() % kTs);
    if (op < 7) {
      std::string v = "v" + std::to_string(step);
      db->Put(s, ts, v);
      ref.Put(s, ts, v);
    } else if (op < 9) {
      int64_t lo = static_cast<int64_t>(rng() % kTs);
      int64_t hi = lo + static_cast<int64_t>(rng() % 200);
      db->DeleteRange(s, lo, hi);
      ref.Delete(s, lo, hi);
    } else {
      // Backfill deliberately in already-covered territory.
      int64_t b = static_cast<int64_t>(rng() % kTs);
      std::string v = "backfill" + std::to_string(step);
      db->Put(s, b, v);
      ref.Put(s, b, v);
    }
    if (step % 997 == 0) {
      db->Flush();
      db->WaitIdle();
    }
  }
  db->Flush();
  db->CompactAll();
  db->WaitIdle();

  // 100k+ randomized window scans against the oracle.
  int mismatches = 0;
  for (int i = 0; i < 120000; ++i) {
    std::string s = names[rng() % kSeries];
    int64_t t0 = static_cast<int64_t>(rng() % kTs);
    int64_t t1 = t0 + static_cast<int64_t>(rng() % 1200);
    auto got = db->Range(s, t0, t1);
    auto want = ref.Range(s, t0, t1);
    bool equal = got.size() == want.size();
    if (equal) {
      for (size_t k = 0; k < got.size(); ++k)
        if (got[k].ts != want[k].ts || got[k].value != want[k].value) {
          equal = false;
          break;
        }
    }
    if (!equal) {
      if (++mismatches <= 5)
        std::fprintf(stderr, "mismatch series=%s [%lld,%lld] got=%zu want=%zu\n",
                     s.c_str(), (long long)t0, (long long)t1, got.size(),
                     want.size());
    }
  }
  CHECK(mismatches == 0);
  std::printf("sequential: %d mismatches over 120k queries, segs=%zu\n",
              mismatches, db->GetStats().total_segments);
  db->Close();

  // Reopen and re-verify a sample: recovery must not change visibility.
  auto db2 = tsdb::DB::Open(SmallOpts(dir));
  mismatches = 0;
  for (int i = 0; i < 20000; ++i) {
    std::string s = names[rng() % kSeries];
    int64_t t0 = static_cast<int64_t>(rng() % kTs);
    int64_t t1 = t0 + static_cast<int64_t>(rng() % 1200);
    auto got = db2->Range(s, t0, t1);
    auto want = ref.Range(s, t0, t1);
    bool equal = got.size() == want.size();
    if (equal) {
      for (size_t k = 0; k < got.size(); ++k)
        if (got[k].ts != want[k].ts || got[k].value != want[k].value) equal = false;
    }
    if (!equal) ++mismatches;
  }
  CHECK(mismatches == 0);
  std::printf("reopen: %d mismatches over 20k queries\n", mismatches);
  db2->Close();
}

// Concurrent phase: one committer owns LSNs (single writer) but many readers
// scan while flushes and compactions run, then the same oracle is checked.
void TestConcurrentReaders() {
  auto dir = FreshDir("conc");
  auto db = tsdb::DB::Open(SmallOpts(dir));
  model::Reference ref;
  std::mt19937 rng(777);
  std::vector<std::string> names = {"p", "q", "r", "s"};
  const int kTs = 3000;

  // Seed history.
  for (int step = 0; step < 8000; ++step) {
    std::string s = names[rng() % names.size()];
    int64_t ts = static_cast<int64_t>(rng() % kTs);
    if (step % 10 == 0) {
      int64_t lo = static_cast<int64_t>(rng() % kTs);
      db->DeleteRange(s, lo, lo + 300);
      ref.Delete(s, lo, lo + 300);
    } else {
      std::string v = "v" + std::to_string(step);
      db->Put(s, ts, v);
      ref.Put(s, ts, v);
    }
  }

  std::atomic<bool> stop{false};
  std::atomic<uint64_t> reads{0};
  std::vector<std::thread> readers;
  for (int t = 0; t < 6; ++t) {
    readers.emplace_back([&, t] {
      std::mt19937 r(t * 999 + 5);
      while (!stop.load()) {
        std::string s = names[r() % names.size()];
        int64_t t0 = static_cast<int64_t>(r() % kTs);
        int64_t t1 = t0 + static_cast<int64_t>(r() % 800);
        // The dataset is frozen at seed time, so results are deterministic.
        auto got = db->Range(s, t0, t1);
        auto want = ref.Range(s, t0, t1);
        bool equal = got.size() == want.size();
        if (equal) {
          for (size_t k = 0; k < got.size(); ++k)
            if (got[k].ts != want[k].ts || got[k].value != want[k].value) equal = false;
        }
        if (!equal) {
          std::lock_guard<std::mutex> lk(g_fail_mu);
          if (g_failed++ < 3) {
            std::fprintf(stderr, "CONC mismatch %s [%lld,%lld] got=%zu want=%zu\n",
                         s.c_str(), (long long)t0, (long long)t1, got.size(),
                         want.size());
            for (size_t k = 0; k < got.size() && k < 5; ++k)
              std::fprintf(stderr, "  got %lld=%s\n", (long long)got[k].ts,
                           got[k].value.c_str());
            for (size_t k = 0; k < want.size() && k < 5; ++k)
              std::fprintf(stderr, "  want %lld=%s\n", (long long)want[k].ts,
                           want[k].value.c_str());
          }
        }
        reads.fetch_add(1);
      }
    });
  }
  // Maintenance churn during reads.
  for (int i = 0; i < 30; ++i) {
    db->Flush();
    if (i % 5 == 0) db->CompactAll();
    std::this_thread::sleep_for(std::chrono::milliseconds(3));
  }
  db->WaitIdle();
  stop.store(true);
  for (auto& th : readers) th.join();
  CHECK(g_failed == 0);
  std::printf("concurrent: %llu deterministic reads during %zu segments\n",
              (unsigned long long)reads.load(), db->GetStats().total_segments);
  db->Close();
}

}  // namespace

int main() {
  TestSequentialHistory();
  TestConcurrentReaders();
  if (g_failed) {
    std::fprintf(stderr, "%d failures\n", g_failed);
    return 1;
  }
  std::printf("model: all tests passed\n");
  return 0;
}
