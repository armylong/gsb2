// Benchmark / acceptance harness for the 1M-record, 50-report scenario.
//
//   bench                    default: 1M records, 1000 devices, 50 reports
//   bench --rows N --devices M --reports R --backfills B
//
// Reports are pinned evenly during ingest, then a burst of retroactive
// supersedes runs.  It checks every pinned report still answers with its
// original owner, reopens the store, and measures RSS throughout.
#include "calibdb/calibdb.h"

#include <chrono>
#include <cstdio>
#include <cstring>
#include <filesystem>
#include <random>
#include <string>
#include <sys/resource.h>
#include <unistd.h>
#include <vector>

using namespace calibdb;
namespace fs = std::filesystem;

static u64 rss_kb() {
  struct rusage ru{};
  getrusage(RUSAGE_SELF, &ru);
#if defined(__APPLE__)
  return static_cast<u64>(ru.ru_maxrss) / 1024;  // bytes -> KiB
#else
  return static_cast<u64>(ru.ru_maxrss);  // KiB
#endif
}

static double now_s() {
  using C = std::chrono::steady_clock;
  return std::chrono::duration<double>(C::now().time_since_epoch()).count();
}

struct Args {
  u64 rows = 1000000;
  u64 devices = 1000;
  u32 reports = 50;
  u64 backfills = 20000;
  bool json = false;
};

static Args parse(int argc, char** argv) {
  Args a;
  for (int i = 1; i < argc; ++i) {
    std::string f = argv[i];
    auto next = [&]() -> std::string { return i + 1 < argc ? argv[++i] : "0"; };
    if (f == "--rows") a.rows = std::stoull(next());
    else if (f == "--devices") a.devices = std::stoull(next());
    else if (f == "--reports") a.reports = static_cast<u32>(std::stoul(next()));
    else if (f == "--backfills") a.backfills = std::stoull(next());
    else if (f == "--json") a.json = true;
  }
  return a;
}

