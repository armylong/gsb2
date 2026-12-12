// Native test driver for the C++ engine.  Exercises the C ABI directly and
// cross-checks a handful of hand-computed cases.  Build with tools/run_tests.sh.
#include <cmath>
#include <cstdio>
#include <cstring>
#include <random>
#include <string>
#include <vector>

#include "blob.h"
#include "chainopt/chainopt.h"
#include "engine.h"

using namespace chainopt;

static int g_failures = 0;

#define CHECK(cond, msg)                                        \
  do {                                                          \
    if (!(cond)) {                                              \
      std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, msg); \
      ++g_failures;                                             \
    }                                                           \
  } while (0)

static co_handle* build(const std::vector<uint8_t>& blob, int threads = 1) {
  char err[256] = {0};
  co_options opt;
  opt.threads = threads;
  opt.memory_budget = 0;
  co_handle* h = co_build(blob.data(), blob.size(), &opt, err, sizeof(err));
  if (!h) std::printf("build failed: %s\n", err);
  return h;
}

static void test_empty_chain() {
  Problem p;
  p.machines.push_back(MachineSpec{});  // always available
  std::vector<uint8_t> blob = encode_blob(p);
  co_handle* h = build(blob);
  CHECK(h != nullptr, "empty build");
  if (!h) return;
  uint8_t st, reason;
  int64_t cost, finish, best_finish;
  int32_t first, last, conflict;
  CHECK(co_query_one(h, 17, 400, &st, &reason, &cost, &finish, &best_finish,
                     &first, &last, &conflict) == 0,
        "empty query rc");
  CHECK(st == CO_EMPTY_CHAIN, "empty status");
  CHECK(cost == 0, "empty cost");
  CHECK(finish == 17, "empty finish = start");
  int32_t chain[4];
  int64_t len = -1;
  CHECK(co_explain(h, 17, 400, chain, 4, &len) == 0 && len == 0, "empty explain");
  co_free(h);
}

static void test_wait_for_shift() {
  // One machine, one window [100, 200), period 0 (absolute).  An operation of
  // 30 minutes cannot start before 100.
  Problem p;
  MachineSpec m;
  m.period = 0;
  m.intervals.emplace_back(100, 200);
  p.machines.push_back(m);
  Option o;
  o.machine = 0;
  o.duration = 30;
  o.cost = 7;
  p.ops.push_back({o});
  std::vector<uint8_t> blob = encode_blob(p);
  co_handle* h = build(blob);
  CHECK(h != nullptr, "shift build");
  if (!h) return;
  uint8_t st, reason;
  int64_t cost, finish, best_finish;
  int32_t first, last, conflict;
  co_query_one(h, 0, 500, &st, &reason, &cost, &finish, &best_finish, &first,
               &last, &conflict);
  CHECK(st == CO_OK && finish == 130 && cost == 7, "waits for window");
  co_query_one(h, 0, 129, &st, &reason, &cost, &finish, &best_finish, &first,
               &last, &conflict);
  CHECK(st == CO_NO_PATH_IN_WINDOW && reason == CO_REASON_DEADLINE_CONSTRAINT,
        "deadline too small");
  co_query_one(h, 175, 500, &st, &reason, &cost, &finish, &best_finish, &first,
               &last, &conflict);
  CHECK(st == CO_NO_PATH_IN_WINDOW, "window too small for the operation");
  co_free(h);
}

static void test_periodic_shift_change() {
  // Window [0,10) repeating every 60.  Two 5-minute operations with a gap of
  // 0: first 0..5, second 5..10, so no shift wait; with a gap of 10 the
  // second must wait for minute 60.
  Problem p;
  MachineSpec m;
  m.period = 60;
  m.intervals.emplace_back(0, 10);
  p.machines.push_back(m);
  Option o;
  o.machine = 0;
  o.duration = 5;
  o.cost = 1;
  p.ops.push_back({o});
  p.ops.push_back({o});
  std::vector<uint8_t> blob = encode_blob(p);
  co_handle* h = build(blob);
  CHECK(h != nullptr, "periodic build");
  if (!h) return;
  uint8_t st, reason;
  int64_t cost, finish, best_finish;
  int32_t first, last, conflict;
  co_query_one(h, 0, 200, &st, &reason, &cost, &finish, &best_finish, &first,
               &last, &conflict);
  CHECK(st == CO_OK && finish == 10 && cost == 2, "back-to-back in window");
  co_free(h);

  // Same, but with an explicit 10-minute cooling gap between operations.
  Problem q;
  q.machines.push_back(m);
  q.ops.push_back({o});
  q.ops.push_back({o});
  q.transitionsExplicit = true;
  Transition t;
  t.from = 0;
  t.to = 0;
  t.gap = 10;
  q.transitions.push_back(t);
  std::vector<uint8_t> qblob = encode_blob(q);
  co_handle* hq = build(qblob);
  CHECK(hq != nullptr, "gap build");
  if (!hq) return;
  co_query_one(hq, 0, 200, &st, &reason, &cost, &finish, &best_finish, &first,
               &last, &conflict);
  CHECK(st == CO_OK && finish == 65, "waits for next window after cooling");
  co_free(hq);
}

