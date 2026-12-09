// Throughput / tail-latency benchmark for TxnLog vs naive serial per-record
// fsync. Also includes a long-running stress mode that samples RSS and fd
// count while 8 threads commit and an archive thread rotates/moves segments.
//
//   bench_txnlog --records 40000 --threads 8 --payload 256
//   bench_txnlog --stress 20

#include "txnlog/txnlog.h"
#include "src/frame_codec.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <string>
#include <thread>
#include <vector>

#if defined(__APPLE__)
#include <mach/mach.h>
#include <mach/task_info.h>
#else
#include <sys/resource.h>
#endif
#include <fcntl.h>
#include <unistd.h>

using namespace txnlog;
using Clock = std::chrono::steady_clock;

static double now_s() {
    return std::chrono::duration<double>(Clock::now().time_since_epoch()).count();
}

static uint64_t rss_bytes() {
#if defined(__APPLE__)
    mach_task_basic_info_data_t info;
    mach_msg_type_number_t count = MACH_TASK_BASIC_INFO_COUNT;
    if (task_info(mach_task_self(), MACH_TASK_BASIC_INFO,
                  reinterpret_cast<task_info_t>(&info), &count) == KERN_SUCCESS)
        return static_cast<uint64_t>(info.resident_size);
    return 0;
#else
    FILE* f = std::fopen("/proc/self/status", "r");
    if (!f) return 0;
    char line[256];
    uint64_t kb = 0;
    while (std::fgets(line, sizeof(line), f))
        if (std::strncmp(line, "VmRSS:", 6) == 0) { kb = std::strtoull(line + 6, nullptr, 10); break; }
    std::fclose(f);
    return kb * 1024;
#endif
}

static int open_fd_count() {
    int n = 0;
    int maxfd = ::getdtablesize();
    for (int fd = 0; fd < maxfd; ++fd)
        if (::fcntl(fd, F_GETFD) != -1) ++n;
    return n;
}

struct Percentiles {
    double p50, p90, p99, p999, max_ns;
};

static Percentiles percentile_report(std::vector<uint64_t> lat) {
    std::sort(lat.begin(), lat.end());
    auto at = [&](double q) -> uint64_t {
        if (lat.empty()) return 0;
        size_t idx = static_cast<size_t>(q * (lat.size() - 1));
        return lat[idx];
    };
    return {static_cast<double>(at(0.50)), static_cast<double>(at(0.90)),
            static_cast<double>(at(0.99)), static_cast<double>(at(0.999)),
            lat.empty() ? 0.0 : static_cast<double>(lat.back())};
}

static void print_latency(const char* tag, const Percentiles& p) {
    std::printf("    %-18s p50=%8.2fus p90=%8.2fus p99=%9.2fus "
                "p999=%9.2fus max=%9.2fus\n",
                tag, p.p50 / 1e3, p.p90 / 1e3, p.p99 / 1e3, p.p999 / 1e3,
                p.max_ns / 1e3);
}

