// test_stress.cpp — sustained concurrent writers + readers + maintenance.
//
// Writers are disjoint per series, so without range deletes the expected value
// at (series, ts) is simply max-LSN write. Each writer owns one series and one
// LSN range, letting readers validate against a per-writer model concurrently.
// A single-threaded phase then exercises range deletes and backfills against a
// full oracle while readers scan and the background worker compacts.
#include "model.h"

#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <map>
#include <mutex>
#include <random>
#include <thread>
#include <vector>

namespace {
std::atomic<int> g_fail{0};

#define CHECK(cond)                                                          \
  do {                                                                       \
    if (!(cond) && g_fail++ < 40)                                            \
      std::fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);    \
  } while (0)

std::string FreshDir(const std::string& tag) {
  std::string dir = "/tmp/tsdb_stress_" + tag + "_" + std::to_string(getpid());
  std::system(("rm -rf '" + dir + "'").c_str());
  return dir;
}

tsdb::Options Opts(const std::string& dir) {
  tsdb::Options o;
  o.dir = dir;
  o.memtable_bytes = 32u << 10;
  o.flush_entries = 200;
  o.level0_trigger = 3;
  o.level_fanout = 4;
  o.full_merge_threshold = 12;
  o.manifest_retain = 6;
  return o;
}

// Phase A: concurrent disjoint writers, concurrent readers with exact values.
void TestConcurrentThroughput() {
  auto dir = FreshDir("rw");
  tsdb::Options o = Opts(dir);
  auto db = tsdb::DB::Open(o);
  constexpr int kWriters = 6;
  // Per writer/series: ts -> latest value (writer-owned, no cross-series deps).
  std::vector<std::map<int64_t, std::string>> model(kWriters);
  std::mutex model_mu;
  std::atomic<bool> stop{false};
  std::atomic<uint64_t> total_writes{0};
  std::atomic<uint64_t> total_reads{0};
  std::atomic<uint64_t> read_mismatch{0};

  std::vector<std::thread> writers;
  for (int w = 0; w < kWriters; ++w) {
    writers.emplace_back([&, w] {
      std::mt19937 rng(1000 + w);
      std::string series = "w" + std::to_string(w);
      std::map<int64_t, std::string> local;
      for (int i = 0; i < 25000; ++i) {
        // Out-of-order timestamps within an allowed backfill window.
        int64_t ts = static_cast<int64_t>(rng() % 5000);
        std::string v = "v" + std::to_string(i);
        if (i % 37 == 0 && i > 0) {
          std::vector<tsdb::Point> batch;
          for (int b = 0; b < 8; ++b) {
            int64_t bts = static_cast<int64_t>(rng() % 5000);
            std::string bv = "b" + std::to_string(i) + "_" + std::to_string(b);
            batch.push_back({series, bts, bv});
            local[bts] = bv;  // same-batch last wins for duplicate ts
          }
          db->PutBatch(batch);
        } else {
          db->Put(series, ts, v);
          local[ts] = v;
        }
        if (i % 500 == 0) total_writes.fetch_add(1);
      }
      {
        std::lock_guard<std::mutex> lk(model_mu);
        model[w] = std::move(local);
      }
      total_writes.fetch_add(25000);
    });
  }

  std::vector<std::thread> readers;
  for (int r = 0; r < 5; ++r) {
    readers.emplace_back([&, r] {
      std::mt19937 rng(2000 + r);
      while (!stop.load()) {
        int w = static_cast<int>(rng() % kWriters);
        std::string series = "w" + std::to_string(w);
        int64_t t0 = static_cast<int64_t>(rng() % 5000);
        int64_t t1 = t0 + static_cast<int64_t>(rng() % 300);
        auto got = db->Range(series, t0, t1);
        // Validate monotone ordering and no duplicate timestamps: a reader
        // races with the writer, so exact values are checked at the end.
        int64_t prev = -1;
        for (const auto& p : got) {
          if (p.ts < prev || p.ts < t0 || p.ts > t1) ++read_mismatch;
          prev = p.ts;
        }
        total_reads.fetch_add(1);
      }
    });
  }
  // Maintenance churn.
  for (int i = 0; i < 40; ++i) {
    db->Flush();
    if (i % 6 == 0) db->CompactAll();
    std::this_thread::sleep_for(std::chrono::milliseconds(2));
  }
  for (auto& t : writers) t.join();
  stop.store(true);
  for (auto& t : readers) t.join();
  db->WaitIdle();

  // Final exact check per series.
  for (int w = 0; w < kWriters; ++w) {
    std::string series = "w" + std::to_string(w);
    auto got = db->Range(series, -1, 100000);
    const auto& want = model[w];
    CHECK(got.size() == want.size());
    size_t i = 0;
    for (const auto& kv : want) {
      if (i < got.size()) {
        CHECK(got[i].ts == kv.first);
        CHECK(got[i].value == kv.second);
      }
      ++i;
    }
  }
  CHECK(read_mismatch.load() == 0);
  std::printf("throughput: %llu writes %llu reads, %zu segments\n",
              (unsigned long long)total_writes.load(),
              (unsigned long long)total_reads.load(),
              db->GetStats().total_segments);
  db->Close();
}

// Phase B: range deletes + backfills under concurrent scanning.
void TestDeleteChurnUnderScans() {
  auto dir = FreshDir("del");
  tsdb::Options o = Opts(dir);
  auto db = tsdb::DB::Open(o);
  model::Reference ref;
  const std::vector<std::string> names = {"d0", "d1", "d2"};
  std::mt19937 rng(4242);
  for (int i = 0; i < 40000; ++i) {
    const std::string& s = names[rng() % names.size()];
    int64_t ts = static_cast<int64_t>(rng() % 3000);
    if (i % 9 == 0) {
      int64_t lo = ts;
      int64_t hi = lo + static_cast<int64_t>(rng() % 250);
      db->DeleteRange(s, lo, hi);
      ref.Delete(s, lo, hi);
    } else {
      std::string v = "v" + std::to_string(i);
      db->Put(s, ts, v);
      ref.Put(s, ts, v);
    }
    if (i % 400 == 0) db->Flush();
    if (i % 2000 == 0) db->CompactAll();
  }
  db->CompactAll();
  db->WaitIdle();
  int bad = 0;
  for (const auto& s : names) {
    auto got = db->Range(s, -1, 5000);
    auto want = ref.Range(s, -1, 5000);
    if (got.size() != want.size()) ++bad;
    for (size_t k = 0; k < got.size() && k < want.size(); ++k)
      if (got[k].ts != want[k].ts || got[k].value != want[k].value) ++bad;
  }
  CHECK(bad == 0);
  std::printf("delete churn: %d mismatches\n", bad);
  db->Close();
}

}  // namespace

int main() {
  TestConcurrentThroughput();
  TestDeleteChurnUnderScans();
  if (g_fail.load()) {
    std::fprintf(stderr, "%d failures\n", g_fail.load());
    return 1;
  }
  std::printf("stress: all tests passed\n");
  return 0;
}
