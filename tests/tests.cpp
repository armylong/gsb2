// Test harness and cases for calibdb.  Plain C++ (no external framework) so
// the acquisition host needs nothing beyond a compiler.
#define CALIBDB_TEST_HOOKS
#include "calibdb/calibdb.h"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <functional>
#include <map>
#include <random>
#include <unistd.h>
#include <atomic>
#include <thread>
#include <string>
#include <vector>

using namespace calibdb;

// ---- tiny test framework ---------------------------------------------------

static int g_failures = 0;
static int g_checks = 0;
static std::vector<std::pair<std::string, std::function<void()>>> g_tests;

#define CHECK(cond)                                                        \
  do {                                                                     \
    ++g_checks;                                                            \
    if (!(cond)) {                                                         \
      std::printf("  FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond);        \
      ++g_failures;                                                        \
    }                                                                      \
  } while (0)

#define CHECK_EQ(a, b)                                                     \
  do {                                                                     \
    ++g_checks;                                                            \
    auto va_ = (a);                                                        \
    auto vb_ = (b);                                                        \
    if (!(va_ == vb_)) {                                                   \
      std::printf("  FAIL %s:%d  %s == %s\n", __FILE__, __LINE__, #a, #b);  \
      std::printf("        left=%lld right=%lld\n", (long long)va_,       \
                  (long long)vb_);                                       \
      ++g_failures;                                                        \
    }                                                                      \
  } while (0)

#define TEST(name)                                                         \
  static void test_##name();                                               \
  static int reg_##name = [] {                                            \
    g_tests.emplace_back(#name, &test_##name);                             \
    return 0;                                                              \
  }();                                                                     \
  static void test_##name()

namespace fs = std::filesystem;

struct TempDir {
  std::string path;
  TempDir() {
    path = (fs::temp_directory_path() /
            ("calibdb_test_" + std::to_string(::getpid()) + "_" +
             std::to_string(++counter)))
               .string();
    fs::remove_all(path);
    fs::create_directories(path);
  }
  ~TempDir() { fs::remove_all(path); }
  static int counter;
};
int TempDir::counter = 0;

static RecordInput mk(u64 id, u32 dev, i64 s, i64 e, i64 tx, Op op = Op::Assert,
                      u64 target = 0) {
  RecordInput r;
  r.id = id;
  r.device = dev;
  r.vt_start = s;
  r.vt_end = e;
  r.txn_time = tx;
  r.op = op;
  r.target = target;
  return r;
}

static Batch batch(u64 id, std::vector<RecordInput> recs) {
  Batch b;
  b.id = id;
  b.records = std::move(recs);
  return b;
}

static u64 apply(Store& st, const Batch& b) { return st.apply_batch(b).seq; }

static Hit point_hit(Store& st, Snapshot at, u32 dev, i64 t) {
  auto h = st.point(at, dev, t);
  return h.value_or(Hit{});
}

// Compare a range export against point queries at every segment boundary and
// one tick past it.  This is the cross-check requirement 3 asks for.
static void cross_check_range(Store& st, Snapshot at, u32 dev, i64 from, i64 to) {
  auto segs = st.range(at, dev, from, to, true);
  CHECK(!segs.empty());
  for (const Segment& s : segs) {
    CHECK(s.end > s.start);
    if (s.record_id != 0) {
      auto h = st.point(at, dev, s.start);
      CHECK(h.has_value());
      CHECK_EQ(h->record_id, s.record_id);
    } else {
      CHECK(!st.point(at, dev, s.start).has_value());
    }
    // The owner is constant across the segment.
    if (s.end > s.start + 1) {
      auto mid = st.point(at, dev, s.start + 1);
      if (s.record_id == 0) {
        CHECK(!mid.has_value());
      } else {
        CHECK_EQ(mid->record_id, s.record_id);
      }
    }
  }
  // Segments are contiguous and cover the whole interval.
  CHECK_EQ(segs.front().start, from);
  CHECK_EQ(segs.back().end, to);
  for (std::size_t i = 1; i < segs.size(); ++i) {
    CHECK_EQ(segs[i - 1].end, segs[i].start);
  }
}

// ---- requirement 1: intervals, supersede, revoke, point and range ---------

TEST(basic_assert_point_range) {
  TempDir d;
  auto st = Store::open(d.path);
  apply(*st, batch(1, {mk(101, 7, 100, 200, 900)}));
  apply(*st, batch(2, {mk(102, 7, 200, 300, 901)}));

  auto h = point_hit(*st, st->head(), 7, 150);
  CHECK_EQ(h.record_id, 101u);
  CHECK_EQ(h.vt_start, 100);
  CHECK_EQ(h.vt_end, 200);
  CHECK(!st->point(st->head(), 7, 99).has_value());
  CHECK(!st->point(st->head(), 7, 300).has_value());

  auto segs = st->range(st->head(), 7, 90, 310, true);
  CHECK_EQ(segs.size(), 4u);  // gap, 101, 102, gap
  CHECK_EQ(segs[0].record_id, 0u);
  CHECK_EQ(segs[1].record_id, 101u);
  CHECK_EQ(segs[2].record_id, 102u);
  CHECK_EQ(segs[3].record_id, 0u);
  cross_check_range(*st, st->head(), 7, 90, 310);
}

TEST(supersede_changes_history_but_not_old_report) {
  TempDir d;
  auto st = Store::open(d.path);
  apply(*st, batch(1, {mk(101, 7, 100, 200, 1000)}));
  st->pin_report(1000);
  CHECK_EQ(st->report_seq(1000), 1u);

  // Retroactive entry: same interval replaced, but labelled with an earlier
  // 录入 time.  This is the classic "backfill rewrites history" case.
  apply(*st, batch(2, {mk(201, 7, 100, 200, 700, Op::Supersede, 101)}));

  Snapshot old = st->report_snapshot(1000);
  CHECK_EQ(st->point(old, 7, 150)->record_id, 101u);
  CHECK_EQ(st->point(st->head(), 7, 150)->record_id, 201u);
  // Head must not be affected by the *label* — only by commit order.  The
  // newest label (700) is older than record 101's label (1000), yet at head
  // record 201 still owns the interval.
  CHECK_EQ(st->point(st->head(), 7, 150)->txn_time, 700);

  // Both are queryable under their original identities.
  CHECK(st->record_at(old, 101).has_value());
  CHECK(!st->record_at(old, 201).has_value());
  CHECK(st->record_at(st->head(), 201).has_value());
  CHECK(!st->record_at(st->head(), 101).has_value());

  st->pin_report(2000);
  CHECK_EQ(st->point(st->report_snapshot(2000), 7, 150)->record_id, 201u);
}

TEST(revoke_whole_interval_and_record_identity) {
  TempDir d;
  auto st = Store::open(d.path);
  apply(*st, batch(1, {mk(101, 7, 100, 200, 900)}));
  st->pin_report(1);

  apply(*st, batch(2, {mk(900, 7, 0, 0, 901, Op::Revoke, 101)}));
  CHECK(!st->point(st->head(), 7, 150).has_value());
  CHECK(st->point(st->report_snapshot(1), 7, 150).has_value());
  CHECK_EQ(point_hit(*st, st->report_snapshot(1), 7, 150).record_id, 101u);

  cross_check_range(*st, st->head(), 7, 90, 210);
  auto segs = st->range(st->head(), 7, 90, 210, true);
  CHECK_EQ(segs.size(), 1u);  // fully withdrawn => one gap
  CHECK_EQ(segs[0].record_id, 0u);
}

// ---- requirement 2: multi-device batches are atomic for every reader ------

TEST(multi_device_batch_atomic) {
  TempDir d;
  auto st = Store::open(d.path);
  apply(*st, batch(1, {mk(101, 1, 0, 100, 10), mk(102, 2, 0, 100, 10)}));
  st->pin_report(7);

  // Batch 2 touches devices 1, 2 and 3.  All three must flip together.
  apply(*st, batch(2, {
                      mk(201, 1, 0, 100, 5, Op::Supersede, 101),
                      mk(202, 2, 0, 100, 5, Op::Supersede, 102),
                      mk(203, 3, 0, 100, 5),
                  }));

  Snapshot prev = st->report_snapshot(7);
  CHECK_EQ(st->point(prev, 1, 50)->record_id, 101u);
  CHECK_EQ(st->point(prev, 2, 50)->record_id, 102u);
  CHECK(!st->point(prev, 3, 50).has_value());

  CHECK_EQ(st->point(st->head(), 1, 50)->record_id, 201u);
  CHECK_EQ(st->point(st->head(), 2, 50)->record_id, 202u);
  CHECK_EQ(st->point(st->head(), 3, 50)->record_id, 203u);
}

// A concurrent reader pinned at `old` while batch 2 commits must never observe
// a mixture.  Uses a background thread that keeps reading the pinned report.
TEST(multi_device_batch_atomic_under_concurrency) {
  TempDir d;
  auto st = Store::open(d.path);
  apply(*st, batch(1, {mk(101, 1, 0, 100, 10), mk(102, 2, 0, 100, 10)}));
  st->pin_report(7);
  Snapshot prev = st->report_snapshot(7);

  std::atomic<bool> stop{false};
  std::atomic<int> bad{0};
  std::thread reader([&] {
    while (!stop.load()) {
      auto a = st->point(prev, 1, 50);
      auto b = st->point(prev, 2, 50);
      if (!a || !b || a->record_id != 101 || b->record_id != 102) ++bad;
    }
  });
  u64 cur1 = 101, cur2 = 102;
  for (u64 i = 2; i < 200; ++i) {
    u64 n1 = 1000 + i, n2 = 2000 + i;
    apply(*st, batch(i, {
                          mk(n1, 1, 0, 100, 5, Op::Supersede, cur1),
                          mk(n2, 2, 0, 100, 5, Op::Supersede, cur2),
                      }));
    cur1 = n1;
    cur2 = n2;
  }
  stop = true;
  reader.join();
  CHECK_EQ(bad.load(), 0);
}

// ---- requirement 3: boundaries, whole withdrawals, same-second backfills ----

TEST(adjacent_boundaries_agree) {
  TempDir d;
  auto st = Store::open(d.path);
  apply(*st, batch(1, {mk(101, 1, 0, 100, 10), mk(102, 1, 100, 200, 11)}));
  apply(*st, batch(2, {mk(103, 1, 200, 300, 12), mk(104, 1, 300, 400, 13)}));

  for (i64 t : {0, 99, 100, 101, 199, 200, 299, 300, 399}) {
    auto h = st->point(st->head(), 1, t);
    CHECK(h.has_value());
  }
  cross_check_range(*st, st->head(), 1, 0, 400);
  auto segs = st->range(st->head(), 1, 0, 400, true);
  CHECK_EQ(segs.size(), 4u);
  CHECK_EQ(segs[0].record_id, 101u);
  CHECK_EQ(segs[1].record_id, 102u);
  CHECK_EQ(segs[2].record_id, 103u);
  CHECK_EQ(segs[3].record_id, 104u);
}

TEST(whole_range_withdrawn) {
  TempDir d;
  auto st = Store::open(d.path);
  apply(*st, batch(1, {mk(101, 1, 0, 100, 10), mk(102, 1, 100, 200, 11),
                       mk(103, 1, 200, 300, 12)}));
  st->pin_report(1);
  apply(*st, batch(2, {mk(901, 1, 0, 0, 13, Op::Revoke, 101),
                       mk(902, 1, 0, 0, 14, Op::Revoke, 102),
                       mk(903, 1, 0, 0, 15, Op::Revoke, 103)}));
  auto segs = st->range(st->head(), 1, 0, 300, true);
  CHECK_EQ(segs.size(), 1u);
  CHECK_EQ(segs[0].record_id, 0u);
  cross_check_range(*st, st->head(), 1, 0, 300);
  CHECK_EQ(st->point(st->report_snapshot(1), 1, 150)->record_id, 102u);
}

TEST(same_second_double_backfill) {
  TempDir d;
  auto st = Store::open(d.path);
  apply(*st, batch(1, {mk(101, 1, 0, 100, 10)}));
  st->pin_report(1);
  // Two backfills labelled with the identical 录入 second.  They must resolve
  // by physical commit order, and each pinned report keeps its own answer.
  apply(*st, batch(2, {mk(201, 1, 50, 100, 500, Op::Supersede, 101)}));
  st->pin_report(2);
  apply(*st, batch(3, {mk(301, 1, 50, 100, 500, Op::Supersede, 201)}));
  CHECK_EQ(st->point(st->report_snapshot(1), 1, 75)->record_id, 101u);
  CHECK_EQ(st->point(st->report_snapshot(2), 1, 75)->record_id, 201u);
  CHECK_EQ(st->point(st->head(), 1, 75)->record_id, 301u);
  cross_check_range(*st, st->head(), 1, 0, 100);
}

// ---- requirement 4: crash during ingest/compaction, reopen, idempotence ----

TEST(reopen_preserves_reports_and_head) {
  TempDir d;
  {
    auto st = Store::open(d.path);
    apply(*st, batch(1, {mk(101, 1, 0, 100, 10)}));
    st->pin_report(42);
    apply(*st, batch(2, {mk(201, 1, 0, 100, 5, Op::Supersede, 101)}));
  }
  auto st = Store::open(d.path);
  CHECK_EQ(st->head_seq(), 2u);
  CHECK(st->has_report(42));
  CHECK_EQ(st->report_seq(42), 1u);
  CHECK_EQ(st->point(st->report_snapshot(42), 1, 50)->record_id, 101u);
  CHECK_EQ(st->point(st->head(), 1, 50)->record_id, 201u);
  // Reapplying the same batch after reopen changes nothing.
  auto out = st->apply_batch(batch(2, {mk(201, 1, 0, 100, 5, Op::Supersede, 101)}));
  CHECK(out.status == ApplyStatus::AlreadyApplied);
  CHECK_EQ(out.seq, 2u);
  CHECK_EQ(st->head_seq(), 2u);
  CHECK_EQ(st->point(st->head(), 1, 50)->record_id, 201u);
}

TEST(reopen_after_checkpoint_mid_backfill_sequence) {
  TempDir d;
  {
    auto st = Store::open(d.path, Options{/*checkpoint_every_batches=*/2});
    apply(*st, batch(1, {mk(101, 1, 0, 100, 10)}));
    st->pin_report(7);
    apply(*st, batch(2, {mk(201, 1, 0, 100, 5, Op::Supersede, 101)}));  // ckpt
    apply(*st, batch(3, {mk(301, 1, 0, 100, 5, Op::Supersede, 201)}));
    apply(*st, batch(4, {mk(401, 1, 0, 100, 5, Op::Supersede, 301)}));  // ckpt
  }
  auto st = Store::open(d.path, Options{2});
  CHECK_EQ(st->head_seq(), 4u);
  CHECK_EQ(st->point(st->report_snapshot(7), 1, 50)->record_id, 101u);
  CHECK_EQ(st->point(st->head(), 1, 50)->record_id, 401u);
  CHECK_EQ(st->batch_count(), 4u);
}

// Simulated crash: truncate the WAL at an arbitrary byte offset (a torn
// append) and reopen.  Reopen must keep every complete commit and drop the
// partial one.
TEST(crash_torn_wal_tail) {
  TempDir d;
  {
    auto st = Store::open(d.path);
    for (u64 i = 1; i <= 5; ++i) {
      apply(*st, batch(i, {mk(100 + i, 1, static_cast<i64>(i * 10),
                             static_cast<i64>(i * 10 + 10), 100)}));
    }
    st->pin_report(1);
  }
  std::string wal = d.path + "/WAL";
  auto sz = fs::file_size(wal);
  // Corrupt the last entry by chopping the final 7 bytes (inside a record).
  fs::resize_file(wal, sz - 7);
  auto st = Store::open(d.path);
  CHECK(st->head_seq() <= 5u);
  CHECK(st->point(st->head(), 1, 15).has_value());  // batch 1 intact
  // Any surviving batch is fully present, never partially applied.
  for (u64 i = 1; i <= st->head_seq(); ++i) {
    i64 lo = static_cast<i64>(i * 10);
    CHECK(st->point(st->head(), 1, lo).has_value());
    CHECK_EQ(st->point(st->head(), 1, lo)->vt_start, lo);
  }
}

TEST(crash_torn_wal_mid_backfill_still_idempotent) {
  TempDir d;
  {
    auto st = Store::open(d.path);
    apply(*st, batch(1, {mk(101, 1, 0, 100, 10)}));
    st->pin_report(9);
    apply(*st, batch(2, {mk(201, 1, 0, 100, 5, Op::Supersede, 101)}));
  }
  std::string wal = d.path + "/WAL";
  // Chop the final entry's CRC only; the entry itself is intact but the
  // tail CRC will fail.
  auto sz = fs::file_size(wal);
  fs::resize_file(wal, sz - 1);
  auto st = Store::open(d.path);
  // Batch 2 was torn; report 9 still resolves to the pre-batch state.
  CHECK_EQ(st->head_seq(), 1u);
  CHECK_EQ(st->point(st->report_snapshot(9), 1, 50)->record_id, 101u);
  // Resubmitting the "lost" batch is applied once and becomes idempotent.
  auto o1 = st->apply_batch(batch(2, {mk(201, 1, 0, 100, 5, Op::Supersede, 101)}));
  CHECK(o1.status == ApplyStatus::Applied);
  CHECK_EQ(st->head_seq(), 2u);
  CHECK_EQ(st->point(st->head(), 1, 50)->record_id, 201u);
  auto o2 = st->apply_batch(batch(2, {mk(201, 1, 0, 100, 5, Op::Supersede, 101)}));
  CHECK(o2.status == ApplyStatus::AlreadyApplied);
  CHECK_EQ(st->head_seq(), 2u);
}

TEST(crash_during_checkpoint_keeps_old_checkpoint) {
  TempDir d;
  {
    auto st = Store::open(d.path);
    apply(*st, batch(1, {mk(101, 1, 0, 100, 10)}));
    st->pin_report(11);
    st->checkpoint();
    apply(*st, batch(2, {mk(201, 1, 0, 100, 5, Op::Supersede, 101)}));
  }
  // Simulate a crash in the middle of the next checkpoint by leaving a
  // truncated temp file next to the good checkpoint.
  std::string tmp = d.path + "/checkpoints/current.ckpt.tmp";
  {
    std::ofstream f(tmp, std::ios::binary);
    f << "garbage-in-progress";
  }
  auto st = Store::open(d.path);
  CHECK_EQ(st->head_seq(), 2u);
  CHECK(st->has_report(11));
  CHECK_EQ(st->point(st->report_snapshot(11), 1, 50)->record_id, 101u);
  CHECK_EQ(st->point(st->head(), 1, 50)->record_id, 201u);
  CHECK(!fs::exists(tmp));  // stale temp removed on open
}

TEST(duplicate_batch_with_different_content_rejected) {
  TempDir d;
  auto st = Store::open(d.path);
  apply(*st, batch(1, {mk(101, 1, 0, 100, 10)}));
  bool threw = false;
  try {
    st->apply_batch(batch(1, {mk(102, 1, 200, 300, 10)}));
  } catch (const Error&) {
    threw = true;
  }
  CHECK(threw);
  CHECK_EQ(st->head_seq(), 1u);
  CHECK(!st->point(st->head(), 1, 250).has_value());
}

// ---- input validation ----------------------------------------------------

TEST(invalid_input_changes_nothing) {
  TempDir d;
  auto st = Store::open(d.path);
  apply(*st, batch(1, {mk(101, 1, 0, 100, 10)}));
  struct Case {
    Batch b;
  };
  std::vector<Batch> bad_batches = {
      batch(2, {mk(102, 1, 50, 150, 10)}),          // overlaps
      batch(3, {mk(103, 1, 200, 200, 10)}),          // empty interval
      batch(4, {mk(104, 1, 0, 50, 10, Op::Revoke, 999)}),  // unknown target
      batch(5, {mk(105, 1, 0, 50, 10, Op::Supersede, 101),
                mk(106, 1, 0, 50, 10)}),              // overlap within batch
      batch(6, {mk(101, 1, 200, 300, 10)}),           // duplicate record id
      batch(7, {}),                                    // empty batch
  };
  for (const Batch& b : bad_batches) {
    bool threw = false;
    try {
      st->apply_batch(b);
    } catch (const Error&) {
      threw = true;
    }
    CHECK(threw);
  }
  CHECK_EQ(st->head_seq(), 1u);
  CHECK_EQ(st->batch_count(), 1u);
  CHECK_EQ(st->record_count(), 1u);
  CHECK_EQ(point_hit(*st, st->head(), 1, 50).record_id, 101u);
}

TEST(no_overlap_after_later_backfill) {
  TempDir d;
  auto st = Store::open(d.path);
  apply(*st, batch(1, {mk(101, 1, 100, 200, 10), mk(102, 1, 200, 300, 11)}));
  // A backfill that would bridge 100..200 and 200..300 cannot, because both
  // are live; it must be rejected rather than silently shadowing a record.
  bool threw = false;
  try {
    st->apply_batch(batch(2, {mk(201, 1, 100, 300, 5)}));
  } catch (const Error&) {
    threw = true;
  }
  CHECK(threw);
  // Gaps may be filled in separate backfills, and adjacency is allowed.
  apply(*st, batch(3, {mk(202, 1, 100, 200, 5, Op::Supersede, 101)}));  // same
  apply(*st, batch(4, {mk(203, 1, 300, 400, 6)}));
  cross_check_range(*st, st->head(), 1, 90, 410);
}

// ---- real process-kill crash test ---------------------------------------
//
// The worker runs in its own process.  On argv[1] == "--worker" it opens the
// store at argv[2], commits a few batches, and then dies (raise SIGKILL) at
// the WAL durability boundary via the fault hook.  The parent runs it under
// several kill points and reopens after each, checking that reports resolve
// under their original identity and that a resubmit is applied exactly once.

static std::string g_self_exe;

static void run_ckpt_worker(const std::string& dir) {
  auto st = Store::open(dir, Options{/*checkpoint_every_batches=*/2});
  st->apply_batch(batch(1, {mk(101, 1, 0, 100, 10), mk(102, 2, 0, 100, 10)}));
  st->pin_report(777);
  // Batch 2 triggers an automatic checkpoint.  Die right after the checkpoint
  // is renamed but before the WAL reset.
  g_checkpoint_fault_hook = [] { std::_Exit(8); };
  st->apply_batch(batch(2, {mk(201, 1, 0, 100, 5, Op::Supersede, 101),
                            mk(202, 2, 0, 100, 5, Op::Supersede, 102)}));
  std::_Exit(0);
}

static void run_crash_worker(const std::string& dir) {
  auto st = Store::open(dir);
  // Batch 1: baseline calibration.
  st->apply_batch(batch(1, {mk(101, 1, 0, 100, 10)}));
  st->pin_report(555);
  // Batch 2: a backfill wider than the baseline.  The process dies after its
  // WAL bytes are written but before fsync, so recovery decides the outcome.
  Batch b2 = batch(2, {mk(201, 1, 0, 100, 5, Op::Supersede, 101),
                       mk(202, 2, 0, 100, 5),
                       mk(203, 3, 0, 100, 5)});
  g_wal_fault_hook = [] { std::_Exit(9); };
  st->apply_batch(b2);
  std::_Exit(0);
}

TEST(real_process_kill_mid_backfill) {
  TempDir d;
  std::string exe = "/proc/self/exe";
#if defined(__APPLE__)
  exe = g_self_exe;
#endif
  std::string cmd = "\"" + exe + "\" --worker \"" + d.path + "\"";
  int rc = std::system(cmd.c_str());
  (void)rc;  // the worker is expected to die with a non-zero status
  fs::remove(d.path + "/LOCK");  // flock is released by the OS on death

  // The batch may or may not have been durable; either way the reopen state
  // must be one of exactly two coherent worlds.
  auto st = Store::open(d.path);
  bool b2_present = st->point(st->head(), 1, 50).has_value() &&
                    st->point(st->head(), 1, 50)->record_id == 201;
  CHECK(st->has_report(555));
  CHECK_EQ(st->point(st->report_snapshot(555), 1, 50)->record_id, 101u);
  // Device 1, 2, 3 all agree: either all old or all new, never mixed.
  bool d3_present = st->point(st->head(), 3, 50).has_value();
  if (b2_present) {
    CHECK(d3_present);
    CHECK_EQ(st->point(st->head(), 2, 50)->record_id, 202u);
  } else {
    CHECK(!d3_present);
    CHECK_EQ(st->point(st->head(), 2, 50)->record_id, 101u);
  }
  // Re-submitting the batch (as the acquisition host would after a restart)
  // yields exactly one visible change.
  auto before = st->head_seq();
  auto o = st->apply_batch(batch(2, {mk(201, 1, 0, 100, 5, Op::Supersede, 101),
                                    mk(202, 2, 0, 100, 5), mk(203, 3, 0, 100, 5)}));
  CHECK(o.status == ApplyStatus::Applied || o.status == ApplyStatus::AlreadyApplied);
  CHECK_EQ(st->point(st->head(), 1, 50)->record_id, 201u);
  CHECK_EQ(st->point(st->head(), 3, 50)->record_id, 203u);
  auto again = st->apply_batch(batch(2, {mk(201, 1, 0, 100, 5, Op::Supersede, 101),
                                    mk(202, 2, 0, 100, 5), mk(203, 3, 0, 100, 5)}));
  CHECK(again.status == ApplyStatus::AlreadyApplied);
  CHECK_EQ(st->head_seq(), before + (o.status == ApplyStatus::Applied ? 1 : 0));
}

TEST(empty_store_and_unknown_ids) {
  TempDir d;
  auto st = Store::open(d.path);
  CHECK_EQ(st->head_seq(), 0u);
  CHECK_EQ(st->record_count(), 0u);
  CHECK(!st->point(st->head(), 1, 0).has_value());
  // With gaps included a barren interval exports as a single gap segment.
  auto empty_r = st->range(st->head(), 1, 0, 10, true);
  CHECK_EQ(empty_r.size(), 1u);
  CHECK_EQ(empty_r[0].record_id, 0u);
  CHECK(st->range(st->head(), 1, 0, 10, false).empty());
  CHECK(!st->record_at(st->head(), 999).has_value());
  CHECK(!st->has_report(3));
  bool threw = false;
  try {
    st->report_snapshot(3);
  } catch (const Error&) {
    threw = true;
  }
  CHECK(threw);
  // A snapshot ahead of head is rejected rather than silently clamped.
  threw = false;
  try {
    st->point(Snapshot{5}, 1, 0);
  } catch (const Error&) {
    threw = true;
  }
  CHECK(threw);
  // Revoke operation ids own no interval and never resolve via record_at.
  apply(*st, batch(1, {mk(101, 1, 0, 100, 10)}));
  apply(*st, batch(2, {mk(901, 1, 0, 0, 11, Op::Revoke, 101)}));
  CHECK(!st->record_at(st->head(), 901).has_value());
  CHECK(!st->point(st->head(), 1, 50).has_value());
}

TEST(pin_after_checkpoint_survives_reopen) {
  TempDir d;
  {
    auto st = Store::open(d.path);
    apply(*st, batch(1, {mk(101, 1, 0, 100, 10)}));
    st->checkpoint();          // WAL reset; checkpoint holds batch 1
    apply(*st, batch(2, {mk(201, 1, 0, 100, 5, Op::Supersede, 101)}));
    st->pin_report(31);        // pin recorded only in the WAL
  }
  auto st = Store::open(d.path);
  CHECK(st->has_report(31));
  CHECK_EQ(st->report_seq(31), 2u);
  CHECK_EQ(st->point(st->report_snapshot(31), 1, 50)->record_id, 201u);
  CHECK_EQ(st->head_seq(), 2u);
}

TEST(checkpoint_restart_matches_replay_and_keeps_tombstones) {
  // Build identical history two ways: (a) checkpoint + reopen, (b) fresh
  // store from batches only.  They must answer identically for every pinned
  // report and every probe, and a revoke tombstone id must stay reserved.
  std::vector<Batch> hist = {
      batch(1, {mk(101, 1, 0, 100, 10), mk(102, 2, 0, 100, 10)}),
      batch(2, {mk(201, 1, 0, 100, 5, Op::Supersede, 101)}),
      batch(3, {mk(901, 2, 0, 0, 6, Op::Revoke, 102)}),
      batch(4, {mk(301, 1, 50, 100, 7, Op::Supersede, 201)}),
  };
  std::vector<std::pair<u64, u64>> pins = {{11, 1}, {12, 2}, {13, 3}, {14, 4}};

  TempDir d1, d2;
  {
    auto a = Store::open(d1.path);
    auto f = Store::open(d2.path);
    for (std::size_t i = 0; i < hist.size(); ++i) {
      a->apply_batch(hist[i]);
      f->apply_batch(hist[i]);
      auto& [rid, seq] = pins[i];
      CHECK_EQ(a->head_seq(), seq);
      a->pin_report(rid);
      f->pin_report(rid);
    }
    a->checkpoint();
  }
  auto reopened = Store::open(d1.path);
  auto fresh = Store::open(d2.path);

  for (const auto& [rid, seq] : pins) {
    Snapshot sa = reopened->report_snapshot(rid);
    Snapshot sb = fresh->report_snapshot(rid);
    CHECK_EQ(sa.seq, seq);
    CHECK_EQ(sb.seq, seq);
    for (u32 dev = 1; dev <= 2; ++dev) {
      for (i64 t = 0; t < 110; ++t) {
        auto ha = reopened->point(sa, dev, t);
        auto hb = fresh->point(sb, dev, t);
        CHECK_EQ((bool)ha, (bool)hb);
        if (ha && hb) CHECK_EQ(ha->record_id, hb->record_id);
      }
    }
  }
  CHECK_EQ(reopened->record_count(), fresh->record_count());
  CHECK_EQ(reopened->batch_count(), fresh->batch_count());
  // The revoke id 901 is a tombstone: it must not be re-assertable after a
  // checkpoint restart (same rule as in the live process).
  bool threw = false;
  try {
    reopened->apply_batch(batch(5, {mk(901, 2, 0, 100, 10)}));
  } catch (const Error&) {
    threw = true;
  }
  CHECK(threw);
  // And the withdrawn device 2 has no owner at head.
  CHECK(!reopened->point(reopened->head(), 2, 50).has_value());
}

TEST(real_process_kill_at_checkpoint_rename) {
  TempDir d;
  std::string cmd = "\"" + g_self_exe + "\" --worker-ckpt \"" + d.path + "\"";
  int rc = std::system(cmd.c_str());
  (void)rc;
  fs::remove(d.path + "/LOCK");

  auto st = Store::open(d.path);
  // The checkpoint holds batches 1..2 and the WAL still holds 1..2 plus the
  // batch 3 that the worker died while writing.  Replay must skip the prefix
  // and keep report 777 stable at its pre-batch-2 pin.
  CHECK(st->has_report(777));
  // Report 777 was pinned before batch 2, so it must still see batch 1.
  CHECK_EQ(st->point(st->report_snapshot(777), 1, 50)->record_id, 101u);
  CHECK_EQ(st->point(st->report_snapshot(777), 2, 50)->record_id, 102u);
  // Head is batch 2: both devices flipped together, and device 3 never
  // existed in the worker (batch 3 was only ever attempted, not committed).
  CHECK_EQ(st->point(st->head(), 1, 50)->record_id, 201u);
  CHECK_EQ(st->point(st->head(), 2, 50)->record_id, 202u);
  CHECK(!st->point(st->head(), 3, 50).has_value());
  CHECK_EQ(st->head_seq(), 2u);
  // The batch the worker meant to write is applied exactly once on resubmit.
  Batch b3 = batch(3, {mk(301, 1, 0, 100, 5, Op::Supersede, 201),
                       mk(302, 2, 0, 100, 5, Op::Supersede, 202),
                       mk(303, 3, 0, 100, 5)});
  auto o = st->apply_batch(b3);
  CHECK(o.status == ApplyStatus::Applied || o.status == ApplyStatus::AlreadyApplied);
  CHECK_EQ(st->point(st->head(), 3, 50)->record_id, 303u);
  auto again = st->apply_batch(b3);
  CHECK(again.status == ApplyStatus::AlreadyApplied);
  CHECK_EQ(st->batch_count(), 3u);
}

// Randomized property test: build a sequence of supersede/revoke backfills,
// pin a report at every step, and afterwards re-query every pinned report.
// Any drift, any point/range disagreement, or any overlap failure fails.
TEST(randomized_report_stability_property) {
  TempDir d;
  auto st = Store::open(d.path, Options{/*checkpoint_every_batches=*/7});
  std::mt19937_64 rng(99);
  const u32 devices = 4;
  std::map<u32, std::vector<RecordInput>> live;  // per device live intervals
  u64 next_id = 1;
  u64 next_batch = 1;

  struct Pinned {
    u64 report;
    std::map<std::pair<u32, i64>, u64> owner;  // (device, t) -> record id
  };
  std::vector<Pinned> pins;

  for (int step = 0; step < 120; ++step) {
    Batch b;
    b.id = next_batch++;
    int ops = 1 + static_cast<int>(rng() % 3);
    for (int o = 0; o < ops; ++o) {
      u32 dev = 1 + static_cast<u32>(rng() % devices);
      auto& vec = live[dev];
      if (vec.empty() || rng() % 3 == 0) {
        // Assert into some gap: pick a random free unit slot 0..99.
        i64 start = static_cast<i64>(rng() % 100);
        // find a free 3-unit window
        bool fits = false;
        for (i64 s = start; s + 3 <= 120; s += 3) {
          bool clash = false;
          for (const RecordInput& r : vec) {
            if (s < r.vt_end && s + 3 > r.vt_start) clash = true;
          }
          if (clash) continue;
          start = s;
          fits = true;
          break;
        }
        if (!fits) continue;
        b.records.push_back(mk(next_id++, dev, start, start + 3,
                               static_cast<i64>(step)));
        vec.push_back(b.records.back());
      } else if (rng() % 5 == 0) {
        u64 target = vec[rng() % vec.size()].id;
        b.records.push_back(mk(next_id++, dev, 0, 0, static_cast<i64>(step),
                               Op::Revoke, target));
        for (auto it = vec.begin(); it != vec.end(); ++it) {
          if (it->id == target) {
            vec.erase(it);
            break;
          }
        }
      } else {
        RecordInput& t = vec[rng() % vec.size()];
        RecordInput nr = mk(next_id++, dev, t.vt_start, t.vt_end,
                            static_cast<i64>(step), Op::Supersede, t.id);
        b.records.push_back(nr);
        t.id = nr.id;
        t.txn_time = nr.txn_time;
      }
    }
    if (b.records.empty()) continue;
    st->apply_batch(b);

    // Pin a report and record every probe answer at this exact moment.
    Pinned p;
    p.report = 5000 + step;
    st->pin_report(p.report);
    Snapshot s = st->report_snapshot(p.report);
    for (u32 dev = 1; dev <= devices; ++dev) {
      for (i64 t = 0; t < 120; ++t) {
        auto h = st->point(s, dev, t);
        if (h) p.owner[{dev, t}] = h->record_id;
      }
    }
    pins.push_back(std::move(p));

    // Range/point agreement at head after every write.
    for (u32 dev = 1; dev <= devices; ++dev) {
      cross_check_range(*st, st->head(), dev, 0, 120);
    }
  }

  // Reopen and verify every pinned report answers exactly as it did when
  // pinned, and that report ids survive.
  for (const Pinned& p : pins) {
    Snapshot s = st->report_snapshot(p.report);
    for (u32 dev = 1; dev <= devices; ++dev) {
      for (i64 t = 0; t < 120; ++t) {
        auto h = st->point(s, dev, t);
        u64 got = h ? h->record_id : 0;
        u64 want = 0;
        auto it = p.owner.find({dev, t});
        if (it != p.owner.end()) want = it->second;
        CHECK_EQ(got, want);
      }
    }
  }
  st.reset();  // release the lock before reopening
  auto st2 = Store::open(d.path, Options{7});
  for (const Pinned& p : pins) {
    CHECK(st2->has_report(p.report));
    Snapshot s = st2->report_snapshot(p.report);
    for (u32 dev = 1; dev <= devices; ++dev) {
      for (i64 t = 0; t < 120; ++t) {
        auto h = st2->point(s, dev, t);
        u64 got = h ? h->record_id : 0;
        u64 want = 0;
        auto it = p.owner.find({dev, t});
        if (it != p.owner.end()) want = it->second;
        CHECK_EQ(got, want);
      }
    }
  }
  // Range/point agreement after reopen.
  for (u32 dev = 1; dev <= devices; ++dev) {
    cross_check_range(*st2, st2->head(), dev, 0, 120);
  }
}

// ---- main ----------------------------------------------------------------

int main(int argc, char** argv) {
  if (argc == 3 && std::string(argv[1]) == "--worker") {
    run_crash_worker(argv[2]);
    return 0;
  }
  if (argc == 3 && std::string(argv[1]) == "--worker-ckpt") {
    run_ckpt_worker(argv[2]);
    return 0;
  }
#if defined(__APPLE__)
  g_self_exe = argv[0];
#endif
  std::string filter = argc > 1 ? argv[1] : "";
  int run = 0;
  for (auto& [name, fn] : g_tests) {
    if (!filter.empty() && name.find(filter) == std::string::npos) continue;
    std::printf("[ RUN ] %s\n", name.c_str());
    try {
      fn();
    } catch (const std::exception& e) {
      std::printf("  FAIL exception: %s\n", e.what());
      ++g_failures;
    }
    ++run;
  }
  std::printf("\n%d tests, %d checks, %d failures\n", run, g_checks, g_failures);
  return g_failures == 0 ? 0 : 1;
}
