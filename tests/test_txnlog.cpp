// Unit + integration tests for the TxnLog core. Run via `make test`.
#include "txnlog/txnlog.h"
#include "tests/test_util.h"
#include "src/frame_codec.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <deque>
#include <map>
#include <random>
#include <thread>
#include <sys/stat.h>
#include <vector>

using namespace txnlog;
using namespace testutil;

void run_engine_tests(); // defined in test_engine.cpp

static Config test_cfg(const std::string& dir) {
    Config c;
    c.root = dir;
    c.coalesce_us = 16;
    c.segment_max_bytes = 64ull * 1024 * 1024;
    return c;
}

// ------------------------------------------------------------- basic concurrency
static void test_concurrent_commit_order() {
    std::printf("[test] concurrent commit order + payload mapping\n");
    std::string dir = temp_dir("txn-basic");
    CHECK(!dir.empty());
    {
        Config c = test_cfg(dir);
        c.coalesce_us = 32;
        auto log = TxnLog::open(c);

        constexpr int T = 8, PER = 2000;
        struct Sub { uint64_t seq; std::string payload; };
        std::vector<std::vector<Sub>> got(T);
        std::atomic<bool> start{false};
        std::vector<std::thread> ths;
        for (int t = 0; t < T; ++t) {
            ths.emplace_back([&, t] {
                std::mt19937 rng(1000 + t);
                while (!start.load()) std::this_thread::yield();
                for (int i = 0; i < PER; ++i) {
                    size_t plen = 1 + rng() % 200;
                    std::string p;
                    p.resize(plen);
                    p[0] = static_cast<char>('A' + (t % 26));
                    for (size_t k = 1; k < plen; ++k)
                        p[k] = static_cast<char>('a' + rng() % 26);
                    p += "#" + std::to_string(t) + ":" + std::to_string(i);
                    uint64_t seq = log->append(p.data(), p.size());
                    got[t].push_back({seq, p});
                }
            });
        }
        start.store(true);
        for (auto& th : ths) th.join();

        CHECK_EQ(log->recovery_stats().records_valid, 0ull); // pre-recovery object
        RuntimeStats rs = log->runtime_stats();
        CHECK_EQ(rs.appended, (uint64_t)T * PER);
        CHECK(rs.durable_batches > 0);
        CHECK(rs.fsync_calls == rs.durable_batches);
        log->close();

        // Reopen and verify the canonical ordered stream.
        auto log2 = TxnLog::open(test_cfg(dir));
        std::map<uint64_t, std::string> on_disk;
        uint64_t n = log2->replay_all([&](uint64_t seq, const uint8_t* d, size_t len) {
            on_disk[seq].assign(reinterpret_cast<const char*>(d), len);
            return true;
        });
        CHECK_EQ(n, (uint64_t)T * PER);
        CHECK_EQ(on_disk.size(), (size_t)T * PER);
        for (uint64_t s = 1; s <= (uint64_t)T * PER; ++s)
            CHECK(on_disk.count(s) == 1);
        for (int t = 0; t < T; ++t)
            for (const auto& sub : got[t])
                CHECK(on_disk[sub.seq] == sub.payload);
        CHECK_EQ(log2->next_seq(), (uint64_t)T * PER + 1);
        log2->close();
    }
    rm_rf(dir);
}

// ------------------------------------------------------------- reopen durability
static void test_reopen_durability() {
    std::printf("[test] clean close / reopen durability\n");
    std::string dir = temp_dir("txn-reopen");
    {
        auto log = TxnLog::open(test_cfg(dir));
        for (uint64_t i = 1; i <= 500; ++i) {
            std::string p = "rec-" + std::to_string(i);
            CHECK_EQ(log->append(p), i);
        }
        log->close();
    }
    {
        auto log = TxnLog::open(test_cfg(dir));
        uint64_t last = 0;
        uint64_t n = log->replay_all([&](uint64_t seq, const uint8_t* d, size_t len) {
            std::string s(reinterpret_cast<const char*>(d), len);
            CHECK_EQ(seq, last + 1);
            CHECK_EQ(s, "rec-" + std::to_string(seq));
            last = seq;
            return true;
        });
        CHECK_EQ(n, 500ull);
        CHECK_EQ(last, 500ull);
        log->close();
    }
    rm_rf(dir);
}

