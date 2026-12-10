// test_races.cpp — targeted race scenarios that are easy to get wrong.
#include "model.h"
#include "tsdb/internal.h"
#include "tsdb/tsdb.h"

#include <unistd.h>

#include <atomic>
#include <chrono>
#include <cstdio>
#include <mutex>
#include <random>
#include <thread>
#include <vector>

namespace {
int g_fail = 0;

#define CHECK(c)                                                     \
  do {                                                               \
    if (!(c)) {                                                      \
      std::fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); \
      ++g_fail;                                                      \
    }                                                                \
  } while (0)

std::string FreshDir(const std::string& tag) {
  std::string d = "/tmp/tsdb_race_" + tag + "_" + std::to_string(getpid());
  std::system(("rm -rf '" + d + "'").c_str());
  return d;
}

tsdb::Options Opts(const std::string& dir, size_t flush_entries) {
  tsdb::Options o;
  o.dir = dir;
  o.flush_entries = flush_entries;
  o.memtable_bytes = 1u << 20;
  o.level0_trigger = 2;
  o.level_fanout = 3;
  o.full_merge_threshold = 10;
  return o;
}

// Readers must never observe a point twice (active + flushed copy) nor miss
// one, while flushes move the table from active to a segment.
void TestFlushNotDoubleCounted() {
  auto dir = FreshDir("double");
  auto db = tsdb::DB::Open(Opts(dir, 1u << 20));
  model::Reference ref;
  const int kTs = 500;
  for (int i = 0; i < kTs; ++i) {
    db->Put("x", i, "v" + std::to_string(i));
    ref.Put("x", i, "v" + std::to_string(i));
  }
  std::atomic<bool> stop{false};
  std::atomic<uint64_t> scans{0}, bad{0};
  std::vector<std::thread> readers;
  for (int r = 0; r < 4; ++r) {
    readers.emplace_back([&] {
      while (!stop.load()) {
        auto got = db->Range("x", -1, kTs);
        if (got.size() != static_cast<size_t>(kTs)) {
          ++bad;
          continue;
        }
        for (int i = 0; i < kTs; ++i)
          if (got[i].ts != i || got[i].value != "v" + std::to_string(i)) {
            ++bad;
            break;
          }
        scans.fetch_add(1);
      }
    });
  }
  for (int i = 0; i < 200; ++i) {
    db->Flush();
    std::this_thread::sleep_for(std::chrono::milliseconds(1));
  }
  stop.store(true);
  for (auto& t : readers) t.join();
  CHECK(bad.load() == 0);
  std::printf("flush-race: %llu scans, %llu bad\n",
              (unsigned long long)scans.load(), (unsigned long long)bad.load());
  db->Close();
}

// Tombstones must survive until every older point has been merged. Create
// many overlapping layers, delete a range, flush and compact one L0 batch at a
// time, and verify the deleted range never reappears at any intermediate step.
void TestTombstoneNotEvictedEarly() {
  auto dir = FreshDir("tomb");
  tsdb::Options o = Opts(dir, 64);
  auto db = tsdb::DB::Open(o);
  db->Put("t", 0, "old");
  db->Put("t", 5, "old5");
  db->Flush();
  db->DeleteRange("t", 0, 10);
  // A later flush of newer points triggers L0 merges that include the tomb.
  for (int round = 0; round < 40; ++round) {
    for (int i = 0; i < 64; ++i)
      db->Put("t", static_cast<int64_t>(i % 7), "new" + std::to_string(round));
    db->Flush();
    db->WaitIdle();
    auto got = db->Range("t", 0, 10);
    // Every point here was written after the delete, so it must be visible;
    // the pre-delete "old" values must never surface.
    for (const auto& p : got)
      CHECK(p.value.rfind("new", 0) == 0 || p.ts > 10);
  }
  db->CompactAll();
  db->WaitIdle();
  auto got = db->Range("t", 0, 10);
  for (const auto& p : got) CHECK(p.value.rfind("new", 0) == 0);
  db->Close();
}

