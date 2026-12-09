// Engine / state-store / online-archival integration tests.
#include "txnlog/state_store.h"
#include "tests/test_util.h"
#include "src/frame_codec.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <map>
#include <random>
#include <thread>

using namespace txnlog;
using namespace testutil;

static Config reopen_cfg(const std::string& dir) {
    Config c;
    c.root = dir;
    c.coalesce_us = 16;
    c.segment_max_bytes = 64ull * 1024 * 1024;
    return c;
}

// ------------------------------------------------------------- concurrent KV
static void test_engine_concurrent_kv() {
    std::printf("[test] Engine: 8 threads mixed KV events, restart equality\n");
    std::string dir = temp_dir("txn-kv");
    std::vector<std::pair<std::string, std::string>> before;
    uint64_t seqBefore = 0;
    {
        Config c;
        c.root = dir;
        c.coalesce_us = 24;
        c.segment_max_bytes = 16ull * 1024 * 1024;
        Engine eng(c);

        constexpr int T = 8, PER = 2500;
        std::atomic<bool> start{false};
        std::vector<std::thread> ths;
        for (int t = 0; t < T; ++t) {
            ths.emplace_back([&, t] {
                std::mt19937 rng(2000 + t);
                while (!start.load()) std::this_thread::yield();
                for (int i = 0; i < PER; ++i) {
                    int op = rng() % 10;
                    std::string key = "k" + std::to_string(rng() % 48);
                    if (op < 6) {
                        size_t vl = 1 + rng() % 128;
                        std::string val(vl, 'z');
                        for (size_t k = 0; k < vl; ++k)
                            val[k] = static_cast<char>('a' + rng() % 26);
                        eng.put(key, val);
                    } else if (op < 8) {
                        eng.add("counter-" + std::to_string(rng() % 8),
                                static_cast<int64_t>(rng() % 200) - 100);
                    } else {
                        eng.erase(key);
                    }
                }
            });
        }
        start.store(true);
        for (auto& th : ths) th.join();

        CHECK_EQ(eng.applied_seq(), (uint64_t)T * PER);
        before = eng.dump();
        seqBefore = eng.applied_seq();
        CHECK(before.size() <= 48 + 8);
        eng.close();
    }
    {
        Config c;
        c.root = dir;
        Engine eng2(c);
        CHECK_EQ(eng2.applied_seq(), seqBefore);
        auto after = eng2.dump();
        CHECK_EQ(after.size(), before.size());
        if (after != before) {
            for (size_t i = 0; i < std::min(after.size(), before.size()); ++i)
                if (after[i] != before[i])
                    std::printf("    state diff at %zu: %s=%s vs %s=%s\n", i,
                                after[i].first.c_str(), after[i].second.c_str(),
                                before[i].first.c_str(), before[i].second.c_str());
        }
        CHECK(after == before);

        // Independent rebuild straight from the log through the same codec.
        KVState fresh;
        uint64_t n = eng2.log().replay_all([&](uint64_t s, const uint8_t* d, size_t l) {
            fresh.apply_replayed(s, d, l);
            return true;
        });
        CHECK_EQ(n, seqBefore);
        CHECK(fresh.dump() == before);
        eng2.close();
    }
    rm_rf(dir);
}

// ------------------------------------------------------------- snapshot + prune
static void test_checkpoint_prune_restart() {
    std::printf("[test] checkpoint+snapshot+archive+prune, restart from snapshot\n");
    std::string dir = temp_dir("txn-snap");
    uint64_t snapSeq = 0;
    std::vector<std::pair<std::string, std::string>> before;
    uint64_t finalSeq = 0;
    {
        Config c;
        c.root = dir;
        c.coalesce_us = 8;
        c.segment_max_bytes = 4096; // force frequent rotation -> many segments
        Engine eng(c);

        auto workload = [&](int threads, int per, uint32_t seed) {
            std::atomic<bool> start{false};
            std::vector<std::thread> ths;
            for (int t = 0; t < threads; ++t) {
                ths.emplace_back([&, t, seed] {
                    std::mt19937 rng(seed + t);
                    while (!start.load()) std::this_thread::yield();
                    for (int i = 0; i < per; ++i) {
                        std::string key = "k" + std::to_string(rng() % 24);
                        if (rng() % 3 == 0)
                            eng.add("c" + std::to_string(rng() % 6),
                                    static_cast<int64_t>(rng() % 10) - 5);
                        else {
                            std::string v(1 + rng() % 40, 'v');
                            eng.put(key, v);
                        }
                    }
                });
            }
            start.store(true);
            for (auto& th : ths) th.join();
        };

        workload(4, 800, 11); // 3200 events -> many 4KB segments

        auto r = eng.checkpoint_and_archive(true);
        std::printf("    checkpoint: snapSeq=%llu moved=%zu pruned=%zu\n",
                    (unsigned long long)r.snapshot_seq, r.moved_files, r.pruned_files);
        CHECK(r.snapshot_seq > 0);
        CHECK(r.moved_files > 0);
        CHECK(r.pruned_files >= r.moved_files);
        snapSeq = r.snapshot_seq;

        // Snapshot file exists and is non-trivial.
        auto snap = eng.log().latest_snapshot();
        CHECK(snap.has_value());
        CHECK(snap->seq == snapSeq);
        CHECK(!read_file(snap->path).empty());

        // Archive files covered by the snapshot were reclaimed.
        CHECK(list_dir(dir + "/archive").empty());

        // More writes after the checkpoint; they must survive restart too.
        workload(4, 500, 99); // 2000 more
        finalSeq = eng.applied_seq();
        CHECK_EQ(finalSeq, 5200ull);
        before = eng.dump();
        eng.close();
    }
    {
        Config c;
        c.root = dir;
        c.segment_max_bytes = 4096;
        Engine eng2(c);
        CHECK_EQ(eng2.log().recovery_stats().snapshot_anchor_seq, snapSeq);
        CHECK_EQ(eng2.applied_seq(), finalSeq);
        auto after = eng2.dump();
        CHECK(after == before);
        eng2.close();
    }
    rm_rf(dir);
}