static void test_dependency_conflict() {
  // Two operations on machines 0 and 1, but 0 may never be followed by 1.
  Problem p;
  p.machines.push_back(MachineSpec{});
  p.machines.push_back(MachineSpec{});
  Option a;
  a.machine = 0;
  a.duration = 5;
  a.cost = 1;
  Option b;
  b.machine = 1;
  b.duration = 5;
  b.cost = 1;
  p.ops.push_back({a});
  p.ops.push_back({b});
  p.transitionsExplicit = true;
  Transition t;
  t.from = 1;
  t.to = 0;
  t.gap = 0;
  p.transitions.push_back(t);  // only 1 -> 0 allowed
  std::vector<uint8_t> blob = encode_blob(p);
  co_handle* h = build(blob);
  CHECK(h != nullptr, "conflict build");
  if (!h) return;
  uint8_t st, reason;
  int64_t cost, finish, best_finish;
  int32_t first, last, conflict;
  co_query_one(h, 0, 100, &st, &reason, &cost, &finish, &best_finish, &first,
               &last, &conflict);
  CHECK(st == CO_NO_FEASIBLE_CHAIN, "structural conflict status");
  CHECK(reason == CO_REASON_DEPENDENCY_CONFLICT, "structural conflict reason");
  CHECK(conflict == 1, "conflict operation index");
  co_free(h);
}

static void test_tie_break_is_lexicographic() {
  // Two identical-cost, identical-finish chains; the lexicographically
  // smaller option id must win, and the choice must be stable.
  Problem p;
  p.machines.push_back(MachineSpec{});
  Option a;
  a.machine = 0;
  a.duration = 5;
  a.cost = 1;
  Option b;
  b.machine = 0;
  b.duration = 5;
  b.cost = 1;
  p.ops.push_back({a, b});
  p.ops.push_back({a, b});
  std::vector<uint8_t> blob = encode_blob(p);
  co_handle* h = build(blob);
  CHECK(h != nullptr, "tie build");
  if (!h) return;
  int32_t chain[2];
  int64_t len = 0;
  CHECK(co_explain(h, 0, 100, chain, 2, &len) == 0, "tie explain");
  CHECK(len == 2 && chain[0] == 0 && chain[1] == 2, "lexicographic chain");
  co_free(h);
}

static void test_global_pruning_is_exact() {
  // Random cross-check: a brute-force chain enumeration on a tiny problem.
  std::mt19937 rng(7);
  for (int iter = 0; iter < 200; ++iter) {
    Problem p;
    const int nm = 1 + rng() % 3;
    for (int i = 0; i < nm; ++i) p.machines.push_back(MachineSpec{});
    const int nops = 1 + rng() % 4;
    std::vector<std::vector<Option>> opts(nops);
    for (int i = 0; i < nops; ++i) {
      const int no = 1 + rng() % 3;
      for (int j = 0; j < no; ++j) {
        Option o;
        o.machine = static_cast<int32_t>(rng() % nm);
        o.duration = 1 + static_cast<int32_t>(rng() % 9);
        o.cost = static_cast<int64_t>(rng() % 20);
        opts[i].push_back(o);
      }
      p.ops.push_back(opts[i]);
    }
    std::vector<uint8_t> blob = encode_blob(p);
    co_handle* h = build(blob);
    CHECK(h != nullptr, "random build");
    if (!h) continue;
    const int64_t start = static_cast<int64_t>(rng() % 30);
    const int64_t deadline = start + 5 + static_cast<int64_t>(rng() % 80);

    // Brute force over all option combinations.
    int64_t bestCost = kInf, bruteFinish = kInf;
    std::vector<int> idx(nops, 0);
    for (;;) {
      int64_t t = start;
      int64_t c = 0;
      for (int i = 0; i < nops; ++i) {
        const Option& o = opts[i][idx[i]];
        t += o.duration;
        c += o.cost;
      }
      if (t <= deadline && (c < bestCost || (c == bestCost && t < bruteFinish))) {
        bestCost = c;
        bruteFinish = t;
      }
      int i = 0;
      while (i < nops) {
        if (++idx[i] < static_cast<int>(opts[i].size())) break;
        idx[i] = 0;
        ++i;
      }
      if (i == nops) break;
    }
    uint8_t st, reason;
    int64_t cost, finish, bestFilm;
    int32_t first, last, conflict;
    co_query_one(h, start, deadline, &st, &reason, &cost, &finish, &bestFilm,
                 &first, &last, &conflict);
    if (bestCost == kInf) {
      CHECK(st == CO_NO_PATH_IN_WINDOW, "brute force: infeasible matches");
    } else {
      CHECK(st == CO_OK, "brute force: feasible matches");
      CHECK(cost == bestCost, "brute force: cost matches");
      CHECK(finish == bruteFinish, "brute force: finish matches");
    }
    co_free(h);
  }
}

int main() {
  std::printf("%s\n", co_version());
  test_empty_chain();
  test_wait_for_shift();
  test_periodic_shift_change();
  test_dependency_conflict();
  test_tie_break_is_lexicographic();
  test_global_pruning_is_exact();
  if (g_failures == 0) {
    std::printf("all native tests passed\n");
    return 0;
  }
  std::printf("%d native test(s) failed\n", g_failures);
  return 1;
}
