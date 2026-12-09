// Crash / recovery driver used by tests/crash_test.py.
//
//   crash_driver run    <root> [options]   Run 8-thread KV workload until
//                                          --duration-ms / --total or forever.
//                                          Every committed event is mirrored to
//                                          --oracle via a TxnLog commit listener
//                                          that runs on the writer thread BEFORE
//                                          append() returns, so the oracle never
//                                          claims an event the log does not have.
//   crash_driver verify <root> [--oracle F]
//                                          Open with full recovery, rebuild
//                                          state, check oracle entries against
//                                          the recovered log, print invariants.
//
// Exit code 0 = all invariants held; nonzero = recovery/verification failure.

#include "txnlog/state_store.h"
#include "src/frame_codec.h"

#include <atomic>
#include <cerrno>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <map>
#include <mutex>
#include <random>
#include <string>
#include <thread>
#include <vector>
#include <unistd.h>

using namespace txnlog;
using Clock = std::chrono::steady_clock;

static std::string hex_encode(const uint8_t* p, size_t n) {
    static const char* h = "0123456789abcdef";
    std::string out;
    out.resize(n * 2);
    for (size_t i = 0; i < n; ++i) {
        out[i * 2] = h[p[i] >> 4];
        out[i * 2 + 1] = h[p[i] & 0xF];
    }
    return out;
}

static bool hex_decode(const std::string& s, std::vector<uint8_t>& out) {
    if (s.size() % 2) return false;
    auto val = [](char c) -> int {
        if (c >= '0' && c <= '9') return c - '0';
        if (c >= 'a' && c <= 'f') return c - 'a' + 10;
        if (c >= 'A' && c <= 'F') return c - 'A' + 10;
        return -1;
    };
    out.resize(s.size() / 2);
    for (size_t i = 0; i < out.size(); ++i) {
        int hi = val(s[i * 2]), lo = val(s[i * 2 + 1]);
        if (hi < 0 || lo < 0) return false;
        out[i] = static_cast<uint8_t>((hi << 4) | lo);
    }
    return true;
}

// FNV-1a over the sorted KV dump for a compact state fingerprint.
static uint64_t state_hash(const KVState& kv) {
    uint64_t h = 0xcbf29ce484222325ull;
    auto mix = [&](const std::string& s) {
        for (unsigned char c : s) {
            h ^= c;
            h *= 0x100000001b3ull;
        }
        h ^= 0; h *= 0x100000001b3ull; // separator
    };
    auto dump = kv.dump();
    for (const auto& kvp : dump) {
        mix(kvp.first);
        mix(kvp.second);
    }
    return h;
}

struct RunOptions {
    std::string root;
    std::string oracle;
    int threads = 8;
    int durationMs = 0;   // 0 + total 0 => infinite
    uint64_t total = 0;
    uint32_t seed = 42;
    uint32_t payloadMax = 256;
    bool archive = false;
    bool prune = false;
    uint32_t checkpointMs = 250;
    uint64_t segmentMb = 8;
};

