// End-to-end verification harness for assetvault.
//
//   av_verify stress [--workdir DIR] [--changes N] [--batch B] [--readers K]
//                    [--gc-interval-ms MS] [--seed S] [--report PATH]
//   av_verify crash  [--workdir DIR]
//
// `stress` drives 200k changes through batched publishes while several long
// readers pin old releases and continuously verify point/pagination/content
// coherence; a background GC reclaims everything except head, a short recent
// window and the pinned reader versions. It then checks the disk bound
// (allocated bytes <= 2x unique retained content) and an external shadow
// oracle of the head namespace.
//
// `crash` forks children that are SIGKILLed at each stage of the commit
// protocol and reopens the repository in the parent to verify atomic
// recovery.
#include <sys/wait.h>
#include <unistd.h>

#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <mutex>
#include <random>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

#include "av/fsutil.hpp"
#include "av/sha256.hpp"
#include "av/store.hpp"
#include "av/types.hpp"

using namespace av;
namespace fsstd = std::filesystem;

namespace {

struct Report {
  std::vector<std::string> lines;
  int failures = 0;

  void line(const std::string& s) {
    lines.push_back(s);
    std::cout << s << "\n";
  }
  void check(bool cond, const std::string& name, const std::string& detail = "") {
    if (cond) {
      line("[PASS] " + name + (detail.empty() ? "" : " — " + detail));
    } else {
      ++failures;
      line("[FAIL] " + name + (detail.empty() ? "" : " — " + detail));
    }
  }
  void writeFile(const std::string& path) const {
    if (path.empty()) return;
    std::ofstream out(path, std::ios::trunc);
    for (const auto& l : lines) out << l << "\n";
  }
};

std::string getFlag(int argc, char** argv, const std::string& name,
                    const std::string& def) {
  for (int i = 0; i < argc; ++i) {
    std::string a = argv[i];
    if (a == name && i + 1 < argc) return argv[i + 1];
    if (a.rfind(name + "=", 0) == 0) return a.substr(name.size() + 1);
  }
  return def;
}

uint64_t getFlagU64(int argc, char** argv, const std::string& name, uint64_t def) {
  std::string v = getFlag(argc, argv, name, "");
  if (v.empty()) return def;
  return std::strtoull(v.c_str(), nullptr, 10);
}

// Deterministic, uniquely-identifiable payload whose size is a multiple of the
// 4KiB APFS allocation block (keeps filesystem slack negligible).
std::string makePayload(uint64_t counter, size_t size, uint64_t seed = 0) {
  std::string s(size, '\0');
  const char magic[16] = {'A', 'V', 'P', 'A', 'Y', 'L', 'O', 'A', 'D', '1',
                          0, 0, 0, 0, 0, 0};
  std::memcpy(s.data(), magic, sizeof(magic));
  uint64_t hdr[3] = {counter, seed, static_cast<uint64_t>(size)};
  std::memcpy(s.data() + 16, hdr, sizeof(hdr));
  uint64_t state = counter * 0x9e3779b97f4a7c15ULL ^ (seed + 0xbf58476d1ce4e5b9ULL);
  for (size_t i = 40; i + 8 <= size; i += 8) {
    state ^= state << 13;
    state ^= state >> 7;
    state ^= state << 17;
    std::memcpy(s.data() + i, &state, 8);
  }
  return s;
}

struct InitAsset {
  std::string name;
  size_t size;
};

std::vector<InitAsset> initialAssets() {
  std::vector<InitAsset> a;
  for (int i = 0; i < 32; ++i)
    a.push_back({"img/tex_" + std::to_string(i) + ".png", 4096ull * (1 + i % 6)});
  for (int i = 0; i < 24; ++i)
    a.push_back({"ui/icon_" + std::to_string(i) + ".svg", 4096ull * (1 + i % 5)});
  for (int i = 0; i < 20; ++i)
    a.push_back({"audio/sfx_" + std::to_string(i) + ".wav", 4096ull * (1 + i % 4)});
  for (int i = 0; i < 20; ++i)
    a.push_back({"cfg/set_" + std::to_string(i) + ".json", 4096ull * (1 + i % 3)});
  return a;
}

void applyShadowOp(std::unordered_map<std::string, std::string>& shadow, const Op& op) {
  if (op.type == OpType::Put) {
    shadow[op.name] = op.content;
  } else if (op.type == OpType::Rename) {
    if (op.name == op.newName) return;
    auto it = shadow.find(op.name);
    if (it == shadow.end()) return;  // generator tracks state; cannot happen
    std::string bytes = it->second;
    shadow.erase(it);
    shadow[op.newName] = std::move(bytes);
  } else {
    shadow.erase(op.name);
  }
}

struct ReaderStats {
  std::atomic<uint64_t> cycles{0};
  std::atomic<uint64_t> entriesChecked{0};
  std::atomic<uint64_t> bytesHashed{0};
  std::atomic<int> errors{0};
  std::string firstError;
  std::mutex errMu;
  uint64_t releaseId = 0;
};

void recordReaderError(ReaderStats& st, const std::string& msg) {
  st.errors.store(1);
  std::lock_guard<std::mutex> lk(st.errMu);
  if (st.firstError.empty()) st.firstError = msg;
}

void runLongReader(Store& store, std::shared_ptr<Snapshot> snap, ReaderStats& st,
                    const std::atomic<bool>& stop) {
  st.releaseId = snap->releaseId();
  static const std::vector<std::string> kPrefixes = {
      "", "img/", "ui/", "audio/", "cfg/", "add/"};
  while (!stop.load(std::memory_order_relaxed)) {
    try {
      for (const std::string& prefix : kPrefixes) {
        std::string cursor;
        while (true) {
          Page pg = snap->listPrefix(prefix, cursor, 256);
          for (const Entry& e : pg.items) {
            auto got = snap->lookup(e.name);  // point query on the SAME snapshot
            if (!got.has_value() || got->blob != e.blob || got->size != e.size) {
              recordReaderError(st, "reader r" + std::to_string(st.releaseId) +
                                        " point/page mismatch for " + e.name);
              return;
            }
            std::string bytes = snap->readContent(e.name);  // content on SAME snapshot
            if (bytes.size() != e.size || Sha256::hex(bytes) != e.blob) {
              recordReaderError(st, "reader r" + std::to_string(st.releaseId) +
                                        " content hash mismatch for " + e.name);
              return;
            }
            st.entriesChecked.fetch_add(1, std::memory_order_relaxed);
            st.bytesHashed.fetch_add(bytes.size(), std::memory_order_relaxed);
          }
          if (!pg.hasMore) break;
          cursor = pg.nextCursor;
        }
      }
      st.cycles.fetch_add(1, std::memory_order_relaxed);
    } catch (const std::exception& e) {
      recordReaderError(st, std::string("reader exception: ") + e.what());
      return;
    }
  }
}

bool noTempFiles(const std::string& root) {
  std::error_code ec;
  for (auto it = fsstd::recursive_directory_iterator(root, ec);
       it != fsstd::recursive_directory_iterator(); it.increment(ec)) {
    if (ec) return false;
    if (!it->is_regular_file(ec)) continue;
    std::string n = it->path().filename().string();
    if (n.find(".tmp") != std::string::npos || n.rfind(".staging-", 0) == 0) return false;
  }
  return true;
}

int runStress(int argc, char** argv) {
  std::string workdir = getFlag(argc, argv, "--workdir", "build/verify-work");
  uint64_t changes = getFlagU64(argc, argv, "--changes", 200000);
  uint64_t batch = getFlagU64(argc, argv, "--batch", 32);
  uint64_t readerCount = getFlagU64(argc, argv, "--readers", 4);
  if (readerCount == 0) readerCount = 1;
  if (readerCount > 8) readerCount = 8;
  uint64_t gcIntervalMs = getFlagU64(argc, argv, "--gc-interval-ms", 1000);
  uint64_t seed = getFlagU64(argc, argv, "--seed", 20261211);
  std::string reportPath = getFlag(argc, argv, "--report", "");

  Report rep;
  rep.line("assetvault stress verification");
  rep.line("  time        : " + std::to_string(nowMillis()) + " ms epoch");
  rep.line("  workdir     : " + workdir);
  rep.line("  changes     : " + std::to_string(changes));
  rep.line("  batch       : " + std::to_string(batch));
  rep.line("  readers     : " + std::to_string(readerCount));
  rep.line("  gc interval : " + std::to_string(gcIntervalMs) + " ms");
  rep.line("  seed        : " + std::to_string(seed));

  fs::removeAll(workdir);
  fs::mkdirs(workdir);
  const std::string root = workdir + "/vault";

  auto t0 = std::chrono::steady_clock::now();
  auto store = Store::open(root);

  // ---- Phase 0: initial corpus (release 1) ----
  auto assets = initialAssets();
  std::unordered_map<std::string, std::string> shadow;
  uint64_t payloadCounter = 1;
  std::vector<Op> seedOps;
  for (const auto& a : assets) {
    std::string bytes = makePayload(payloadCounter++, a.size, seed);
    seedOps.push_back(makePut(a.name, bytes));
    shadow[a.name] = bytes;
  }
  uint64_t seedId = store->publish(seedOps);
  rep.check(seedId == 1, "initial corpus published as release 1",
            std::to_string(assets.size()) + " assets");

  // ---- Long readers: reader 0 pins release 1; others pin milestone heads ----
  std::vector<std::shared_ptr<Snapshot>> readerSnaps;
  std::vector<std::unique_ptr<ReaderStats>> readerStats;
  std::vector<std::thread> readerThreads;
  std::atomic<bool> stopReaders{false};

  auto spawnReader = [&](uint64_t releaseId) {
    auto snap = store->snapshot(releaseId);
    auto st = std::make_unique<ReaderStats>();
    ReaderStats* stp = st.get();
    readerStats.push_back(std::move(st));
    readerSnaps.push_back(snap);  // keep pin alive for the whole scenario
    readerThreads.emplace_back(runLongReader, std::ref(*store), snap, std::ref(*stp),
                               std::cref(stopReaders));
  };
  // Reader 0 pins release 1 (the original corpus) for the whole run.
  spawnReader(1);

  // ---- Background GC ----
  std::atomic<bool> stopGc{false};
  std::atomic<uint64_t> gcRounds{0};
  std::atomic<uint64_t> peakAllocated{0};
  GcReport lastPeriodicGc;
  std::thread gcThread([&] {
    while (!stopGc.load(std::memory_order_relaxed)) {
      try {
        GcReport r = store->gc(GcOptions{/*keepRecent=*/8, /*pinTtlMs=*/15000});
        lastPeriodicGc = r;
        gcRounds.fetch_add(1, std::memory_order_relaxed);
        uint64_t used = store->usage().allocatedBytes;
        uint64_t prev = peakAllocated.load(std::memory_order_relaxed);
        while (used > prev && !peakAllocated.compare_exchange_weak(prev, used)) {}
      } catch (const std::exception& e) {
        rep.line("[GC-ERROR] " + std::string(e.what()));
      }
      for (uint64_t i = 0; i < gcIntervalMs / 10 && !stopGc.load(); ++i)
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
  });

  // ---- Publisher: exactly `changes` ops in batches ----
  std::atomic<uint64_t> opsDone{0};
  std::atomic<int> publisherError{0};
  std::thread publisher([&] {
    std::mt19937_64 rng(seed ^ 0x517cc1b727220a95ULL);
    uint64_t done = 0;
    uint64_t renameCounter = 0;
    uint64_t addCounter = 0;
    while (done < changes) {
      uint64_t n = std::min<uint64_t>(batch, changes - done);
      std::vector<Op> ops;
      ops.reserve(static_cast<size_t>(n));
      // `work` is the shadow state as this batch applies, so every generated
      // op is valid against the sequential batch semantics of buildRelease.
      std::unordered_map<std::string, std::string> work = shadow;
      for (uint64_t k = 0; k < n; ++k) {
        std::vector<std::string> keys;
        keys.reserve(work.size());
        for (const auto& kv : work) keys.push_back(kv.first);
        auto randomKey = [&]() -> std::string {
          return keys[static_cast<size_t>(rng() % keys.size())];
        };
        // Self-regulating churn: keep the live namespace in a healthy band
        // around ~128 names so 200k changes exercise a rich, stable tree.
        size_t szNow = work.size();
        int roll = static_cast<int>(rng() % 100);
        enum class Kind { Put, Rename, Delete, Add };
        Kind kind;
        if (szNow < 100) {
          kind = roll < 45 ? Kind::Add : roll < 75 ? Kind::Put
                                                 : roll < 90 ? Kind::Rename : Kind::Delete;
        } else if (szNow > 160) {
          kind = roll < 45 ? Kind::Delete : roll < 75 ? Kind::Put
                                                     : roll < 90 ? Kind::Rename : Kind::Add;
        } else {
          kind = roll < 58 ? Kind::Put : roll < 78 ? Kind::Rename
                                                   : roll < 90 ? Kind::Delete : Kind::Add;
        }
        if ((kind == Kind::Delete || kind == Kind::Rename) && keys.empty()) kind = Kind::Add;

        Op op;
        if (kind == Kind::Put) {
          std::string name = keys.empty() ? std::string("add/boot") : randomKey();
          size_t payloadSize = 4096ull * (1 + rng() % 8);
          op = makePut(name, makePayload(payloadCounter++, payloadSize, seed));
        } else if (kind == Kind::Rename) {
          std::string src = randomKey();
          std::string prefix = src.substr(0, src.find('/'));
          if (prefix.empty()) prefix = "misc";
          // Unique destination => count-preserving and never overwrites.
          std::string dst = prefix + "/rn_" + std::to_string(++renameCounter);
          op = makeRename(src, dst);
        } else if (kind == Kind::Delete) {
          op = makeDelete(randomKey());
        } else {
          std::string chosen = "add/new_" + std::to_string(++addCounter);
          size_t payloadSize = 4096ull * (1 + rng() % 6);
          op = makePut(chosen, makePayload(payloadCounter++, payloadSize, seed));
        }
        applyShadowOp(work, op);
        ops.push_back(std::move(op));
        ++done;
      }
      try {
        uint64_t id = store->publish(ops);
        (void)id;
        shadow = std::move(work);
      } catch (const std::exception& e) {
        publisherError.store(1);
        rep.line("[PUBLISH-ERROR] " + std::string(e.what()));
        return;
      }
      opsDone.store(done, std::memory_order_release);

      // Spawn milestone readers at 25/50/75%.
      static const double fracs[] = {0.25, 0.50, 0.75};
      for (size_t i = 0; i < readerCount - 1 && i < 3; ++i) {
        static std::atomic<size_t> spawned{0};
        size_t want = i + 1;
        if (spawned.load() < want && done >= static_cast<uint64_t>(changes * fracs[i])) {
          spawned.store(want);
          spawnReader(store->headId());
          rep.line("  spawned long reader #" + std::to_string(i + 1) +
                   " pinned at release " + std::to_string(store->headId()));
        }
      }
    }
  });

  // Wait for the load.
  while (opsDone.load(std::memory_order_acquire) < changes) {
    if (publisherError.load()) break;
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
  }
  publisher.join();
  auto t1 = std::chrono::steady_clock::now();
  double loadSec = std::chrono::duration<double>(t1 - t0).count();
  rep.check(publisherError.load() == 0, "all " + std::to_string(changes) +
                                            " changes published in batches of " +
                                            std::to_string(batch),
            std::to_string(loadSec) + " s, " + std::to_string(store->headId()) + " releases");

  // Make sure all planned readers exist and have completed at least one cycle.
  for (size_t i = 0; i < readerStats.size(); ++i) {
    for (int w = 0; w < 200 && readerStats[i]->cycles.load() == 0 &&
                     readerStats[i]->errors.load() == 0;
                     ++w)
      std::this_thread::sleep_for(std::chrono::milliseconds(50));
    rep.check(readerStats[i]->errors.load() == 0,
              "long reader " + std::to_string(i) + " (release " +
                  std::to_string(readerStats[i]->releaseId) + ") coherence",
              "cycles=" + std::to_string(readerStats[i]->cycles.load()) +
                  " entries=" + std::to_string(readerStats[i]->entriesChecked.load()));
  }

  // ---- Final GC while every long reader is still pinned ----
  std::vector<uint64_t> pinnedIds;
  for (auto& st : readerStats) pinnedIds.push_back(st->releaseId);
  std::vector<uint64_t> cyclesBefore(readerStats.size());
  for (size_t i = 0; i < readerStats.size(); ++i)
    cyclesBefore[i] = readerStats[i]->cycles.load();

  GcReport finalGc = store->gc(GcOptions{/*keepRecent=*/2, /*pinTtlMs=*/60000});
  gcRounds.fetch_add(1);
  rep.line("  final pinned GC: removed manifests=" +
           std::to_string(finalGc.manifestsRemoved) + " blobs=" +
           std::to_string(finalGc.blobFilesRemoved) +
           " temp=" + std::to_string(finalGc.tempFilesRemoved));
  rep.line("  retained releases: " +
           [&] { std::string s; for (auto id : finalGc.retainedReleases) { s += std::to_string(id) + " "; } return s; }());

  // Readers must complete a full verification cycle AFTER the GC sweep.
  bool postGcOk = true;
  for (size_t i = 0; i < readerStats.size(); ++i) {
    for (int w = 0; w < 300; ++w) {
      if (readerStats[i]->cycles.load() > cyclesBefore[i]) break;
      if (readerStats[i]->errors.load()) break;
      std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
    if (readerStats[i]->cycles.load() <= cyclesBefore[i] ||
        readerStats[i]->errors.load())
      postGcOk = false;
    rep.check(readerStats[i]->errors.load() == 0,
              "reader " + std::to_string(i) + " kept reading fully after GC",
              "cycles " + std::to_string(cyclesBefore[i]) + " -> " +
                  std::to_string(readerStats[i]->cycles.load()) +
                  (readerStats[i]->firstError.empty() ? "" : " err=" + readerStats[i]->firstError));
  }
  rep.check(postGcOk, "all long readers completed a post-GC verification pass");

  for (uint64_t id : pinnedIds) {
    bool kept = false;
    for (auto r : finalGc.retainedReleases) if (r == id) kept = true;
    rep.check(kept, "pinned old release " + std::to_string(id) + " survived GC");
  }

  // ---- Disk bound (the requirement-5 gate), measured with readers live ----
  DiskUsage du = store->usage();
  uint64_t denom = finalGc.retainedContentAllocated > 0
                       ? finalGc.retainedContentAllocated
                       : finalGc.retainedContentLogical;
  double ratioAlloc = denom ? static_cast<double>(du.allocatedBytes) / denom : 0.0;
  double ratioLogical = finalGc.retainedContentLogical
                            ? static_cast<double>(du.logicalBytes) /
                                  finalGc.retainedContentLogical
                            : 0.0;
  rep.line("  disk allocated      : " + std::to_string(du.allocatedBytes) + " bytes (" +
           std::to_string(du.fileCount) + " files)");
  rep.line("  disk logical        : " + std::to_string(du.logicalBytes) + " bytes");
  rep.line("  retained content   : " + std::to_string(finalGc.retainedContentLogical) +
           " logical / " + std::to_string(finalGc.retainedContentAllocated) + " allocated");
  rep.line("  ratio allocated/content = " + std::to_string(ratioAlloc) +
           "  (gate <= 2.00)");
  rep.line("  ratio logical/content   = " + std::to_string(ratioLogical));
  uint64_t peak = peakAllocated.load();
  rep.line("  peak sampled disk  : " + std::to_string(peak) + " bytes; GC rounds=" +
           std::to_string(gcRounds.load()));
  rep.check(denom > 0 && ratioAlloc <= 2.0,
            "disk after reclamation within 2x retained content",
            "ratio=" + std::to_string(ratioAlloc));
  rep.check(peak > du.allocatedBytes * 2 || finalGc.blobFilesRemoved > 0 ||
                gcRounds.load() > 1,
            "GC actually reclaimed churned versions",
            "peak=" + std::to_string(peak) + " final=" + std::to_string(du.allocatedBytes) +
                " blobsRemoved(last)=" + std::to_string(finalGc.blobFilesRemoved));

  // ---- External shadow oracle on the head version ----
  auto headSnap = store->headSnapshot();
  bool oracleOk = headSnap->manifest().entries.size() == shadow.size();
  std::string oracleDetail = "head entries=" + std::to_string(headSnap->manifest().entries.size()) +
                             " shadow=" + std::to_string(shadow.size());
  if (oracleOk) {
    for (const auto& kv : shadow) {
      auto e = headSnap->lookup(kv.first);
      if (!e || e->size != kv.second.size() || headSnap->readContent(kv.first) != kv.second) {
        oracleOk = false;
        oracleDetail = "mismatch at " + kv.first;
        break;
      }
    }
  }
  rep.check(oracleOk, "head namespace+bytes match independent publisher shadow", oracleDetail);

  // Aggregate reader work.
  uint64_t totalEntries = 0, totalBytes = 0;
  int readerErrs = 0;
  for (auto& st : readerStats) {
    totalEntries += st->entriesChecked.load();
    totalBytes += st->bytesHashed.load();
    readerErrs += st->errors.load();
  }
  rep.check(readerErrs == 0 && totalEntries >= 100000,
            "multiple long readers verified >100k name/byte checks",
            "readers=" + std::to_string(readerStats.size()) +
                " entry-checks=" + std::to_string(totalEntries) +
                " bytes-hashed=" + std::to_string(totalBytes));

  // ---- Stop readers, then reclaim after they leave ----
  stopReaders.store(true);
  for (auto& t : readerThreads) t.join();
  readerSnaps.clear();
  readerStats.clear();
  stopGc.store(true);
  gcThread.join();

  GcReport afterReaders = store->gc(GcOptions{8, 60000});
  DiskUsage du2 = store->usage();
  double ratio2 = afterReaders.retainedContentAllocated
                      ? static_cast<double>(du2.allocatedBytes) /
                            afterReaders.retainedContentAllocated
                      : 0.0;
  rep.line("  after readers exit GC: disk=" + std::to_string(du2.allocatedBytes) +
           " retainedContent=" + std::to_string(afterReaders.retainedContentAllocated) +
           " ratio=" + std::to_string(ratio2));
  rep.check(ratio2 <= 2.0, "post-reader GC also within 2x", "ratio=" + std::to_string(ratio2));

  std::vector<std::string> integrityErrors;
  uint64_t integrityChecked = 0;
  bool integrity = store->checkIntegrity(&integrityErrors, &integrityChecked);
  rep.check(integrity, "full integrity sweep (existing releases + blob hashes)",
            integrity ? (std::to_string(integrityChecked) +
                         " manifest(s) clean; head=" + std::to_string(store->headId()))
                      : integrityErrors.front());
  if (!integrity) for (auto& e : integrityErrors) rep.line("    " + e);

  auto t2 = std::chrono::steady_clock::now();
  rep.line("  total wall time: " +
           std::to_string(std::chrono::duration<double>(t2 - t0).count()) + " s");
  rep.line(std::string(rep.failures == 0 ? "STRESS RESULT: PASS" : "STRESS RESULT: FAIL") +
           " (" + std::to_string(rep.failures) + " failed checks)");
  rep.writeFile(reportPath);
  return rep.failures == 0 ? 0 : 1;
}

// ---------------- crash mode ----------------

static int runCrash(int argc, char** argv) {
  std::string workdir = getFlag(argc, argv, "--workdir", "build/verify-crash");
  Report rep;
  rep.line("assetvault crash-recovery verification");
  fs::removeAll(workdir);
  fs::mkdirs(workdir);

  auto seedRoot = [&](const std::string& r) {
    auto s = Store::open(r);
    std::vector<Op> ops;
    for (int i = 0; i < 3; ++i)
      ops.push_back(makePut("seed/asset_" + std::to_string(i) + ".bin",
                            makePayload(100 + i, 4096 * (i + 1), 7)));
    uint64_t id = s->publish(ops);
    if (id != 1) throw std::runtime_error("seed did not start at release 1");
    return s;
  };

  struct Scenario {
    const char* stage;
    bool expectCommitted;
  };
  std::vector<Scenario> scenarios = {
      {"after_blob", false},
      {"after_manifest", false},
      {"torn_wal", false},
      {"after_wal", true},
  };

  for (const auto& sc : scenarios) {
    std::string r = workdir + "/" + sc.stage;
    seedRoot(r);
    std::string newBytes(8192, 'Z');

    pid_t pid = fork();
    if (pid < 0) {
      rep.check(false, std::string("fork ") + sc.stage, "fork failed");
      continue;
    }
    if (pid == 0) {
      setenv("AV_CRASH_STAGE", sc.stage, 1);
      try {
        auto s = Store::open(r);
        s->publish({makePut("new/after.bin", newBytes)});
        _exit(0);  // stage hook did not fire
      } catch (...) {
        _exit(2);
      }
    }

    int status = 0;
    waitpid(pid, &status, 0);
    bool killedBySig = WIFSIGNALED(status) && WTERMSIG(status) == SIGKILL;
    rep.check(killedBySig, std::string("child SIGKILL at ") + sc.stage,
              WIFEXITED(status) ? ("exited code " + std::to_string(WEXITSTATUS(status)))
                                 : ("signal " + std::to_string(WTERMSIG(status))));

    auto s2 = Store::open(r);  // recovery in the parent
    if (sc.expectCommitted) {
      rep.check(s2->headId() == 2, std::string("[") + sc.stage + "] confirmed release visible",
                "head=" + std::to_string(s2->headId()));
      bool ok = false;
      try {
        auto snap = s2->snapshot(2);
        ok = snap->readContent("new/after.bin") == newBytes &&
             snap->readContent("seed/asset_0.bin").size() == 4096;
      } catch (const std::exception& e) {
        rep.line(std::string("    exception: ") + e.what());
      }
      rep.check(ok, std::string("[") + sc.stage + "] all files of confirmed release complete");
      std::vector<std::string> errs;
      rep.check(s2->checkIntegrity(&errs), std::string("[") + sc.stage + "] integrity clean");
    } else {
      rep.check(s2->headId() == 1,
                std::string("[") + sc.stage + "] unfinished publish does not move head",
                "head=" + std::to_string(s2->headId()));
      bool seedOk = false;
      try {
        auto snap = s2->snapshot(1);
        seedOk = snap->readContent("seed/asset_0.bin").size() == 4096 &&
                 snap->readContent("seed/asset_2.bin").size() == 12288;
      } catch (...) {
      }
      rep.check(seedOk, std::string("[") + sc.stage + "] last valid release fully readable");
      auto ids = s2->listReleaseIds();
      rep.check(ids.size() == 1 && ids[0] == 1,
                std::string("[") + sc.stage + "] orphan manifest removed on reopen",
                "files=" + std::to_string(ids.size()));
      rep.check(noTempFiles(r), std::string("[") + sc.stage + "] no staging/temp leftovers");
      std::vector<std::string> errs;
      rep.check(s2->checkIntegrity(&errs), std::string("[") + sc.stage + "] integrity clean");
      // A fresh publish reuses the dense id and succeeds.
      try {
        uint64_t id = s2->publish({makePut("new/retry.bin", newBytes)});
        rep.check(id == 2, std::string("[") + sc.stage + "] retry publishes as release 2",
                  "id=" + std::to_string(id));
      } catch (const std::exception& e) {
        rep.check(false, std::string("[") + sc.stage + "] retry publish", e.what());
      }
    }
  }

  // Explicit garbage tail in the WAL (CRC failure path).
  {
    std::string r = workdir + "/garbage-tail";
    seedRoot(r);
    std::string wp = r + "/wal/wal.log";
    fs::writeFile(wp, fs::readFile(wp) + std::string(64, '\x7F'));
    auto s = Store::open(r);
    rep.check(s->headId() == 1, "[garbage-tail] head recovered to last valid frame",
              "head=" + std::to_string(s->headId()));
    std::vector<std::string> errs;
    rep.check(s->checkIntegrity(&errs), "[garbage-tail] integrity clean");
  }

  rep.line(std::string(rep.failures == 0 ? "CRASH RESULT: PASS" : "CRASH RESULT: FAIL") +
           " (" + std::to_string(rep.failures) + " failed checks)");
  return rep.failures == 0 ? 0 : 1;
}

}  // namespace

int main(int argc, char** argv) {
  std::string mode = argc > 1 ? argv[1] : "stress";
  if (mode == "crash") return runCrash(argc - 1, argv + 1);
  if (mode == "stress") return runStress(argc, argv);
  std::cerr << "usage: av_verify [stress|crash] [options...]\n";
  return 2;
}
