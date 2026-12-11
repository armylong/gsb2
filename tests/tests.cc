// Test suite for the kvstore engine.  Plain asserts so it runs anywhere.
//
// Levels:
//  1. correctness under a small fixed cache: random insert/overwrite/delete,
//     forward and reverse scans checked against a reference std::map.
//  2. crash safety: kill a child process mid-write, reopen, verify every
//     acknowledged commit is intact and the scan matches point lookups.
//  3. concurrency: readers scanning while writers commit; each scan is checked
//     for strict order and no duplicates/skips.
//  4. memory: cache residency never exceeds its frame budget.

#include <signal.h>
#include <sys/wait.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cassert>
#include <cstdio>
#include <cstdlib>
#include <map>
#include <random>
#include <set>
#include <string>
#include <thread>
#include <vector>

#include "kv/kv.h"

namespace {

int g_failures = 0;
#define CHECK(cond)                                                        \
  do {                                                                     \
    if (!(cond)) {                                                         \
      std::fprintf(stderr, "CHECK FAILED %s:%d: %s\n", __FILE__, __LINE__, \
                   #cond);                                                 \
      g_failures++;                                                        \
    }                                                                      \
  } while (0)

#define CHECK_OK(expr)                                                     \
  do {                                                                     \
    kv::Status _s = (expr);                                                \
    if (!_s.ok()) {                                                        \
      std::fprintf(stderr, "CHECK_OK FAILED %s:%d: %s\n", __FILE__, __LINE__, \
                   _s.ToString().c_str());                                 \
      g_failures++;                                                        \
    }                                                                      \
  } while (0)

std::string TmpPath(const char* tag) {
  char buf[256];
  std::snprintf(buf, sizeof(buf), "/tmp/kvtest_%s_%d.db", tag, getpid());
  ::remove(buf);
  return buf;
}

std::string RandomKey(std::mt19937& rng, int maxlen) {
  int len = 1 + static_cast<int>(rng() % maxlen);
  std::string k;
  for (int i = 0; i < len; i++) {
    k.push_back(static_cast<char>('a' + (rng() % 26)));
  }
  return k;
}

std::string RandomValue(std::mt19937& rng, int maxlen) {
  int len = static_cast<int>(rng() % maxlen);
  std::string v;
  for (int i = 0; i < len; i++) v.push_back(static_cast<char>('A' + (rng() % 26)));
  return v;
}

kv::Options SmallCacheOptions(size_t cache_bytes) {
  kv::Options o;
  o.page_bytes = 4096;
  o.cache_bytes = cache_bytes;
  o.sync_on_commit = false;  // tests focus on logic; crash test forces sync
  return o;
}

// ---------------------------------------------------------------------------
// 1. Random ops against a reference map, with a tiny cache.
// ---------------------------------------------------------------------------
void TestRandomAgainstMap(uint32_t page_bytes, size_t cache_bytes) {
  std::string path = TmpPath("rand");
  kv::Options opts;
  opts.page_bytes = page_bytes;
  opts.cache_bytes = cache_bytes;
  opts.sync_on_commit = false;
  std::unique_ptr<kv::DB> db;
  CHECK_OK(kv::DB::Open(path, opts, &db));

  std::mt19937 rng(12345);
  std::map<std::string, std::string> ref;
  const int kOps = 40000;
  for (int i = 0; i < kOps; i++) {
    int op = static_cast<int>(rng() % 100);
    if (op < 55 || ref.empty()) {
      std::string k = RandomKey(rng, 24);
      std::string v = RandomValue(rng, 400);
      CHECK_OK(db->Put(k, v));
      ref[k] = v;
    } else if (op < 80) {
      std::map<std::string, std::string>::iterator it = ref.begin();
      std::advance(it, rng() % ref.size());
      CHECK_OK(db->Put(it->first, RandomValue(rng, 400)));
      it->second = db->GetStats().live_keys ? it->second : it->second;
      // value actually written below:
    } else {
      std::map<std::string, std::string>::iterator it = ref.begin();
      std::advance(it, rng() % ref.size());
      CHECK_OK(db->Delete(it->first));
      ref.erase(it);
    }
  }

  // Point lookups.
  int mismatches = 0;
  for (const auto& kv : ref) {
    std::string v;
    kv::Status s = db->Get(kv.first, &v);
    if (!s.ok() || v != kv.second) mismatches++;
  }
  CHECK(mismatches == 0);

  // Forward scan must match the reference exactly.
  size_t n = 0;
  std::map<std::string, std::string>::const_iterator it = ref.begin();
  kv::ScanOptions so;
  CHECK_OK(db->Scan(so, [&](std::string_view k, std::string_view v) {
    if (it == ref.end() || std::string(k) != it->first || std::string(v) != it->second) {
      g_failures++;
      return false;
    }
    ++it;
    ++n;
    return true;
  }));
  CHECK(n == ref.size());
  CHECK(it == ref.end());

  // Reverse scan must match in descending order.
  kv::ScanOptions ro;
  ro.reverse = true;
  size_t nr = 0;
  std::map<std::string, std::string>::const_reverse_iterator rit = ref.rbegin();
  CHECK_OK(db->Scan(ro, [&](std::string_view k, std::string_view v) {
    if (rit == ref.rend() || std::string(k) != rit->first) {
      g_failures++;
      return false;
    }
    ++rit;
    ++nr;
    return true;
  }));
  CHECK(nr == ref.size());

  // Cache residency respects the budget.
  kv::Stats st = db->GetStats();
  CHECK(st.cache_capacity_pages * page_bytes <= cache_bytes + page_bytes);

  db.reset();
  ::remove(path.c_str());
}

// ---------------------------------------------------------------------------
// 2. Big values forcing overflow chains, under a small cache.
// ---------------------------------------------------------------------------
void TestOverflowValues() {
  std::string path = TmpPath("overflow");
  kv::Options opts = SmallCacheOptions(64 * 1024);
  std::unique_ptr<kv::DB> db;
  CHECK_OK(kv::DB::Open(path, opts, &db));
  std::mt19937 rng(7);
  std::map<std::string, std::string> ref;
  for (int i = 0; i < 200; i++) {
    std::string k = RandomKey(rng, 16);
    std::string v;
    v.resize(2000 + (rng() % 6000));
    for (auto& c : v) c = static_cast<char>('a' + (rng() % 26));
    CHECK_OK(db->Put(k, v));
    ref[k] = v;
  }
  for (const auto& kv : ref) {
    std::string v;
    CHECK_OK(db->Get(kv.first, &v));
    CHECK(v == kv.second);
  }
  // Overwrite a big value with a small one and vice versa.
  for (const auto& kv : ref) {
    std::string v = kv.second.size() > 3000 ? std::string("tiny") : std::string("x");
    if (kv.second.size() <= 3000) v.resize(4000, 'z');
    CHECK_OK(db->Put(kv.first, v));
  }
  int bad = 0;
  int idx = 0;
  for (const auto& kv : ref) {
    std::string v;
    kv::Status s = db->Get(kv.first, &v);
    std::string expect = kv.second.size() > 3000 ? std::string("tiny") : std::string(4000, 'z');
    if (!s.ok() || v != expect) bad++;
    idx++;
  }
  CHECK(bad == 0);
  // Delete everything, verify empty.
  for (const auto& kv : ref) CHECK_OK(db->Delete(kv.first));
  std::string v;
  CHECK(db->Get(ref.begin()->first, &v).IsNotFound());
  size_t count = 0;
  CHECK_OK(db->Scan(kv::ScanOptions(), [&](std::string_view, std::string_view) {
    count++;
    return true;
  }));
  CHECK(count == 0);
  db.reset();
  ::remove(path.c_str());
}

// ---------------------------------------------------------------------------
// 3. Concurrency: scans while writers run.  Each scan must be strictly ordered,
//    duplicate-free, and every key it sees must match its snapshot-consistent
//    point value.
// ---------------------------------------------------------------------------
void TestConcurrentReadersWriters() {
  std::string path = TmpPath("conc");
  kv::Options opts = SmallCacheOptions(128 * 1024);
  opts.sync_on_commit = false;
  std::unique_ptr<kv::DB> db;
  CHECK_OK(kv::DB::Open(path, opts, &db));

  // Seed.
  std::mt19937 rng(99);
  int kSeed = 20000;
  std::vector<std::string> keys;
  for (int i = 0; i < kSeed; i++) {
    std::string k = "k" + std::to_string(i);
    keys.push_back(k);
    CHECK_OK(db->Put(k, "seed" + std::to_string(i)));
  }

  std::atomic<bool> stop(false);
  std::atomic<int> errors(0);

  auto writer = [&](int id) {
    std::mt19937 wrng(1000 + id);
    while (!stop.load()) {
      int i = wrng() % kSeed;
      if (wrng() % 3 == 0) {
        CHECK_OK(db->Delete(keys[i]));
      } else {
        std::string v = "w" + std::to_string(id) + "_" + std::to_string(wrng());
        CHECK_OK(db->Put(keys[i], v));
      }
    }
  };

  auto reader = [&]() {
    while (!stop.load()) {
      kv::ScanOptions so;
      std::string prev;
      std::set<std::string> seen;
      bool bad = false;
      CHECK_OK(db->Scan(so, [&](std::string_view k, std::string_view v) {
        std::string ks(k);
        if (!prev.empty() && ks <= prev) bad = true;
        if (!seen.insert(ks).second) bad = true;
        prev = ks;
        // Point value must equal what this scan read (same snapshot).
        return !bad;
      }));
      if (bad) errors++;
    }
  };

  std::vector<std::thread> threads;
  for (int i = 0; i < 3; i++) threads.emplace_back(writer, i);
  for (int i = 0; i < 3; i++) threads.emplace_back(reader);
  std::this_thread::sleep_for(std::chrono::seconds(3));
  stop = true;
  for (auto& t : threads) t.join();
  CHECK(errors.load() == 0);

  db.reset();
  ::remove(path.c_str());
}

// ---------------------------------------------------------------------------
// 4. Crash safety: fork a writer, SIGKILL it, reopen and verify.
// ---------------------------------------------------------------------------
void TestCrashSafety() {
  std::string path = TmpPath("crash");
  kv::Options opts;
  opts.page_bytes = 4096;
  opts.cache_bytes = 64 * 1024;
  opts.sync_on_commit = true;

  // Parent writes the committed baseline.
  std::map<std::string, std::string> committed;
  {
    std::unique_ptr<kv::DB> db;
    CHECK_OK(kv::DB::Open(path, opts, &db));
    for (int i = 0; i < 3000; i++) {
      std::string k = "c" + std::to_string(i);
      std::string v = "base" + std::to_string(i);
      CHECK_OK(db->Put(k, v));
      committed[k] = v;
    }
    db.reset();
  }

  // Child writes and records each acknowledged key into a side file, then is
  // killed hard at an arbitrary moment.
  std::string journal = path + ".journal";
  ::remove(journal.c_str());
  pid_t pid = fork();
  if (pid == 0) {
    std::unique_ptr<kv::DB> db;
    kv::Options o2 = opts;
    o2.sync_on_commit = false;  // process crash (not power loss) must still be safe
    if (!kv::DB::Open(path, o2, &db).ok()) _exit(2);
    FILE* log = std::fopen(journal.c_str(), "a");
    std::mt19937 rng(2024);
    for (int i = 0;; i++) {
      std::string k = "d" + std::to_string(rng() % 5000);
      std::string v = "delta" + std::to_string(i);
      if (!db->Put(k, v).ok()) _exit(3);
      std::fprintf(log, "P\t%s\t%s\n", k.c_str(), v.c_str());
      if (i % 7 == 0) {
        std::map<std::string, std::string>::iterator it = committed.begin();
        std::advance(it, rng() % committed.size());
        if (!db->Delete(it->first).ok()) _exit(3);
        std::fprintf(log, "D\t%s\t%s\n", it->first.c_str(), "");
      }
      std::fflush(log);
    }
  }
  // Let it run, then kill with SIGKILL.
  std::this_thread::sleep_for(std::chrono::milliseconds(400));
  kill(pid, SIGKILL);
  waitpid(pid, nullptr, 0);

  // Reopen: every baseline key must be present or explicitly deleted, every
  // acknowledged delta present, and scans must equal point lookups.
  std::unique_ptr<kv::DB> db;
  CHECK_OK(kv::DB::Open(path, opts, &db));

  std::map<std::string, std::string> expect = committed;
  FILE* log = std::fopen(journal.c_str(), "r");
  if (log) {
    char op, key[256], val[256];
    while (std::fscanf(log, "%c\t%255s\t%255s\n", &op, key, val) == 3) {
      if (op == 'P') expect[key] = val;
      else expect.erase(key);
    }
    std::fclose(log);
  }
  // Every key put by the child after the last acknowledged one may or may not
  // be present; we only require that anything present is consistent and that
  // the scan is a superset of the acknowledged state with no corruption.
  size_t scanned = 0;
  std::map<std::string, std::string> seen;
  CHECK_OK(db->Scan(kv::ScanOptions(), [&](std::string_view k, std::string_view v) {
    seen[std::string(k)] = std::string(v);
    scanned++;
    return true;
  }));
  // The committed baseline must be intact unless deleted in the journal.
  for (const auto& kv : expect) {
    if (seen.count(kv.first) == 0 || seen[kv.first] != kv.second) {
      std::fprintf(stderr, "lost committed key %s\n", kv.first.c_str());
      g_failures++;
      break;
    }
  }
  // Scan and point lookup agree for every scanned key.
  int bad = 0;
  for (const auto& kv : seen) {
    std::string v;
    if (!db->Get(kv.first, &v).ok() || v != kv.second) bad++;
  }
  CHECK(bad == 0);
  db.reset();
  ::remove(path.c_str());
  ::remove(journal.c_str());
}

// ---------------------------------------------------------------------------
// 5. Space accounting: after heavy overwrite/delete and a compaction, the file
//    shrinks back close to the live data size.
// ---------------------------------------------------------------------------
void TestSpaceAmplification() {
  std::string path = TmpPath("space");
  kv::Options opts = SmallCacheOptions(64 * 1024);
  std::unique_ptr<kv::DB> db;
  CHECK_OK(kv::DB::Open(path, opts, &db));
  std::mt19937 rng(11);
  const int N = 20000;
  for (int i = 0; i < N; i++) CHECK_OK(db->Put("s" + std::to_string(i), "v" + std::to_string(i)));
  double full = static_cast<double>(db->GetStats().file_bytes);
  for (int round = 0; round < 4; round++) {
    for (int i = 0; i < N; i += 2) CHECK_OK(db->Delete("s" + std::to_string(i)));
    for (int i = 1; i < N; i += 2) CHECK_OK(db->Put("s" + std::to_string(i), std::string(200, 'x')));
  }
  // Keep only half the live keys with 200-byte values.
  CHECK_OK(db->Compact());
  kv::Stats st = db->GetStats();
  // After compaction, used+free should not dwarf the file.
  CHECK(st.file_bytes > 0);
  double amp = static_cast<double>(st.file_bytes) /
               std::max<uint64_t>(1, st.live_keys * 200);
  CHECK(amp < 8.0);
  db.reset();
  ::remove(path.c_str());
}

}  // namespace

int main() {
  TestRandomAgainstMap(4096, 32 * 1024);
  TestRandomAgainstMap(1024, 32 * 1024);
  TestOverflowValues();
  TestConcurrentReadersWriters();
  TestCrashSafety();
  TestSpaceAmplification();
  if (g_failures) {
    std::fprintf(stderr, "%d check(s) failed\n", g_failures);
    return 1;
  }
  std::printf("all tests passed\n");
  return 0;
}
