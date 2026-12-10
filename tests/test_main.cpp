// Unit + integration tests for assetvault. A tiny self-contained harness (no
// external test framework). Run via ctest or directly: ./av_tests
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <iostream>
#include <random>
#include <string>
#include <thread>
#include <unistd.h>
#include <vector>

#include "av/codec.hpp"
#include "av/crc32.hpp"
#include "av/fsutil.hpp"
#include "av/sha256.hpp"
#include "av/store.hpp"
#include "av/wal.hpp"

using namespace av;
namespace fsstd = std::filesystem;

static int g_checks = 0;
static int g_failures = 0;

#define CHECK(cond)                                                                \
  do {                                                                             \
    ++g_checks;                                                                     \
    if (!(cond)) {                                                                 \
      ++g_failures;                                                                \
      std::cerr << "  FAIL " << __FILE__ << ":" << __LINE__ << " CHECK(" << #cond   \
                << ")\n";                                                          \
    }                                                                              \
  } while (0)

#define CHECK_EQ(a, b)                                                             \
  do {                                                                             \
    ++g_checks;                                                                    \
    auto _va = (a);                                                                \
    auto _vb = (b);                                                                \
    if (!(_va == _vb)) {                                                           \
      ++g_failures;                                                                \
      std::cerr << "  FAIL " << __FILE__ << ":" << __LINE__ << " CHECK_EQ(" #a      \
                ", " #b ") got " << _va << " vs " << _vb << "\n";                 \
    }                                                                              \
  } while (0)

template <class F>
bool throwsError(F f, ErrCode code) {
  try {
    f();
  } catch (const Error& e) {
    return e.code() == code;
  } catch (...) {
    return false;
  }
  return false;
}

static std::string testRoot(const std::string& name) {
  std::string p = (fsstd::temp_directory_path() /
                   ("av_tests_" + std::to_string(::getpid()) + "_" + name))
                      .string();
  fs::removeAll(p);
  fs::mkdirs(p);
  return p;
}

static std::string payload(size_t n, uint64_t seed) {
  std::string s(n, 'x');
  for (size_t i = 0; i < n; ++i) s[i] = static_cast<char>((seed * 131 + i * 17 + (i >> 3)) & 0xFF);
  return s;
}

static std::string pad3(int i) {
  char b[8];
  std::snprintf(b, sizeof(b), "%03d", i);
  return b;
}

static std::string pad2u(uint64_t i) {
  char b[16];
  std::snprintf(b, sizeof(b), "%02llu", static_cast<unsigned long long>(i));
  return b;
}

// ---------------- crypto / codec ----------------