// ------------------------------------------------------------- torn tail
static void test_torn_tail() {
    std::printf("[test] tail half-write truncation recovery\n");
    std::string dir = temp_dir("txn-torn");
    const uint64_t N = 64;
    const size_t PLEN = 100;
    {
        Config c = test_cfg(dir);
        c.coalesce_us = 0; // one record per batch -> deterministic last frame
        auto log = TxnLog::open(c);
        for (uint64_t i = 1; i <= N; ++i) {
            std::string p(PLEN, 'x');
            p += std::to_string(i); // grows a bit; keep last payload known via p size
            log->append(p);
        }
        log->close();
    }
    std::string seg = latest_segment(dir);
    CHECK(!seg.empty());
    size_t sz = read_file(seg).size();
    CHECK(sz > 200);
    // Cut inside the final frame (frame total = 24 + payload_len + 4).
    truncate_file(seg, sz - 60);

    {
        auto log = TxnLog::open(test_cfg(dir));
        const RecoveryStats& rs = log->recovery_stats();
        CHECK_EQ(rs.truncated_files, 1ull);
        CHECK_EQ(rs.consistent_last_seq, N - 1);
        uint64_t n = log->replay_all([&](uint64_t seq, const uint8_t*, size_t) {
            CHECK(seq <= N - 1);
            return true;
        });
        CHECK_EQ(n, N - 1);
        // New writes continue exactly at the legal point.
        for (uint64_t i = 0; i < 20; ++i) {
            uint64_t expect = N + i; // N-1 recovered, next is N
            CHECK_EQ(log->append("after-torn-" + std::to_string(i)), expect);
        }
        log->close();
    }
    {
        auto log = TxnLog::open(test_cfg(dir));
        uint64_t expect = N - 1 + 20;
        CHECK_EQ(log->next_seq(), expect + 1);
        uint64_t n = log->replay_all([&](uint64_t seq, const uint8_t* d, size_t len) {
            if (seq > N - 1) {
                std::string s(reinterpret_cast<const char*>(d), len);
                CHECK_EQ(s, "after-torn-" + std::to_string(seq - N));
            }
            return true;
        });
        CHECK_EQ(n, N - 1 + 20);
        log->close();
    }
    rm_rf(dir);
}

// ------------------------------------------------------------- garbage tail
static void test_garbage_tail() {
    std::printf("[test] appended garbage bytes at tail\n");
    std::string dir = temp_dir("txn-garbage");
    {
        Config c = test_cfg(dir);
        c.coalesce_us = 0;
        auto log = TxnLog::open(c);
        for (int i = 0; i < 32; ++i) log->append("g" + std::to_string(i));
        log->close();
    }
    std::string seg = latest_segment(dir);
    std::vector<uint8_t> junk(128);
    std::mt19937 rng(7);
    for (auto& b : junk) b = static_cast<uint8_t>(rng());
    append_bytes(seg, junk.data(), junk.size());

    auto log = TxnLog::open(test_cfg(dir));
    CHECK_EQ(log->recovery_stats().truncated_files, 1ull);
    CHECK_EQ(log->recovery_stats().consistent_last_seq, 32ull);
    CHECK_EQ(log->replay_all([](uint64_t, const uint8_t*, size_t) { return true; }), 32ull);
    CHECK_EQ(log->append("new-after-garbage"), 33ull);
    log->close();
    rm_rf(dir);
}

// ------------------------------------------------------------- mid corruption across segments
static void test_corrupt_middle_cross_segment() {
    std::printf("[test] middle-segment corruption + later segments quarantine\n");
    std::string dir = temp_dir("txn-cross");
    {
        Config c = test_cfg(dir);
        c.coalesce_us = 0;
        c.segment_max_bytes = 2048;
        auto log = TxnLog::open(c);
        for (int i = 0; i < 300; ++i) {
            std::string p(120, 'v');
            p += std::to_string(i);
            log->append(p);
        }
        CHECK(log->runtime_stats().rotations >= 5);
        log->close();
    }
    std::vector<std::string> segs = list_dir(dir + "/segments");
    std::sort(segs.begin(), segs.end());
    CHECK(segs.size() >= 6);
    // Damage the third segment well inside its first payload.
    std::string victim = dir + "/segments/" + segs[2];
    size_t vsz = read_file(victim).size();
    CHECK(vsz > 260);
    flip_byte(victim, 200);

    {
        auto log = TxnLog::open(test_cfg(dir));
        const RecoveryStats& rs = log->recovery_stats();
        CHECK(rs.bad_frames >= 1);
        CHECK(rs.quarantined_files >= 1);
        uint64_t K = rs.consistent_last_seq;
        CHECK(K > 0 && K < 300);
        uint64_t seen = 0;
        uint64_t expectSeq = 1;
        log->replay_all([&](uint64_t seq, const uint8_t*, size_t) {
            CHECK_EQ(seq, expectSeq++);
            ++seen;
            return true;
        });
        CHECK_EQ(seen, K);
        // Continue from the legal point; no collision with quarantined ranges.
        for (int i = 0; i < 20; ++i)
            CHECK_EQ(log->append("post-corrupt-" + std::to_string(i)), K + 1 + i);
        log->close();

        // Quarantine actually holds the displaced later segments.
        CHECK(!list_dir(dir + "/quarantine").empty());

        // Second restart: the 20 new records are part of the contiguous tail.
        auto log2 = TxnLog::open(test_cfg(dir));
        CHECK_EQ(log2->recovery_stats().consistent_last_seq, K + 20);
        CHECK_EQ(log2->next_seq(), K + 21);
        uint64_t n = log2->replay_all([](uint64_t, const uint8_t*, size_t) { return true; });
        CHECK_EQ(n, K + 20);
        log2->close();
    }
    rm_rf(dir);
}