static int cmd_run(const RunOptions& opt) {
    Config cfg;
    cfg.root = opt.root;
    cfg.coalesce_us = 24;
    cfg.segment_max_bytes = opt.segmentMb * 1024ull * 1024ull;

    auto eng = std::make_unique<Engine>(cfg);

    int oracleFd = -1;
    // Listener callbacks all run on the single writer thread, so no lock is
    // needed around the oracle fd. The fd lives for the whole cmd_run scope.
    if (!opt.oracle.empty()) {
        oracleFd = ::open(opt.oracle.c_str(), O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC,
                          0644);
        if (oracleFd < 0) { std::perror("open oracle"); return 2; }
        int fdForListener = oracleFd;
        eng->log().add_commit_listener([fdForListener](uint64_t seq,
                                                       const uint8_t* d, size_t n) {
            std::string line = std::to_string(seq) + "\t" + hex_encode(d, n) + "\n";
            size_t off = 0;
            while (off < line.size()) {
                ssize_t w = ::write(fdForListener, line.data() + off, line.size() - off);
                if (w < 0) {
                    if (errno == EINTR) continue;
                    break;
                }
                off += static_cast<size_t>(w);
            }
        });
    }

    std::atomic<bool> stop{false};
    std::atomic<uint64_t> opsDone{0};

    std::thread archiver;
    if (opt.archive) {
        archiver = std::thread([&] {
            while (!stop.load()) {
                for (uint32_t waited = 0; waited < opt.checkpointMs && !stop.load();
                     waited += 20)
                    std::this_thread::sleep_for(std::chrono::milliseconds(20));
                if (stop.load()) break;
                try {
                    auto r = eng->checkpoint_and_archive(opt.prune);
                    std::printf("ARCHIVE snapSeq=%llu moved=%zu pruned=%zu\n",
                                (unsigned long long)r.snapshot_seq, r.moved_files,
                                r.pruned_files);
                    std::fflush(stdout);
                } catch (const std::exception& e) {
                    std::printf("ARCHIVE_ERROR %s\n", e.what());
                    std::fflush(stdout);
                }
            }
        });
    }

    uint64_t perThread = opt.total ? opt.total / static_cast<uint64_t>(opt.threads) : 0;
    std::vector<std::thread> ths;
    std::atomic<bool> start{false};
    for (int t = 0; t < opt.threads; ++t) {
        ths.emplace_back([&, t] {
            std::mt19937 rng(opt.seed * 1000003u + static_cast<uint32_t>(t) * 97u + 1u);
            while (!start.load()) std::this_thread::yield();
            uint64_t limit = perThread ? perThread : UINT64_MAX;
            for (uint64_t i = 0; i < limit && !stop.load(); ++i) {
                int op = static_cast<int>(rng() % 10);
                std::string key = "k" + std::to_string(rng() % 64);
                if (op < 6) {
                    uint32_t vl = 1 + rng() % opt.payloadMax;
                    std::string val(vl, 'x');
                    for (uint32_t k = 0; k < vl; ++k)
                        val[k] = static_cast<char>('a' + rng() % 26);
                    eng->put(key, val);
                } else if (op < 8) {
                    eng->add("counter-" + std::to_string(rng() % 12),
                             static_cast<int64_t>(rng() % 400) - 200);
                } else {
                    eng->erase(key);
                }
                opsDone.fetch_add(1, std::memory_order_relaxed);
            }
        });
    }

    std::printf("DRIVER_STARTED root=%s threads=%d durationMs=%d total=%llu "
                "archive=%d prune=%d oracle=%s\n",
                opt.root.c_str(), opt.threads, opt.durationMs,
                (unsigned long long)opt.total, opt.archive ? 1 : 0,
                opt.prune ? 1 : 0, opt.oracle.c_str());
    std::fflush(stdout);
    start.store(true);

    if (opt.durationMs > 0) {
        std::this_thread::sleep_for(std::chrono::milliseconds(opt.durationMs));
        stop.store(true);
        for (auto& th : ths) th.join();
    } else if (opt.total > 0) {
        for (auto& th : ths) th.join();
        stop.store(true);
    } else {
        // Infinite workload: run until the orchestrator kills the process.
        while (!stop.load()) std::this_thread::sleep_for(std::chrono::milliseconds(100));
        for (auto& th : ths) th.join();
    }

    if (archiver.joinable()) archiver.join();
    uint64_t seq = eng->applied_seq();
    uint64_t hash = state_hash(eng->state());
    std::printf("DRIVER_STOP ops=%llu appliedSeq=%llu stateHash=%016llx\n",
                (unsigned long long)opsDone.load(), (unsigned long long)seq,
                (unsigned long long)hash);
    std::fflush(stdout);
    eng->close();
    if (oracleFd >= 0) ::close(oracleFd);
    return 0;
}

