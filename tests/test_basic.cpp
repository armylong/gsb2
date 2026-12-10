// test_basic.cpp — functional smoke tests: overwrite, delete, backfill,
// flush, compaction, reopen.
#include "tsdb/tsdb.h"

#include <unistd.h>

#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <random>
#include <string>
#include <vector>

namespace {
int failed = 0;

#define CHECK(cond)                                                  \
  do {                                                               \
    if (!(cond)) {                                                   \
      std::fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); \
      ++failed;                                                      \
    }                                                                \
  } while (0)

std::string FreshDir(const std::string& name) {
  std::string dir = "/tmp/tsdb_test_" + name + "_" + std::to_string(getpid());
  std::string cmd = "rm -rf '" + dir + "'";
  std::system(cmd.c_str());
  return dir;
}

tsdb::Options FastOpts(const std::string& dir) {
  tsdb::Options o;
  o.dir = dir;
  o.memtable_bytes = 1u << 20;
  o.flush_entries = 256;
  o.level0_trigger = 3;
  o.level_fanout = 3;
  o.full_merge_threshold = 8;
  o.fsync_wal_on_commit = true;
  o.fsync_files = true;
  return o;
}

void TestBasicPutGet() {
  auto dir = FreshDir("basic");
  {
    auto db = tsdb::DB::Open(FastOpts(dir));
    db->Put("cpu", 10, "a");
    db->Put("cpu", 11, "b");
    db->Put("cpu", 10, "a2");  // overwrite same ts
    auto got = db->Get("cpu", 10);
    CHECK(got && *got == "a2");
    auto r = db->Range("cpu", 5, 20);
    CHECK(r.size() == 2);
    CHECK(r[0].ts == 10 && r[0].value == "a2");
    CHECK(r[1].ts == 11 && r[1].value == "b");
  }
  // Reopen (clean close happened at scope exit).
  {
    auto db = tsdb::DB::Open(FastOpts(dir));
    auto r = db->Range("cpu", 0, 100);
    CHECK(r.size() == 2);
    CHECK(r[0].value == "a2");
  }
}

void TestDeleteAndBackfill() {
  auto dir = FreshDir("delete");
  auto db = tsdb::DB::Open(FastOpts(dir));
  for (int i = 0; i < 50; ++i) db->Put("m", i, "v" + std::to_string(i));
  db->DeleteRange("m", 10, 20);
  auto r = db->Range("m", 0, 49);
  CHECK(r.size() == 39);  // 10..20 inclusive removes 11 of 50
  for (const auto& p : r) CHECK(!(p.ts >= 10 && p.ts <= 20));
  // Backfill inside the deleted range at a later LSN must be visible.
  db->Put("m", 15, "backfilled");
  r = db->Range("m", 0, 49);
  CHECK(r.size() == 40);
  bool found = false;
  for (const auto& p : r)
    if (p.ts == 15 && p.value == "backfilled") found = true;
  CHECK(found);
  // Old-point backfill before the delete point still arrives after it in LSN,
  // so it must win (LSN order, not ts order).
  db->Put("m", 12, "late");
  found = false;
  for (const auto& p : db->Range("m", 0, 49))
    if (p.ts == 12 && p.value == "late") found = true;
  CHECK(found);
}

void TestFlushAndCompact() {
  auto dir = FreshDir("flush");
  auto db = tsdb::DB::Open(FastOpts(dir));
  for (int i = 0; i < 2000; ++i) db->Put("s" + std::to_string(i % 5), i, "x" + std::to_string(i));
  db->Flush();
  tsdb::Stats st = db->GetStats();
  CHECK(st.total_segments > 0);
  // Delete a wide range then force full compaction.
  db->DeleteRange("s0", 0, 2000);
  db->CompactAll();
  auto r = db->Range("s0", 0, 2000);
  CHECK(r.empty());
  CHECK(!db->Range("s1", 0, 2000).empty());
  // Ghost scan after compaction.
  db->Flush();
  r = db->Range("s0", 0, 2000);
  CHECK(r.empty());
}

void TestReopenAfterAbort() {
  auto dir = FreshDir("abort");
  {
    auto db = tsdb::DB::Open(FastOpts(dir));
    for (int i = 0; i < 300; ++i) db->Put("k", i, "v" + std::to_string(i));
    db->DeleteRange("k", 100, 200);
    db->Abort();
  }
  {
    auto db = tsdb::DB::Open(FastOpts(dir));
    auto r = db->Range("k", 0, 299);
    CHECK(r.size() == 199);  // 100..200 inclusive
    for (const auto& p : r) CHECK(!(p.ts >= 100 && p.ts <= 200));
  }
}

}  // namespace

int main() {
  TestBasicPutGet();
  TestDeleteAndBackfill();
  TestFlushAndCompact();
  TestReopenAfterAbort();
  if (failed) {
    std::fprintf(stderr, "%d checks failed\n", failed);
    return 1;
  }
  std::printf("basic: all tests passed\n");
  return 0;
}