// ------------------------------------------------------------- online archive vs replay
static void test_online_archive_concurrent_replay() {
    std::printf("[test] online archive while writers + repeated replay run\n");
    std::string dir = temp_dir("txn-online-arc");
    constexpr int T = 8, PER = 1000;
    struct Sub { uint64_t seq; std::string payload; };
    std::vector<std::vector<Sub>> got(T);
    {
        Config c;
        c.root = dir;
        c.coalesce_us = 16;
        c.segment_max_bytes = 8192;
        auto log = TxnLog::open(c);

        std::atomic<bool> writersDone{false};
        std::atomic<bool> stopReader{false};
        std::atomic<uint64_t> replayPasses{0};
        std::atomic<uint64_t> replayMaxDelivered{0};

        std::thread reader([&] {
            uint64_t best = 0;
            while (!stopReader.load()) {
                uint64_t last = 0;
                uint64_t n = log->replay_all([&](uint64_t seq, const uint8_t*, size_t) {
                    CHECK(seq > last); // delivered stream must stay ordered/no dup
                    last = seq;
                    return true;
                });
                best = std::max(best, n);
                ++replayPasses;
            }
            replayMaxDelivered.store(best);
        });

        std::thread archiver([&] {
            while (!writersDone.load()) {
                try {
                    log->rotate();
                    log->archive_sealed();
                } catch (const std::exception& e) {
                    std::printf("    archiver error: %s\n", e.what());
                    CHECK(false);
                }
                std::this_thread::sleep_for(std::chrono::milliseconds(2));
            }
            try {
                log->rotate();
                size_t m = log->archive_sealed();
                (void)m;
            } catch (const std::exception& e) {
                std::printf("    final archive error: %s\n", e.what());
                CHECK(false);
            }
        });

        std::atomic<bool> start{false};
        std::vector<std::thread> ths;
        for (int t = 0; t < T; ++t) {
            ths.emplace_back([&, t] {
                std::mt19937 rng(3000 + t);
                while (!start.load()) std::this_thread::yield();
                for (int i = 0; i < PER; ++i) {
                    size_t plen = 1 + rng() % 180;
                    std::string p(plen, 'q');
                    p += "#" + std::to_string(t) + ":" + std::to_string(i);
                    uint64_t seq = log->append(p.data(), p.size());
                    got[t].push_back({seq, p});
                }
            });
        }
        start.store(true);
        for (auto& th : ths) th.join();
        writersDone.store(true);
        archiver.join();
        stopReader.store(true);
        reader.join();

        CHECK(replayPasses.load() > 0);
        CHECK(log->runtime_stats().archive_moves > 0);
        log->close();

        // Final restart: full history present exactly once, payloads intact.
        auto log2 = TxnLog::open(reopen_cfg(dir));
        std::map<uint64_t, std::string> onDisk;
        uint64_t n = log2->replay_all([&](uint64_t seq, const uint8_t* d, size_t len) {
            onDisk[seq].assign(reinterpret_cast<const char*>(d), len);
            return true;
        });
        CHECK_EQ(n, (uint64_t)T * PER);
        for (int t = 0; t < T; ++t)
            for (const auto& s : got[t])
                CHECK(onDisk[s.seq] == s.payload);
        log2->close();
    }
    rm_rf(dir);
}

// ------------------------------------------------------------- archive prune without snapshot safety
static void test_prune_archive_manual() {
    std::printf("[test] prune_archive_before removes only covered files\n");
    std::string dir = temp_dir("txn-prune");
    {
        Config c;
        c.root = dir;
        c.coalesce_us = 0;
        c.segment_max_bytes = 1024;
        auto log = TxnLog::open(c);
        for (int i = 0; i < 120; ++i) log->append("p" + std::to_string(i));
        log->rotate();
        size_t moved = log->archive_sealed();
        CHECK(moved >= 1);
        std::string arc = dir + "/archive";
        auto names = list_dir(arc);
        CHECK(!names.empty());
        // Nothing has last seq <= 0: prune removes nothing.
        CHECK_EQ(log->prune_archive_before(0), 0ull);
        // Prune everything up to 120.
        size_t removed = log->prune_archive_before(120);
        CHECK(removed >= 1);
        CHECK(list_dir(arc).empty());
        log->close();
    }
    rm_rf(dir);
}

void run_engine_tests() {
    test_engine_concurrent_kv();
    test_checkpoint_prune_restart();
    test_online_archive_concurrent_replay();
    test_prune_archive_manual();
}