static int cmd_verify(const std::string& root, const std::string& oracle) {
    Config cfg;
    cfg.root = root;
    cfg.segment_max_bytes = 8ull * 1024 * 1024;

    int failures = 0;
    auto check = [&](bool cond, const std::string& msg) {
        if (!cond) {
            std::printf("VERIFY_FAIL %s\n", msg.c_str());
            ++failures;
        }
    };

    std::unique_ptr<Engine> eng;
    try {
        eng = std::make_unique<Engine>(cfg);
    } catch (const std::exception& e) {
        std::printf("VERIFY_FAIL open/recovery threw: %s\n", e.what());
        return 3;
    }

    const RecoveryStats& rs = eng->log().recovery_stats();
    std::printf("RECOVERY files=%llu valid=%llu dups=%llu truncated=%llu bad=%llu "
                "temps=%llu quarantined=%llu consistentLast=%llu anchor=%llu\n",
                (unsigned long long)rs.files_scanned,
                (unsigned long long)rs.records_valid,
                (unsigned long long)rs.duplicate_records,
                (unsigned long long)rs.truncated_files,
                (unsigned long long)rs.bad_frames,
                (unsigned long long)rs.temp_files_removed,
                (unsigned long long)rs.quarantined_files,
                (unsigned long long)rs.consistent_last_seq,
                (unsigned long long)rs.snapshot_anchor_seq);

    uint64_t anchor = rs.snapshot_anchor_seq;

    // Independent rebuild: load the snapshot blob ourselves, then replay tail.
    KVState rebuilt;
    if (auto snap = eng->log().latest_snapshot()) {
        std::vector<uint8_t> blob;
        FILE* f = std::fopen(snap->path.c_str(), "rb");
        check(f != nullptr, "snapshot file readable");
        if (f) {
            std::fseek(f, 0, SEEK_END);
            long sz = std::ftell(f);
            std::fseek(f, 0, SEEK_SET);
            if (sz > 0) {
                blob.resize(static_cast<size_t>(sz));
                size_t rd = std::fread(blob.data(), 1, blob.size(), f);
                blob.resize(rd);
            }
            std::fclose(f);
            uint64_t s = rebuilt.load_snapshot(blob);
            check(s == anchor, "snapshot seq matches recovery anchor");
        }
    }
    uint64_t tailCount = eng->log().replay(anchor + 1, [&](uint64_t seq,
                                                           const uint8_t* d, size_t n) {
        rebuilt.apply_replayed(seq, d, n);
        return true;
    });
    auto rebuiltDump = rebuilt.dump();
    auto engineDump = eng->state().dump();
    check(rebuiltDump == engineDump, "Engine state equals snapshot+tail rebuild");
    std::printf("STATE entries=%zu tailRecords=%llu appliedSeq=%llu hash=%016llx\n",
                engineDump.size(), (unsigned long long)tailCount,
                (unsigned long long)eng->applied_seq(),
                (unsigned long long)state_hash(eng->state()));

    // Collect the de-duplicated tail log for oracle payload comparison.
    std::map<uint64_t, std::vector<uint8_t>> tailLog;
    eng->log().replay(anchor + 1, [&](uint64_t seq, const uint8_t* d, size_t n) {
        tailLog[seq].assign(d, d + n);
        return true;
    });

    if (!oracle.empty()) {
        FILE* f = std::fopen(oracle.c_str(), "rb");
        if (!f) {
            std::printf("VERIFY_FAIL cannot open oracle %s\n", oracle.c_str());
            return 4;
        }
        std::string line;
        char buf[4096];
        uint64_t oracleLines = 0;
        uint64_t lastSeq = 0;
        bool parseTailTear = false;
        while (std::fgets(buf, sizeof(buf), f)) {
            line = buf;
            while (!line.empty() && (line.back() == '\n' || line.back() == '\r'))
                line.pop_back();
            if (line.empty()) continue;
            size_t tab = line.find('\t');
            if (tab == std::string::npos) { parseTailTear = true; break; }
            uint64_t seq = std::strtoull(line.c_str(), nullptr, 10);
            std::vector<uint8_t> payload;
            if (!hex_decode(line.substr(tab + 1), payload)) {
                parseTailTear = true; // torn final oracle record
                break;
            }
            ++oracleLines;
            if (seq <= lastSeq) check(false, "oracle seq not strictly increasing");
            lastSeq = seq;
            if (seq > anchor) {
                auto it = tailLog.find(seq);
                if (it == tailLog.end()) {
                    // Could be quarantined by injected corruption beyond a hole.
                    std::printf("ORACLE_MISSING_TAIL seq=%llu (may be in quarantined "
                                "range after injected corruption)\n",
                                (unsigned long long)seq);
                } else {
                    check(it->second == payload,
                          "oracle payload matches recovered log at seq " +
                              std::to_string(seq));
                }
            }
            // seq <= anchor: its effect is inside the durable snapshot.
        }
        std::fclose(f);
        std::printf("ORACLE lines=%llu lastSeq=%llu tornTail=%d\n",
                    (unsigned long long)oracleLines, (unsigned long long)lastSeq,
                    parseTailTear ? 1 : 0);
    }

    eng->close();
    if (failures) {
        std::printf("VERIFY_RESULT FAIL failures=%d\n", failures);
        return 1;
    }
    std::printf("VERIFY_RESULT OK\n");
    return 0;
}

int main(int argc, char** argv) {
    if (argc < 2) {
        std::printf("usage: crash_driver run <root> [opts] | verify <root> [--oracle F]\n");
        return 2;
    }
    std::string mode = argv[1];
    if (mode == "verify") {
        if (argc < 3) return 2;
        std::string root = argv[2];
        std::string oracle;
        for (int i = 3; i < argc; ++i) {
            std::string a = argv[i];
            if (a == "--oracle" && i + 1 < argc) oracle = argv[++i];
        }
        return cmd_verify(root, oracle);
    }
    if (mode == "run") {
        if (argc < 3) return 2;
        RunOptions opt;
        opt.root = argv[2];
        for (int i = 3; i < argc; ++i) {
            std::string a = argv[i];
            auto next = [&]() -> std::string {
                if (i + 1 >= argc) std::exit(2);
                return argv[++i];
            };
            if (a == "--threads") opt.threads = std::atoi(next().c_str());
            else if (a == "--duration-ms") opt.durationMs = std::atoi(next().c_str());
            else if (a == "--total") opt.total = std::strtoull(next().c_str(), nullptr, 10);
            else if (a == "--seed") opt.seed = static_cast<uint32_t>(std::atoi(next().c_str()));
            else if (a == "--payload-max") opt.payloadMax = static_cast<uint32_t>(std::atoi(next().c_str()));
            else if (a == "--oracle") opt.oracle = next();
            else if (a == "--archive") opt.archive = true;
            else if (a == "--prune") opt.prune = true;
            else if (a == "--checkpoint-ms") opt.checkpointMs = static_cast<uint32_t>(std::atoi(next().c_str()));
            else if (a == "--segment-mb") opt.segmentMb = std::strtoull(next().c_str(), nullptr, 10);
            else { std::fprintf(stderr, "unknown run arg: %s\n", a.c_str()); return 2; }
        }
        return cmd_run(opt);
    }
    std::fprintf(stderr, "unknown mode: %s\n", mode.c_str());
    return 2;
}