// Recovery must reproduce exactly the last acknowledged LSN and not lose
// acknowledged writes, even after several abort-reopen cycles.
void TestRepeatedAbortReopen() {
  auto dir = FreshDir("abort");
  model::Reference ref;
  std::mt19937 rng(99);
  for (int cycle = 0; cycle < 6; ++cycle) {
    auto db = tsdb::DB::Open(Opts(dir, 128));
    for (int i = 0; i < 2000; ++i) {
      std::string s = "r" + std::to_string(rng() % 3);
      int64_t ts = static_cast<int64_t>(rng() % 800);
      if (i % 11 == 0) {
        int64_t lo = ts;
        db->DeleteRange(s, lo, lo + 40);
        ref.Delete(s, lo, lo + 40);
      } else {
        std::string v = "c" + std::to_string(cycle) + "_" + std::to_string(i);
        db->Put(s, ts, v);
        ref.Put(s, ts, v);
      }
    }
    db->Abort();  // crash-like shutdown
    auto db2 = tsdb::DB::Open(Opts(dir, 128));
    for (int si = 0; si < 3; ++si) {
      std::string s = "r" + std::to_string(si);
      auto got = db2->Range(s, -1, 1000);
      auto want = ref.Range(s, -1, 1000);
      CHECK(got.size() == want.size());
      for (size_t k = 0; k < got.size() && k < want.size(); ++k)
        CHECK(got[k].ts == want[k].ts && got[k].value == want[k].value);
    }
    db2->CompactAll();  // triggers merges after recovery
    db2->Close();
  }
  auto db = tsdb::DB::Open(Opts(dir, 128));
  int bad = 0;
  for (int si = 0; si < 3; ++si) {
    std::string s = "r" + std::to_string(si);
    auto got = db->Range(s, -1, 1000);
    auto want = ref.Range(s, -1, 1000);
    if (got.size() != want.size()) ++bad;
    for (size_t k = 0; k < got.size() && k < want.size(); ++k)
      if (got[k].ts != want[k].ts || got[k].value != want[k].value) ++bad;
  }
  CHECK(bad == 0);
  std::printf("abort-reopen: %d mismatches after 6 crash cycles, segs=%zu\n",
              bad, db->GetStats().total_segments);
  db->Close();
}

// Ensure a torn staging file never becomes visible and is cleaned on restart.
void TestOrphanAndTempCleanup() {
  auto dir = FreshDir("orphan");
  {
    auto db = tsdb::DB::Open(Opts(dir, 64));
    for (int i = 0; i < 500; ++i) db->Put("o", i, "v");
    db->Flush();
    db->Abort();
  }
  // Plant junk exactly like a crash between write and publish would leave.
  std::system(("echo garbage > '" + dir + "/segments/deadbeef.sst.tmp'").c_str());
  std::system(("echo junk > '" + dir + "/segments/deadbeef-1234.sst'").c_str());
  std::system(("echo junk > '" + dir + "/meta/MANIFEST-00000000000000ff.tmp'").c_str());
  auto db = tsdb::DB::Open(Opts(dir, 64));
  auto got = db->Range("o", -1, 1000);
  CHECK(got.size() == 500);
  // The orphans must be gone.
  std::system(("test ! -e '" + dir + "/segments/deadbeef.sst.tmp'").c_str());
  CHECK(std::system(("test ! -e '" + dir + "/segments/deadbeef-1234.sst'").c_str()) == 0);
  CHECK(std::system(("test ! -e '" + dir + "/meta/MANIFEST-00000000000000ff.tmp'").c_str()) == 0);
  db->Close();
  std::printf("orphan-cleanup: ok\n");
}

}  // namespace

int main() {
  TestFlushNotDoubleCounted();
  TestTombstoneNotEvictedEarly();
  TestRepeatedAbortReopen();
  TestOrphanAndTempCleanup();
  if (g_fail) {
    std::fprintf(stderr, "%d failures\n", g_fail);
    return 1;
  }
  std::printf("races: all tests passed\n");
  return 0;
}