// ------------------------------------------------------------- duplicate seq delivery
static void test_duplicate_seq_delivery() {
    std::printf("[test] duplicate sequence copies (handoff overlap)\n");
    std::string dir = temp_dir("txn-dup");
    const uint64_t N = 120;
    {
        Config c = test_cfg(dir);
        c.coalesce_us = 0;
        auto log = TxnLog::open(c);
        for (uint64_t i = 1; i <= N; ++i)
            log->append("dup-payload-" + std::to_string(i));
        log->close();
    }
    std::string seg = latest_segment(dir);
    std::string arcDir = dir + "/archive";
    mkdir(arcDir.c_str(), 0755);
    std::string arc = arcDir + "/arc-" + frame::seq_name(1) + "-" + frame::seq_name(N) + ".log";
    std::vector<uint8_t> data = read_file(seg);
    write_file(arc, data); // identical copy left by an interrupted copy/archive

    auto log = TxnLog::open(test_cfg(dir));
    CHECK(log->recovery_stats().duplicate_records >= N);
    std::map<uint64_t, std::string> seen;
    uint64_t n = log->replay_all([&](uint64_t seq, const uint8_t* d, size_t len) {
        seen[seq].assign(reinterpret_cast<const char*>(d), len);
        return true;
    });
    CHECK_EQ(n, N);
    CHECK_EQ(seen.size(), (size_t)N);
    for (uint64_t i = 1; i <= N; ++i)
        CHECK_EQ(seen[i], "dup-payload-" + std::to_string(i));
    CHECK_EQ(log->append("after-dup"), N + 1);
    log->close();

    auto log2 = TxnLog::open(test_cfg(dir));
    CHECK_EQ(log2->replay_all([](uint64_t, const uint8_t*, size_t) { return true; }), N + 1);
    log2->close();
    rm_rf(dir);
}

// ------------------------------------------------------------- handoff leftovers
static void test_handoff_leftovers() {
    std::printf("[test] old/new archive handoff残局 + temp files\n");
    std::string dir = temp_dir("txn-handoff");
    const uint64_t N = 80;
    {
        Config c = test_cfg(dir);
        c.coalesce_us = 0;
        auto log = TxnLog::open(c);
        for (uint64_t i = 1; i <= N; ++i) log->append("h-" + std::to_string(i));
        log->close();
    }
    std::string seg = latest_segment(dir);
    std::string arcDir = dir + "/archive";
    std::string snapDir = dir + "/snapshots";
    mkdir(arcDir.c_str(), 0755);
    mkdir(snapDir.c_str(), 0755);

    // Stale temp files from crashed atomic writes.
    write_file(dir + "/manifest.bin.tmp", {1, 2, 3, 4});
    write_file(dir + "/segments/seg-000000000000000001.log.tmp", {9, 9, 9});
    write_file(snapDir + "/snap-000000000000000007.snap.tmp", {1, 1});

    // Old archive: duplicate of the hot segment (rename/copy handoff remnant).
    std::string oldArc = arcDir + "/arc-" + frame::seq_name(1) + "-" + frame::seq_name(N) + ".log";
    write_file(oldArc, read_file(seg));

    // New archive generation containing the next range 81..90 (synthetic valid
    // frames, as if a handoff advanced but the active segment was lost).
    std::vector<uint8_t> newArc;
    for (uint64_t s = N + 1; s <= N + 10; ++s) {
        std::string p = "new-arc-" + std::to_string(s);
        frame::encode(newArc, s, reinterpret_cast<const uint8_t*>(p.data()),
                      static_cast<uint32_t>(p.size()));
    }
    std::string newArcPath = arcDir + "/arc-" + frame::seq_name(N + 1) + "-" +
                             frame::seq_name(N + 10) + ".log";
    write_file(newArcPath, newArc);

    auto log = TxnLog::open(test_cfg(dir));
    CHECK_EQ(log->recovery_stats().temp_files_removed, 3ull);
    CHECK_EQ(log->recovery_stats().consistent_last_seq, N + 10);
    CHECK_EQ(log->next_seq(), N + 11);
    auto rootNames = list_dir(dir);
    CHECK(std::find(rootNames.begin(), rootNames.end(), "manifest.bin.tmp") ==
          rootNames.end());
    uint64_t n = log->replay_all([](uint64_t, const uint8_t*, size_t) { return true; });
    CHECK_EQ(n, N + 10);
    for (int i = 0; i < 5; ++i)
        CHECK_EQ(log->append("resume-" + std::to_string(i)), N + 11 + i);
    log->close();

    auto log2 = TxnLog::open(test_cfg(dir));
    CHECK_EQ(log2->replay_all([](uint64_t, const uint8_t*, size_t) { return true; }),
             N + 15);
    log2->close();
    rm_rf(dir);
}