static void testCryptoVectors() {
  std::cout << "[test] crypto vectors\n";
  CHECK_EQ(Sha256::hex(""),
           "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  CHECK_EQ(Sha256::hex("abc"),
           "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  CHECK_EQ(Sha256::hex(std::string(1000000, 'a')),
           "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
  CHECK_EQ(crc32Ieee("123456789"), 0xCBF43926u);
  std::string raw = fromHex("00ff0a");
  CHECK(raw.size() == 3 && static_cast<unsigned char>(raw[0]) == 0 &&
        static_cast<unsigned char>(raw[1]) == 0xff &&
        static_cast<unsigned char>(raw[2]) == 0x0a);
  CHECK(fromHex("zz") .empty());
}

static void testManifestApplyAndPage() {
  std::cout << "[test] manifest apply + pagination\n";
  Manifest empty;
  std::vector<Op> ops1 = {
      makePut("a1", payload(100, 1)), makePut("a2", payload(100, 2)),
      makePut("b1", payload(100, 3)), makePut("b2", payload(100, 4)),
      makePut("ui/x", payload(100, 5)), makePut("ui/y", payload(100, 6)),
  };
  auto m1 = buildRelease(empty, ops1, 1, 1000);
  CHECK_EQ(m1->entries.size(), 6u);
  CHECK(m1->find("a1") != nullptr);
  CHECK(m1->find("missing") == nullptr);

  // Rename moves bytes; old name gone, new name resolves to same blob.
  std::vector<Op> ops2 = {makeRename("a1", "a1renamed"), makeDelete("b2"),
                          makePut("a2", payload(100, 99))};
  auto m2 = buildRelease(*m1, ops2, 2, 2000);
  CHECK(m2->find("a1") == nullptr);
  const Entry* rn = m2->find("a1renamed");
  CHECK(rn != nullptr && rn->blob == m1->find("a1")->blob);
  CHECK(m2->find("b2") == nullptr);
  CHECK_EQ(m2->entries.size(), 5u);
  CHECK(m2->find("a2")->blob != m1->find("a2")->blob);

  // Batch validation is all-or-nothing at the build level.
  CHECK(throwsError([&] { buildRelease(*m2, {makeRename("ghost", "x")}, 3, 1); },
                    ErrCode::Invalid));
  CHECK(throwsError([&] { buildRelease(*m2, {makeDelete("ghost")}, 3, 1); },
                    ErrCode::Invalid));
  CHECK(throwsError([&] { buildRelease(*m2, {makePut("", "x")}, 3, 1); },
                    ErrCode::Invalid));

  // Prefix pagination with cursors.
  Page p1 = m1->prefixPage("ui/", "", 1);
  CHECK_EQ(p1.items.size(), 1u);
  CHECK_EQ(p1.items[0].name, std::string("ui/x"));
  CHECK(p1.hasMore && !p1.nextCursor.empty());
  Page p2 = m1->prefixPage("ui/", p1.nextCursor, 10);
  CHECK_EQ(p2.items.size(), 1u);
  CHECK_EQ(p2.items[0].name, std::string("ui/y"));
  CHECK(!p2.hasMore);

  Page all = m1->prefixPage("", "", 2);
  CHECK_EQ(all.items.size(), 2u);
  CHECK_EQ(all.items[0].name, std::string("a1"));
  CHECK_EQ(all.items[1].name, std::string("a2"));
  Page all2 = m1->prefixPage("", all.nextCursor, 2);
  CHECK_EQ(all2.items[0].name, std::string("b1"));
  Page all3 = m1->prefixPage("", all2.nextCursor, 100);
  CHECK_EQ(all3.items.size(), 2u);  // cursor after b2 -> ui/x, ui/y
  CHECK_EQ(all3.items[0].name, std::string("ui/x"));
  CHECK_EQ(all3.items[1].name, std::string("ui/y"));
}

static void testManifestRoundtripAndCorrupt() {
  std::cout << "[test] manifest encode/decode + CRC\n";
  Manifest empty;
  auto m0 = buildRelease(empty, {makePut("old name", "bytes-old"),
                                 makePut("gone", "bye"),
                                 makePut("中文/素材.png", payload(4096, 7))},
                        41, 123400);
  auto m2 = buildRelease(*m0, {makeRename("old name", "new name"), makeDelete("gone")},
                        42, 123456);
  std::string enc = m2->encode();
  auto dec = Manifest::decode(enc);
  CHECK_EQ(dec->id, 42u);
  CHECK_EQ(dec->parentId, 41u);
  CHECK_EQ(dec->entries.size(), 2u);
  CHECK(dec->find("new name") != nullptr);
  CHECK(dec->find("中文/素材.png") != nullptr);
  CHECK_EQ(dec->ops.size(), 2u);
  CHECK(dec->ops[0].type == OpType::Rename);
  CHECK_EQ(dec->ops[0].newName, std::string("new name"));

  std::string bad = enc;
  bad[10] ^= 0xFF;  // flip a payload byte -> CRC mismatch
  CHECK(throwsError([&] { Manifest::decode(bad); }, ErrCode::Corrupt));
  CHECK(throwsError([&] { Manifest::decode("not a manifest at all"); }, ErrCode::Corrupt));
}

// ---------------- WAL ----------------

static void testWalRecoveryAndCheckpoint() {
  std::cout << "[test] wal frames, torn tail, checkpoint\n";
  std::string dir = testRoot("wal");
  std::string wp = dir + "/wal.log";
  {
    Wal w(wp);
    Manifest e;
    auto m1 = buildRelease(e, {makePut("a", "1")}, 1, 1);
    w.appendCommit(*m1);
    auto r1 = w.recover();
    CHECK(r1.has_value() && r1->id == 1);
    auto m2 = buildRelease(*m1, {makePut("b", "2")}, 2, 2);
    w.appendCommit(*m2);
    auto r2 = w.recover();
    CHECK(r2 && r2->id == 2);

    // Torn/corrupt tail must be truncated and ignored.
    std::string garbage(37, '\xAB');
    fs::writeFile(wp, fs::readFile(wp) + garbage);
    auto r3 = w.recover();
    CHECK(r3 && r3->id == 2);
    CHECK_EQ(w.sizeBytes(), fs::readFile(wp).size());  // truncated to valid end

    // Checkpoint rewrite then a new commit replays correctly.
    Wal::Record rec2;
    rec2.id = 2; rec2.parentId = 1; rec2.createdAtMs = 2; rec2.opCount = 1;
    rec2.manifestFile = releaseFileName(2);
    w.writeCheckpoint(rec2);
    auto r4 = w.recover();
    CHECK(r4 && r4->id == 2 && r4->type == Wal::kCheckpoint);
    auto m3 = buildRelease(*m2, {makePut("c", "3")}, 3, 3);
    w.appendCommit(*m3);
    auto r5 = w.recover();
    CHECK(r5 && r5->id == 3);
  }
}

// ---------------- Store end-to-end semantics ----------------

static void testSnapshotRenameIsolation() {
  std::cout << "[test] snapshot isolation across rename/re-add\n";
  std::string root = testRoot("snap");
  auto store = Store::open(root);
  std::string A(4096, 'A');
  CHECK_EQ(store->publish({makePut("a.txt", A)}), 1u);

  auto s1 = store->snapshot(1);
  CHECK_EQ(s1->releaseId(), 1u);
  CHECK(s1->lookup("a.txt").has_value());
  CHECK(!s1->lookup("b.txt").has_value());
  Page p = s1->listPrefix("", "", 100);
  CHECK_EQ(p.items.size(), 1u);
  CHECK_EQ(p.items[0].name, std::string("a.txt"));
  CHECK_EQ(s1->readContent("a.txt"), A);

  CHECK_EQ(store->publish({makeRename("a.txt", "b.txt")}), 2u);
  // Old snapshot still sees the old name and bytes; never the new name.
  CHECK(s1->lookup("a.txt").has_value());
  CHECK(!s1->lookup("b.txt").has_value());
  CHECK_EQ(s1->readContent("a.txt"), A);
  Page p1 = s1->listPrefix("", "", 100);
  CHECK_EQ(p1.items.size(), 1u);
  CHECK_EQ(p1.items[0].name, std::string("a.txt"));

  auto s2 = store->snapshot(2);
  CHECK(!s2->lookup("a.txt").has_value());
  auto eb = s2->lookup("b.txt");
  CHECK(eb.has_value() && eb->blob == s1->lookup("a.txt")->blob);
  CHECK_EQ(s2->readContent("b.txt"), A);

  // Re-add a.txt with new bytes in release 3; s1 must remain frozen on v1.
  std::string B(4096, 'B');
  CHECK_EQ(store->publish({makePut("a.txt", B)}), 3u);
  CHECK_EQ(s1->readContent("a.txt"), A);
  auto s3 = store->snapshot(3);
  CHECK_EQ(s3->readContent("a.txt"), B);
  CHECK_EQ(s3->readContent("b.txt"), A);

  std::vector<std::string> errs;
  CHECK(store->checkIntegrity(&errs));
  if (!errs.empty()) for (auto& e : errs) std::cerr << "    " << e << "\n";
}

static void testPrefixPaginationAcrossReleases() {
  std::cout << "[test] prefix pagination stability\n";
  std::string root = testRoot("page");
  auto store = Store::open(root);
  std::vector<Op> ops;
  for (int i = 0; i < 50; ++i) ops.push_back(makePut("dir/file_" + pad3(i) + ".dat", payload(4096, i)));
  store->publish(ops);
  auto snap = store->headSnapshot();
  std::vector<std::string> seen;
  std::string cursor;
  int pages = 0;
  while (true) {
    Page p = snap->listPrefix("dir/", cursor, 7);
    for (auto& e : p.items) seen.push_back(e.name);
    ++pages;
    if (!p.hasMore) break;
    cursor = p.nextCursor;
    CHECK(pages < 20);
  }
  CHECK_EQ(seen.size(), 50u);
  std::sort(seen.begin(), seen.end());
  for (int i = 1; i < 50; ++i) CHECK(seen[i - 1] < seen[i]);  // no dup, sorted
}

static void testGcPinsAndReclaim() {
  std::cout << "[test] GC honors pins and reclaims unreachable versions\n";
  std::string root = testRoot("gc");
  auto store = Store::open(root);
  std::string v1 = payload(8192, 11);
  store->publish({makePut("p/a", v1)});
  BlobId oldBlob = store->snapshot(1)->manifest().find("p/a")->blob;
  std::string oldBlobPath = store->blobs().pathFor(oldBlob);

  for (uint64_t i = 2; i <= 20; ++i) {
    store->publish({makePut("p/a", payload(8192, 1000 + i)),
                    makePut("p/touch_" + pad2u(i), payload(4096, i))});
  }
  CHECK(fs::exists(oldBlobPath));

  // Long reader pinned to release 1 while GC runs with a tiny retention window.
  auto pinned = store->snapshot(1);
  GcReport r = store->gc(GcOptions{/*keepRecent=*/2, /*ttl=*/60000});
  bool sawPin = false;
  for (auto id : r.retainedReleases) if (id == 1) sawPin = true;
  CHECK(sawPin);
  CHECK_EQ(r.manifestsRemoved, 17u);  // ids 2..18 reclaimed; 1 pinned, 19/20 recent
  CHECK(fs::exists(oldBlobPath));  // pinned blob survives
  CHECK_EQ(pinned->readContent("p/a"), v1);
  std::vector<std::string> errs;
  CHECK(store->checkIntegrity(&errs));

  // Release the reader; aggressive GC keeps only head. Old version is reclaimed.
  pinned.reset();
  GcReport r2 = store->gc(GcOptions{0, 60000});
  auto ids = store->listReleaseIds();
  CHECK_EQ(ids.size(), 1u);
  CHECK_EQ(ids[0], 20u);
  CHECK(!fs::exists(oldBlobPath));
  CHECK_EQ(r2.manifestsRemoved, 2u);  // release 1 (pin gone) and release 19
  CHECK(r2.blobFilesRemoved > 0);
  CHECK(store->checkIntegrity(&errs));
}

static void testCrashRecoverySimulated() {
  std::cout << "[test] reopen after torn wal / orphan manifest\n";
  std::string root = testRoot("crash");
  {
    auto store = Store::open(root);
    store->publish({makePut("keep/a", payload(4096, 1))});
    store->publish({makePut("keep/b", payload(4096, 2))});
  }
  // Torn WAL tail.
  std::string wp = root + "/wal/wal.log";
  fs::writeFile(wp, fs::readFile(wp) + std::string(6, '\x00'));
  {
    auto store = Store::open(root);
    CHECK_EQ(store->headId(), 2u);
    std::vector<std::string> errs;
    CHECK(store->checkIntegrity(&errs));
    if (!errs.empty()) for (auto& e : errs) std::cerr << "    " << e << "\n";
    // New publish after recovery reuses the dense next id.
    CHECK_EQ(store->publish({makePut("keep/c", payload(4096, 3))}), 3u);
  }

  // Orphan manifest id=4 (crashed after manifest rename, before WAL commit).
  {
    Manifest fake;
    fake.id = 4; fake.parentId = 3; fake.createdAtMs = 1;
    fake.entries.push_back(Entry{"ghost", "0000000000000000000000000000000000000000000000000000000000000000", 0});
    fs::writeFileAtomic(releasePath(root, 4), fake.encode());
    auto store = Store::open(root);
    CHECK_EQ(store->headId(), 3u);
    auto ids = store->listReleaseIds();
    CHECK(std::find(ids.begin(), ids.end(), 4u) == ids.end());
    CHECK_EQ(store->publish({makePut("keep/d", payload(4096, 4))}), 4u);
    std::vector<std::string> errs;
    CHECK(store->checkIntegrity(&errs));
  }
}

static void testConcurrentPublishersAndReaders() {
  std::cout << "[test] in-process concurrency (writers + readers + gc)\n";
  std::string root = testRoot("conc");
  auto store = Store::open(root);
  std::vector<Op> seed;
  for (int i = 0; i < 64; ++i) seed.push_back(makePut("seed/asset_" + pad3(i), payload(512, i)));
  store->publish(seed);

  std::atomic<bool> stopGc{false};
  std::atomic<int> readerErrors{0};
  std::atomic<uint64_t> reads{0};

  std::thread gcThread([&] {
    while (!stopGc.load()) {
      store->gc(GcOptions{4, 5000});
      std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
  });

  std::vector<std::thread> readers;
  for (int r = 0; r < 4; ++r) {
    (void)r;
    readers.emplace_back([&] {
      for (int iter = 0; iter < 60; ++iter) {
        try {
          // headSnapshot() resolves head and registers its pin under the same
          // lock as GC, so the version cannot be reclaimed mid-acquisition.
          auto snap = store->headSnapshot();
          const auto& m = snap->manifest();
          // Sortedness of the immutable snapshot table.
          for (size_t i = 1; i < m.entries.size(); ++i)
            if (m.entries[i - 1].name >= m.entries[i].name) { ++readerErrors; break; }
          // Point / page / content must all agree inside this one snapshot.
          Page p = snap->listPrefix("seed/", "", 1000);
          uint64_t seedEntries = 0;
          for (const Entry& e : m.entries) {
            if (e.name.rfind("seed/", 0) != 0 && e.name.rfind("w", 0) != 0) continue;
            if (e.name.rfind("seed/", 0) == 0) ++seedEntries;
            auto got = snap->lookup(e.name);
            if (!got.has_value() || got->blob != e.blob) { ++readerErrors; return; }
            std::string bytes = snap->readContent(e.name);
            if (Sha256::hex(bytes) != e.blob || bytes.size() != e.size) {
              ++readerErrors;
              return;
            }
            ++reads;
          }
          if (p.items.size() != seedEntries) { ++readerErrors; return; }
          std::this_thread::sleep_for(std::chrono::microseconds(200));
        } catch (const std::exception& e) {
          std::cerr << "    reader error: " << e.what() << "\n";
          ++readerErrors;
          return;
        }
      }
    });
  }

  std::vector<std::thread> writers;
  for (int w = 0; w < 4; ++w) {
    writers.emplace_back([&, w] {
      for (int batch = 0; batch < 60; ++batch) {
        std::vector<Op> ops;
        for (int k = 0; k < 8; ++k) {
          int idx = batch * 8 + k;
          ops.push_back(makePut("w" + std::to_string(w) + "/a_" + std::to_string(idx),
                                payload(256 + (idx % 7) * 64, 5000 + w * 100000 + idx)));
        }
        try {
          store->publish(ops);
        } catch (const std::exception& e) {
          std::cerr << "    writer error: " << e.what() << "\n";
          ++readerErrors;
          return;
        }
      }
    });
  }
  for (auto& t : writers) t.join();
  for (auto& t : readers) t.join();
  stopGc.store(true);
  gcThread.join();

  CHECK_EQ(readerErrors.load(), 0);
  CHECK(reads.load() > 10000);
  std::vector<std::string> errs;
  CHECK(store->checkIntegrity(&errs));
  if (!errs.empty()) for (auto& e : errs) std::cerr << "    " << e << "\n";
  GcReport fin = store->gc(GcOptions{8, 60000});
  CHECK(fin.blobFilesRemoved >= 0);
  CHECK(store->checkIntegrity(&errs));
}

int main() {
  std::cout << "assetvault unit tests\n";
  testCryptoVectors();
  testManifestApplyAndPage();
  testManifestRoundtripAndCorrupt();
  testWalRecoveryAndCheckpoint();
  testSnapshotRenameIsolation();
  testPrefixPaginationAcrossReleases();
  testGcPinsAndReclaim();
  testCrashRecoverySimulated();
  testConcurrentPublishersAndReaders();

  std::cout << "\n" << g_checks << " checks, " << g_failures << " failures\n";
  return g_failures == 0 ? 0 : 1;
}