// Naive baseline: one frame, one write, one fsync per record, single thread.
static void run_serial(const std::string& dir, uint64_t records, uint32_t plen) {
    std::string path = dir + "/serial-wal.log";
    int fd = ::open(path.c_str(), O_RDWR | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
    if (fd < 0) { std::perror("serial open"); std::exit(2); }

    std::vector<uint8_t> payload(plen, 'x');
    std::vector<uint64_t> lat;
    lat.reserve(records);
    std::vector<uint8_t> frame;

    double t0 = now_s();
    for (uint64_t i = 1; i <= records; ++i) {
        frame.clear();
        // Vary a few bytes so the workload is not purely copy-only.
        payload[0] = static_cast<uint8_t>(i & 0xFF);
        frame::encode(frame, i, payload.data(), plen);
        auto a = Clock::now();
        size_t off = 0;
        while (off < frame.size()) {
            ssize_t w = ::write(fd, frame.data() + off, frame.size() - off);
            if (w < 0) { std::perror("write"); std::exit(2); }
            off += static_cast<size_t>(w);
        }
        if (::fsync(fd) != 0) { std::perror("fsync"); std::exit(2); }
        auto b = Clock::now();
        lat.push_back(std::chrono::duration_cast<std::chrono::nanoseconds>(b - a).count());
    }
    double elapsed = now_s() - t0;
    ::close(fd);

    Percentiles p = percentile_report(std::move(lat));
    std::printf("\n[serial naive] threads=1 records=%llu payload=%uB\n",
                (unsigned long long)records, plen);
    std::printf("    elapsed=%.3fs  throughput=%.0f rec/s  (%.2f us/rec avg)\n",
                elapsed, records / elapsed, elapsed * 1e6 / records);
    print_latency("per-record write+fsync", p);
}

static void run_concurrent(const std::string& dir, uint64_t records, int threads,
                          uint32_t plen, uint32_t linger, bool fsync_on) {
    Config c;
    c.root = dir + "/txn";
    c.coalesce_us = linger;
    c.batch_max_records = 4096;
    c.segment_max_bytes = 256ull * 1024 * 1024;
    c.fsync = fsync_on;

    auto log = TxnLog::open(c);
    uint64_t per = records / static_cast<uint64_t>(threads);
    uint64_t total = per * threads;
    std::vector<std::vector<uint64_t>> lat(threads);
    for (auto& v : lat) v.reserve(static_cast<size_t>(per));
    std::atomic<bool> start{false};
    std::vector<std::thread> ths;

    double t0 = 0;
    for (int t = 0; t < threads; ++t) {
        ths.emplace_back([&, t] {
            std::vector<uint8_t> payload(plen);
            for (uint32_t k = 0; k < plen; ++k)
                payload[k] = static_cast<uint8_t>((t * 31 + k * 7) & 0xFF);
            while (!start.load(std::memory_order_acquire))
                std::this_thread::yield();
            for (uint64_t i = 0; i < per; ++i) {
                payload[plen - 1] = static_cast<uint8_t>(i & 0xFF);
                auto a = Clock::now();
                uint64_t seq = log->append(payload.data(), payload.size());
                auto b = Clock::now();
                if (seq == 0) std::abort();
                lat[t].push_back(
                    std::chrono::duration_cast<std::chrono::nanoseconds>(b - a).count());
            }
        });
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    t0 = now_s();
    start.store(true, std::memory_order_release);
    for (auto& th : ths) th.join();
    double elapsed = now_s() - t0;

    std::vector<uint64_t> all;
    uint64_t totalLat = 0;
    for (auto& v : lat) {
        all.insert(all.end(), v.begin(), v.end());
        for (uint64_t x : v) totalLat += x;
    }
    Percentiles p = percentile_report(std::move(all));
    RuntimeStats rs = log->runtime_stats();

    std::printf("\n[group-commit TxnLog] threads=%d records=%llu payload=%uB "
                "linger=%uus fsync=%s\n",
                threads, (unsigned long long)total, plen, linger,
                fsync_on ? "on" : "off");
    std::printf("    elapsed=%.3fs  throughput=%.0f rec/s  (%.2f us/rec avg latency)\n",
                elapsed, total / elapsed, totalLat / (double)total / 1e3);
    std::printf("    batches=%llu fsyncs=%llu  avg batch=%.1f rec  max queue depth=%llu\n",
                (unsigned long long)rs.durable_batches,
                (unsigned long long)rs.fsync_calls,
                rs.durable_batches ? total / (double)rs.durable_batches : 0.0,
                (unsigned long long)rs.queue_depth_max);
    print_latency("append() latency", p);
    std::printf("    RSS now=%.1f MiB  open fds=%d\n", rss_bytes() / 1048576.0,
                open_fd_count());
    log->close();
}

static void run_pipelined(const std::string& dir, uint64_t records, int threads,
                          uint32_t plen, uint32_t linger, int pipeline) {
    Config c;
    c.root = dir + "/txn-async";
    c.coalesce_us = linger;
    c.batch_max_bytes = 4u * 1024 * 1024;
    c.batch_max_records = 8192;
    c.segment_max_bytes = 512ull * 1024 * 1024;
    auto log = TxnLog::open(c);

    uint64_t per = records / static_cast<uint64_t>(threads);
    uint64_t total = per * threads;
    std::atomic<bool> start{false};
    std::vector<std::thread> ths;
    std::vector<uint64_t> waitLatUs;
    waitLatUs.reserve(static_cast<size_t>(total));
    std::mutex latMtx;

    double t0 = 0;
    for (int t = 0; t < threads; ++t) {
        ths.emplace_back([&, t] {
            std::vector<uint8_t> payload(plen);
            for (uint32_t k = 0; k < plen; ++k)
                payload[k] = static_cast<uint8_t>((t * 31 + k * 7) & 0xFF);
            std::deque<std::pair<uint64_t, Clock::time_point>> inflight;
            while (!start.load(std::memory_order_acquire))
                std::this_thread::yield();
            for (uint64_t i = 0; i < per; ++i) {
                payload[plen - 1] = static_cast<uint8_t>(i & 0xFF);
                uint64_t seq = log->append_async(payload.data(), payload.size());
                inflight.emplace_back(seq, Clock::now());
                if (static_cast<int>(inflight.size()) >= pipeline) {
                    auto [oldSeq, enqAt] = inflight.front();
                    inflight.pop_front();
                    auto a = Clock::now();
                    log->wait_durable(oldSeq);
                    auto b = Clock::now();
                    uint64_t us =
                        std::chrono::duration_cast<std::chrono::nanoseconds>(b - enqAt).count();
                    (void)a;
                    std::lock_guard<std::mutex> lk(latMtx);
                    waitLatUs.push_back(us);
                }
            }
            for (auto& [seq, enqAt] : inflight) {
                log->wait_durable(seq);
                (void)enqAt;
            }
        });
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    t0 = now_s();
    start.store(true, std::memory_order_release);
    for (auto& th : ths) th.join();
    double elapsed = now_s() - t0;

    Percentiles p = percentile_report(std::move(waitLatUs));
    RuntimeStats rs = log->runtime_stats();
    std::printf("\n[PIPELINED group-commit] threads=%d pipeline=%d records=%llu "
                "payload=%uB linger=%uus\n",
                threads, pipeline, (unsigned long long)total, plen, linger);
    std::printf("    elapsed=%.3fs  throughput=%.0f rec/s\n", elapsed, total / elapsed);
    std::printf("    batches=%llu fsyncs=%llu  avg batch=%.1f rec  max queue depth=%llu\n",
                (unsigned long long)rs.durable_batches,
                (unsigned long long)rs.fsync_calls,
                rs.durable_batches ? total / (double)rs.durable_batches : 0.0,
                (unsigned long long)rs.queue_depth_max);
    print_latency("enqueue->durable window", p);
    std::printf("    RSS now=%.1f MiB  open fds=%d\n", rss_bytes() / 1048576.0,
                open_fd_count());
    log->close();
}

static void run_stress(const std::string& dir, int seconds, int threads) {
    Config c;
    c.root = dir + "/stress";
    c.coalesce_us = 32;
    c.segment_max_bytes = 32ull * 1024 * 1024;
    auto log = TxnLog::open(c);
    std::atomic<bool> stop{false};
    std::atomic<uint64_t> committed{0};

    std::thread archiver([&] {
        int round = 0;
        while (!stop.load()) {
            std::this_thread::sleep_for(std::chrono::seconds(2));
            if (stop.load()) break;
            try {
                log->rotate();
                size_t m = log->archive_sealed();
                ++round;
                std::printf("    [archive round %d] moved=%zu total_moves=%llu "
                            "RSS=%.1fMiB fds=%d\n",
                            round, m, (unsigned long long)log->runtime_stats().archive_moves,
                            rss_bytes() / 1048576.0, open_fd_count());
            } catch (const std::exception& e) {
                std::printf("    archive error: %s\n", e.what());
            }
        }
    });

    std::vector<std::thread> ths;
    for (int t = 0; t < threads; ++t) {
        ths.emplace_back([&, t] {
            std::vector<uint8_t> p(128);
            for (int k = 0; k < 128; ++k) p[k] = static_cast<uint8_t>(t + k);
            uint64_t local = 0;
            while (!stop.load()) {
                p[0] = static_cast<uint8_t>(local & 0xFF);
                log->append(p.data(), p.size());
                ++local;
                committed.fetch_add(1, std::memory_order_relaxed);
            }
        });
    }

    for (int s = 0; s < seconds; ++s) {
        std::this_thread::sleep_for(std::chrono::seconds(1));
        std::printf("    t=%2ds committed=%llu (%.0f rec/s) RSS=%.1fMiB fds=%d\n",
                    s + 1, (unsigned long long)committed.load(),
                    committed.load() / (double)(s + 1), rss_bytes() / 1048576.0,
                    open_fd_count());
    }
    stop.store(true);
    for (auto& th : ths) th.join();
    archiver.join();
    RuntimeStats rs = log->runtime_stats();
    std::printf("\n[stress] %ds, %d threads, committed=%llu, batches=%llu, "
                "fsyncs=%llu, archive_moves=%llu\n",
                seconds, threads, (unsigned long long)committed.load(),
                (unsigned long long)rs.durable_batches,
                (unsigned long long)rs.fsync_calls,
                (unsigned long long)rs.archive_moves);
    std::printf("[stress] final RSS=%.1f MiB fds=%d\n", rss_bytes() / 1048576.0,
                open_fd_count());
    log->close();
}

static std::string make_dir(const std::string& requested) {
    if (!requested.empty()) return requested;
    char tmpl[] = "/tmp/txnlog-bench-XXXXXX";
    char* d = ::mkdtemp(tmpl);
    return d ? std::string(d) : std::string("/tmp/txnlog-bench-default");
}

int main(int argc, char** argv) {
    uint64_t records = 40000;
    int threads = 8;
    uint32_t payload = 256;
    uint32_t linger = 64;
    int stressSeconds = 0;
    int pipeline = 0;
    std::string dir;
    bool keep = false;
    bool doSerial = true, doConcurrent = true, fsyncOn = true;

    for (int i = 1; i < argc; ++i) {
        std::string a = argv[i];
        auto next = [&](const char* name) -> std::string {
            if (i + 1 >= argc) { std::fprintf(stderr, "missing value for %s\n", name); std::exit(1); }
            return argv[++i];
        };
        if (a == "--records") records = std::strtoull(next("--records").c_str(), nullptr, 10);
        else if (a == "--threads") threads = std::atoi(next("--threads").c_str());
        else if (a == "--payload") payload = static_cast<uint32_t>(std::atoi(next("--payload").c_str()));
        else if (a == "--linger") linger = static_cast<uint32_t>(std::atoi(next("--linger").c_str()));
        else if (a == "--dir") dir = next("--dir");
        else if (a == "--stress") stressSeconds = std::atoi(next("--stress").c_str());
        else if (a == "--pipeline") pipeline = std::atoi(next("--pipeline").c_str());
        else if (a == "--keep") keep = true;
        else if (a == "--no-serial") doSerial = false;
        else if (a == "--no-concurrent") doConcurrent = false;
        else if (a == "--no-fsync") fsyncOn = false;
        else if (a == "--help" || a == "-h") {
            std::printf("usage: %s [--records N] [--threads T] [--payload B] "
                        "[--linger US] [--pipeline P] [--dir D] [--stress SEC] "
                        "[--keep] [--no-serial] [--no-concurrent] [--no-fsync]\n",
                        argv[0]);
            return 0;
        } else {
            std::fprintf(stderr, "unknown arg: %s\n", a.c_str());
            return 1;
        }
    }

    dir = make_dir(dir);
    {
        std::string cmd = "/bin/mkdir -p -- '" + dir + "'";
        (void)std::system(cmd.c_str());
    }
    std::printf("TxnLog benchmark  dir=%s  (machine cpus=%d)\n", dir.c_str(),
                (int)std::thread::hardware_concurrency());

    if (stressSeconds > 0) {
        run_stress(dir, stressSeconds, threads);
    } else if (pipeline > 0) {
        if (doSerial) run_serial(dir, records, payload);
        run_pipelined(dir, records, threads, payload, linger, pipeline);
    } else {
        if (doSerial) run_serial(dir, records, payload);
        if (doConcurrent) run_concurrent(dir, records, threads, payload, linger, fsyncOn);
    }

    if (!keep) {
        std::string cmd = "/bin/rm -rf -- '" + dir + "'";
        (void)std::system(cmd.c_str());
    }
    return 0;
}