int main(int argc, char** argv) {
  Args a = parse(argc, argv);
  std::string dir =
      (fs::temp_directory_path() / ("calibdb_bench_" + std::to_string(::getpid()))).string();
  fs::remove_all(dir);
  fs::create_directories(dir);

  const i64 span = 1000;
  u64 per_device = a.rows / a.devices;
  if (per_device == 0) per_device = 1;
  u64 rows = per_device * a.devices;

  u64 rss_start = rss_kb();
  u64 peak_kb = rss_start;

  u64 next_record_id = rows + 1;
  u64 next_batch_id = 1;
  std::vector<u64> report_ids;
  u64 batch_seq_at_pin[64];
  u32 report_count = a.reports > 64 ? 64 : a.reports;

  double t0 = now_s();
  {
    auto st = Store::open(dir, Options{/*checkpoint_every_batches=*/500});
    auto flush = [&](std::vector<RecordInput>& cur) {
      if (cur.empty()) return;
      Batch b;
      b.id = next_batch_id++;
      b.records = std::move(cur);
      st->apply_batch(b);
      cur.clear();
      cur.reserve(2000);
    };

    std::vector<RecordInput> cur;
    cur.reserve(2000);
    u64 id = 1;
    // Pin 50 reports spread evenly across ingest.
    u64 pin_every = (rows / 2000) / report_count;
    u64 next_pin_batch = pin_every;
    for (u64 d = 0; d < a.devices; ++d) {
      for (u64 k = 0; k < per_device; ++k) {
        i64 s = static_cast<i64>(k) * span;
        cur.push_back(RecordInput{id++, static_cast<u32>(d + 1), s, s + span,
                                  static_cast<i64>(d), Op::Assert, 0});
        if (cur.size() == 2000) {
          flush(cur);
          if (next_batch_id >= next_pin_batch && report_ids.size() < report_count) {
            u64 rid = 10001 + report_ids.size();
            st->pin_report(rid);
            report_ids.push_back(rid);
            batch_seq_at_pin[report_ids.size() - 1] = st->head_seq();
            next_pin_batch += pin_every ? pin_every : 1;
          }
        }
      }
    }
    flush(cur);
    while (report_ids.size() < report_count) {
      u64 rid = 10001 + report_ids.size();
      st->pin_report(rid);
      report_ids.push_back(rid);
      batch_seq_at_pin[report_ids.size() - 1] = st->head_seq();
    }
    st->checkpoint();
    peak_kb = std::max(peak_kb, rss_kb());

    // Record, for each report, the owner of t=500 on every device *before*
    // the retroactive burst.  After the burst every one of these must still
    // answer identically; only Head may change.
    struct Probe { u64 report; u32 dev; u64 expected; };
    std::vector<Probe> probes;
    for (u64 rid : report_ids) {
      Snapshot s = st->report_snapshot(rid);
      for (u64 d = 1; d <= a.devices; ++d) {
        auto h = st->point(s, static_cast<u32>(d), 500);
        probes.push_back(Probe{rid, static_cast<u32>(d), h ? h->record_id : 0});
      }
    }

    // ---- retroactive supersede burst: pinned reports must be unchanged ----
    double tb0 = now_s();
    std::mt19937_64 rng(12345);
    std::vector<u64> live_per_slot(static_cast<std::size_t>(rows));
    for (u64 i = 0; i < rows; ++i) live_per_slot[i] = i + 1;
    for (u64 i = 0; i < a.backfills; ++i) {
      u64 slot = rng() % rows;
      u32 dev = static_cast<u32>(slot / per_device) + 1;
      u64 target = live_per_slot[slot];
      i64 s = static_cast<i64>(slot % per_device) * span;
      u64 nid = next_record_id++;
      Batch b;
      b.id = next_batch_id++;
      b.records.push_back(
          RecordInput{nid, dev, s, s + span, 5, Op::Supersede, target});
      st->apply_batch(b);
      live_per_slot[slot] = nid;
    }
    double tb1 = now_s();

    u64 unstable = 0;
    for (const Probe& p : probes) {
      Snapshot s = st->report_snapshot(p.report);
      auto h = st->point(s, p.dev, 500);
      u64 got = h ? h->record_id : 0;
      if (got != p.expected) ++unstable;
    }

    // Measure report queries: 50 reports x all devices x point lookups.
    double tq0 = now_s();
    u64 hits = 0;
    for (u64 rid : report_ids) {
      Snapshot s = st->report_snapshot(rid);
      for (u64 d = 1; d <= a.devices; ++d) {
        if (st->point(s, static_cast<u32>(d), 500).has_value()) ++hits;
      }
    }
    double tq1 = now_s();
    if (hits == 0) std::printf("note: no head queries hit (expected for old pins)\n");
    peak_kb = std::max(peak_kb, rss_kb());

    // ---- reopen, then the same queries again ----
    st.reset();
    double tr0 = now_s();
    auto st2 = Store::open(dir, Options{500});
    double tr1 = now_s();
    u64 hits2 = 0;
    for (u64 rid : report_ids) {
      Snapshot s = st2->report_snapshot(rid);
      for (u64 d = 1; d <= a.devices; ++d) {
        if (st2->point(s, static_cast<u32>(d), 500).has_value()) ++hits2;
      }
    }
    double tq2 = now_s();
    peak_kb = std::max(peak_kb, rss_kb());

    std::printf("rows=%llu devices=%llu reports=%zu backfills=%llu\n",
                (unsigned long long)rows, (unsigned long long)a.devices,
                report_ids.size(), (unsigned long long)a.backfills);
    std::printf("ingest_s=%.2f backfill_s=%.2f query_s=%.2f reopen_s=%.2f "
                "query_after_reopen_s=%.2f\n",
                tb0 - t0, tb1 - tb0, tq1 - tq0, tr1 - tr0, tq2 - tq1);
    std::printf("head_seq=%llu batches=%llu records=%llu\n",
                (unsigned long long)st2->head_seq(),
                (unsigned long long)st2->batch_count(),
                (unsigned long long)st2->record_count());
    std::printf("rss_start_kb=%llu peak_kb=%llu limit_kb=262144 within_limit=%s\n",
                (unsigned long long)rss_start, (unsigned long long)peak_kb,
                peak_kb <= 262144 ? "yes" : "no");
    std::printf("report_query_hits=%llu/%llu pinned_report_probe_unstable=%llu\n",
                (unsigned long long)hits2,
                (unsigned long long)(report_ids.size() * a.devices),
                (unsigned long long)unstable);
    if (unstable != 0) {
      std::printf("RESULT: FAIL %llu pinned report answers changed\n",
                  (unsigned long long)unstable);
      fs::remove_all(dir);
      return 3;
    }
    if (peak_kb > 262144) {
      std::printf("RESULT: FAIL rss over 256 MiB\n");
      fs::remove_all(dir);
      return 2;
    }
    std::printf("RESULT: PASS\n");
  }
  fs::remove_all(dir);
  return 0;
}