// ------------------------------------------------------------- lock
static void test_process_lock() {
    std::printf("[test] exclusive process lock\n");
    std::string dir = temp_dir("txn-lock");
    {
        auto log = TxnLog::open(test_cfg(dir));
        bool threw = false;
        try {
            auto log2 = TxnLog::open(test_cfg(dir));
        } catch (const TxnLogError&) {
            threw = true;
        }
        CHECK(threw);
        log->close();
    }
    // Lock released after close: reopen must work.
    auto log = TxnLog::open(test_cfg(dir));
    CHECK_EQ(log->append("after-lock-release"), 1ull);
    log->close();
    rm_rf(dir);
}

// ------------------------------------------------------------- async pipeline
static void test_async_pipeline() {
    std::printf("[test] async pipelined append + wait_durable\n");
    std::string dir = temp_dir("txn-async");
    const int T = 4, PER = 3000, PIPE = 32;
    std::vector<std::vector<std::pair<uint64_t, std::string>>> got(T);
    {
        Config c = test_cfg(dir);
        c.coalesce_us = 8;
        auto log = TxnLog::open(c);
        std::atomic<bool> start{false};
        std::vector<std::thread> ths;
        for (int t = 0; t < T; ++t) {
            ths.emplace_back([&, t] {
                std::deque<uint64_t> inflight;
                while (!start.load()) std::this_thread::yield();
                for (int i = 0; i < PER; ++i) {
                    std::string p = "async-" + std::to_string(t) + "-" + std::to_string(i);
                    uint64_t seq = log->append_async(p.data(), p.size());
                    got[t].push_back({seq, p});
                    inflight.push_back(seq);
                    if ((int)inflight.size() >= PIPE) {
                        log->wait_durable(inflight.front());
                        inflight.pop_front();
                    }
                }
                while (!inflight.empty()) {
                    log->wait_durable(inflight.front());
                    inflight.pop_front();
                }
            });
        }
        start.store(true);
        for (auto& th : ths) th.join();
        CHECK(log->runtime_stats().appended == (uint64_t)T * PER);
        CHECK(log->runtime_stats().durable_batches >= 1);
        log->close();
    }
    auto log2 = TxnLog::open(test_cfg(dir));
    std::map<uint64_t, std::string> onDisk;
    uint64_t n = log2->replay_all([&](uint64_t seq, const uint8_t* d, size_t len) {
        onDisk[seq].assign(reinterpret_cast<const char*>(d), len);
        return true;
    });
    CHECK_EQ(n, (uint64_t)T * PER);
    for (int t = 0; t < T; ++t)
        for (const auto& kv : got[t])
            CHECK(onDisk[kv.first] == kv.second);
    log2->close();
    rm_rf(dir);
}

int main() {
    test_concurrent_commit_order();
    test_reopen_durability();
    test_torn_tail();
    test_garbage_tail();
    test_corrupt_middle_cross_segment();
    test_duplicate_seq_delivery();
    test_handoff_leftovers();
    test_process_lock();
    test_async_pipeline();
    run_engine_tests();

    std::printf("\n========================================\n");
    std::printf("checks=%d failures=%d\n", counts().checks, counts().failures);
    return counts().failures == 0 ? 0 : 1;
}
