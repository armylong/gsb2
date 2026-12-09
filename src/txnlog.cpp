// TxnLog core: group-commit writer, scan-based recovery, atomic archival.
#include "txnlog/txnlog.h"
#include "fs_util.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <deque>
#include <exception>
#include <iomanip>
#include <mutex>
#include <shared_mutex>
#include <sstream>
#include <thread>
#include <utility>

namespace txnlog {

using namespace std::chrono;
using namespace fsutil;

namespace {

std::string to_hex(uint32_t v) {
    std::ostringstream os;
    os << std::hex << std::setw(8) << std::setfill('0') << v;
    return os.str();
}

bool starts_with(const std::string& s, const std::string& p) {
    return s.size() >= p.size() && s.compare(0, p.size(), p) == 0;
}
bool ends_with(const std::string& s, const std::string& p) {
    return s.size() >= p.size() && s.compare(s.size() - p.size(), p.size(), p) == 0;
}

} // namespace

struct TxnLog::Impl {
    struct Node {
        enum Kind { Commit, Boundary, Rotate } kind = Commit;
        uint64_t seq = 0;
        std::vector<uint8_t> payload;
        std::function<void()> task;
        SegmentRef sealed;

        std::mutex done_m;
        std::condition_variable done_cv;
        bool done = false;
        bool ok = true;
        std::string error;
    };

    explicit Impl(Config cfg, CommitListener first) : cfg_(std::move(cfg)) {
        if (first) listeners_.push_back(std::move(first));
    }

    ~Impl() {
        if (writer_.joinable()) writer_.join();
        if (activeFd_ >= 0) ::close(activeFd_);
        if (lockFd_ >= 0) {
            ::flock(lockFd_, LOCK_UN);
            ::close(lockFd_);
        }
    }

    Config cfg_;

    std::string root_, segDir_, arcDir_, snapDir_, quarDir_, manifestPath_, lockPath_;
    int lockFd_ = -1;

    mutable std::mutex qMtx_;
    std::condition_variable qCv_;
    std::deque<std::shared_ptr<Node>> queue_;
    bool stopping_ = false;
    uint64_t nextSeq_ = 1;
    std::size_t queueDepthMax_ = 0;

    std::mutex listMtx_;
    std::vector<CommitListener> listeners_;

    std::mutex durableMtx_;
    std::condition_variable durableCv_;
    std::atomic<bool> fatal_{false};

    mutable std::shared_mutex archiveRw_;
    mutable std::mutex pathMtx_;
    std::string activePath_;

    std::thread writer_;
    std::atomic<bool> closed_{false};
    std::atomic<uint64_t> durableSeq_{0};

    // Writer-thread-only file state.
    int activeFd_ = -1;
    uint64_t activeBase_ = 0;
    uint64_t activeLast_ = 0;
    uint64_t activeBytes_ = 0;

    RecoveryStats rec_;
    std::atomic<uint64_t> stAppended_{0}, stBatches_{0}, stFsync_{0};
    std::atomic<uint64_t> stBytes_{0}, stMoves_{0}, stRotations_{0}, stPruned_{0};

    // ------------------------------------------------------------------ setup
    void start() {
        root_ = cfg_.root;
        if (!mkdir_p(root_)) throw TxnLogError("cannot create root: " + root_);
        segDir_ = root_ + "/segments";
        arcDir_ = root_ + "/archive";
        snapDir_ = root_ + "/snapshots";
        quarDir_ = root_ + "/quarantine";
        manifestPath_ = root_ + "/manifest.bin";
        lockPath_ = root_ + "/txnlog.lock";
        for (const auto& d : {segDir_, arcDir_, snapDir_, quarDir_})
            if (!mkdir_p(d)) throw TxnLogError("cannot create directory: " + d);

        if (cfg_.use_lock) {
            lockFd_ = ::open(lockPath_.c_str(), O_RDWR | O_CREAT | O_CLOEXEC, 0644);
            if (lockFd_ < 0) throw TxnLogError("open lock failed: " + errno_str());
            if (::flock(lockFd_, LOCK_EX | LOCK_NB) != 0)
                throw TxnLogError("another TxnLog process holds lock: " + root_ +
                                  " (" + errno_str() + ")");
        }

        recover();

        writer_ = std::thread([this] { writerLoop(); });
    }

    // ------------------------------------------------------------- recovery
    void quarantine(const std::string& path) {
        std::string base = path.substr(path.find_last_of('/') + 1);
        std::string dest = quarDir_ + "/" + base;
        int n = 1;
        while (exists(dest)) dest = quarDir_ + "/" + base + ".q" + std::to_string(n++);
        if (::rename(path.c_str(), dest.c_str()) == 0) {
            fsync_dir(path.substr(0, path.find_last_of('/')));
            fsync_dir(quarDir_);
            ++rec_.quarantined_files;
        }
    }

    std::vector<FileScan> candidate_scans() {
        std::vector<FileScan> out;
        auto collect = [&](const std::string& dir, const std::string& prefix) {
            for (const auto& name : list_names(dir)) {
                if (!starts_with(name, prefix) || !ends_with(name, ".log")) continue;
                out.push_back(scan_file(dir + "/" + name));
            }
        };
        collect(segDir_, "seg-");
        collect(arcDir_, "arc-");
        return out;
    }

    void write_manifest_locked(uint64_t nextSeq, uint64_t snapSeq,
                               const std::vector<FileScan>& scans) {
        std::string body = "TXNLOG-MANIFEST-V1\n";
        body += "next_seq " + std::to_string(nextSeq) + "\n";
        body += "snapshot_seq " + std::to_string(snapSeq) + "\n";
        for (const auto& s : scans) {
            bool inArchive = s.path.find("/archive/") != std::string::npos;
            body += std::string("entry ") + (inArchive ? "archive " : "segment ") +
                    std::to_string(s.first_seq) + " " + std::to_string(s.last_seq) +
                    " " + s.path + "\n";
        }
        uint32_t c = frame::crc32(reinterpret_cast<const uint8_t*>(body.data()),
                                  body.size());
        body += "crc32 " + to_hex(c) + "\n";
        std::vector<uint8_t> blob(body.begin(), body.end());
        atomic_write_file(manifestPath_, blob);
    }

    void recover() {
        // 1) Remove stale atomic-write temp files from a crashed handoff.
        for (const auto& d : {root_, segDir_, arcDir_, snapDir_}) {
            for (const auto& name : list_names(d)) {
                if (ends_with(name, ".tmp")) {
                    std::string p = d + "/" + name;
                    if (::unlink(p.c_str()) == 0) ++rec_.temp_files_removed;
                }
            }
        }

        // 2) Latest durable snapshot anchor (filename carries its sequence).
        uint64_t anchor = 0;
        for (const auto& name : list_names(snapDir_)) {
            if (starts_with(name, "snap-") && ends_with(name, ".snap")) {
                uint64_t b = 0, l = 0;
                if (parse_seq_name(name, b, l)) anchor = std::max(anchor, b);
            }
        }
        rec_.snapshot_anchor_seq = anchor;

        // 3) Scan + repair every candidate segment/archive file.
        std::vector<FileScan> good;
        uint64_t totalFrames = 0;
        for (FileScan s : candidate_scans()) {
            ++rec_.files_scanned;
            if (s.file_size == 0) {
                ::unlink(s.path.c_str()); // empty segment is useless
                continue;
            }
            if (!s.clean) {
                ++rec_.bad_frames;
                if (s.valid_frames == 0) {
                    quarantine(s.path);
                    continue;
                }
                if (!repair_tail(s)) {
                    quarantine(s.path);
                    continue;
                }
                ++rec_.truncated_files;
                s.clean = true;
                s.file_size = s.valid_end;
            }
            rec_.records_valid += s.valid_frames;
            totalFrames += s.valid_frames;
            good.push_back(std::move(s));
        }

        // 4) Duplicate coverage accounting (same seq present in two files,
        //    e.g. source + renamed archive from an interrupted handoff).
        std::vector<std::pair<uint64_t, uint64_t>> ranges;
        for (const auto& s : good) ranges.emplace_back(s.first_seq, s.last_seq);
        std::sort(ranges.begin(), ranges.end());
        uint64_t unionCards = 0;
        for (size_t i = 0; i < ranges.size();) {
            uint64_t lo = ranges[i].first, hi = ranges[i].second;
            size_t j = i + 1;
            while (j < ranges.size() && ranges[j].first <= hi + 1) {
                hi = std::max(hi, ranges[j].second);
                ++j;
            }
            unionCards += hi - lo + 1;
            i = j;
        }
        rec_.duplicate_records = totalFrames > unionCards ? totalFrames - unionCards : 0;

        // 5) Find the longest contiguous prefix starting after the snapshot.
        std::sort(good.begin(), good.end(), [](const FileScan& a, const FileScan& b) {
            if (a.first_seq != b.first_seq) return a.first_seq < b.first_seq;
            return a.path < b.path;
        });
        uint64_t need = anchor + 1;
        uint64_t consistentEnd = anchor;
        size_t cutIdx = good.size();
        for (size_t i = 0; i < good.size(); ++i) {
            const FileScan& s = good[i];
            if (s.last_seq < need) continue;        // fully covered by snapshot
            if (s.first_seq <= need) {
                consistentEnd = s.last_seq;
                need = s.last_seq + 1;
            } else {
                cutIdx = i;                          // first hole
                break;
            }
        }

        // 6) Everything beyond the first hole is unreachable in order: keep it
        //    for forensics in quarantine/ but exclude it from the live log.
        for (size_t i = cutIdx; i < good.size(); ++i) quarantine(good[i].path);
        if (cutIdx < good.size()) good.erase(good.begin() + cutIdx, good.end());

        rec_.consistent_last_seq = consistentEnd;
        nextSeq_ = consistentEnd + 1;
        durableSeq_.store(consistentEnd, std::memory_order_release);

        // 7) Choose / open the active writable segment.
        int activeIdx = -1;
        uint64_t bestLast = 0;
        for (size_t i = 0; i < good.size(); ++i) {
            if (good[i].path.find("/segments/") == std::string::npos) continue;
            if (good[i].last_seq > bestLast) {
                bestLast = good[i].last_seq;
                activeIdx = static_cast<int>(i);
            }
        }
        {
            std::lock_guard<std::mutex> plk(pathMtx_);
            if (activeIdx >= 0 && good[activeIdx].last_seq == consistentEnd) {
                const FileScan& s = good[activeIdx];
                activePath_ = s.path;
                activeBase_ = s.first_seq;
                activeLast_ = s.last_seq;
                activeBytes_ = s.file_size;
                activeFd_ = ::open(s.path.c_str(), O_RDWR | O_CLOEXEC | O_APPEND);
                if (activeFd_ < 0) throw TxnLogError("reopen active failed: " + errno_str());
            } else {
                activeBase_ = nextSeq_;
                activeLast_ = consistentEnd;
                activeBytes_ = 0;
                activePath_ = segDir_ + "/seg-" + frame::seq_name(nextSeq_) + ".log";
                activeFd_ = ::open(activePath_.c_str(),
                                   O_RDWR | O_CREAT | O_CLOEXEC | O_APPEND, 0644);
                if (activeFd_ < 0) throw TxnLogError("create active failed: " + errno_str());
                fsync_dir(segDir_);
            }
        }

        write_manifest_locked(nextSeq_, anchor, good);
    }

    // ------------------------------------------------------------- writer
    void complete_node(const std::shared_ptr<Node>& n, bool ok, std::string err = "") {
        {
            std::lock_guard<std::mutex> lk(n->done_m);
            n->ok = ok;
            n->error = std::move(err);
            n->done = true;
        }
        n->done_cv.notify_all();
    }

    void invoke_listeners(uint64_t seq, const std::vector<uint8_t>& payload) {
        std::vector<CommitListener> ls;
        {
            std::lock_guard<std::mutex> lk(listMtx_);
            ls = listeners_;
        }
        for (auto& l : ls) l(seq, payload.data(), payload.size());
    }

    void flush_commits(std::vector<std::shared_ptr<Node>>& commits, std::string& buf) {
        if (commits.empty()) return;
        bool ioOk = write_all_fd(activeFd_, buf.data(), buf.size());
        std::string ioErr;
        if (ioOk) {
            if (cfg_.fsync) {
                int rc = 0;
#ifdef __APPLE__
                rc = cfg_.full_fsync ? ::fcntl(activeFd_, F_FULLFSYNC) : ::fsync(activeFd_);
#else
                rc = ::fsync(activeFd_);
#endif
                if (rc != 0) { ioOk = false; ioErr = "fsync: " + errno_str(); }
                else stFsync_.fetch_add(1, std::memory_order_relaxed);
            }
        } else {
            ioErr = "write: " + errno_str();
        }

        uint64_t bytes = buf.size();
        buf.clear();

        if (!ioOk) {
            for (auto& n : commits) complete_node(n, false, ioErr);
            commits.clear();
            fatal_.store(true, std::memory_order_release);
            {
                std::lock_guard<std::mutex> dl(durableMtx_);
            }
            durableCv_.notify_all();
            {
                std::lock_guard<std::mutex> lk(qMtx_);
                stopping_ = true;
                qCv_.notify_all();
            }
            return;
        }

        stBatches_.fetch_add(1, std::memory_order_relaxed);
        stBytes_.fetch_add(bytes, std::memory_order_relaxed);

        for (size_t ci = 0; ci < commits.size(); ++ci) {
            auto& n = commits[ci];
            activeLast_ = n->seq;
            try {
                invoke_listeners(n->seq, n->payload);
            } catch (const std::exception& e) {
                // A listener failure means state may be diverged. Fail this
                // and every not-yet-completed node, then stop the writer.
                for (size_t k = ci; k < commits.size(); ++k)
                    complete_node(commits[k], false,
                                  std::string("listener threw: ") + e.what());
                commits.clear();
                fatal_.store(true, std::memory_order_release);
                durableCv_.notify_all();
                std::lock_guard<std::mutex> lk(qMtx_);
                stopping_ = true;
                qCv_.notify_all();
                return;
            }
            durableSeq_.store(n->seq, std::memory_order_release);
            stAppended_.fetch_add(1, std::memory_order_relaxed);
            complete_node(n, true);
        }
        commits.clear();
        {
            std::lock_guard<std::mutex> dl(durableMtx_);
        }
        durableCv_.notify_all();
    }

    SegmentRef do_rotate() {
        SegmentRef ref;
        {
            std::lock_guard<std::mutex> plk(pathMtx_);
            ref.path = activePath_;
            ref.base_seq = activeBase_;
            ref.last_seq = activeLast_;
        }
        if (activeFd_ >= 0) {
            ::close(activeFd_);
            activeFd_ = -1;
        }
        uint64_t newBase = activeLast_ + 1;
        activeBase_ = newBase;
        // activeLast_ stays at the last sequence written to the old file; the
        // first frame in the new file receives newBase == activeLast_ + 1.
        activeBytes_ = 0;
        std::string path = segDir_ + "/seg-" + frame::seq_name(newBase) + ".log";
        int fd = ::open(path.c_str(), O_RDWR | O_CREAT | O_CLOEXEC | O_APPEND, 0644);
        if (fd < 0) throw TxnLogError("rotate create failed: " + errno_str());
        activeFd_ = fd;
        {
            std::lock_guard<std::mutex> plk(pathMtx_);
            activePath_ = path;
        }
        fsync_dir(segDir_);
        stRotations_.fetch_add(1, std::memory_order_relaxed);
        return ref;
    }

    void writerLoop() {
        std::deque<std::shared_ptr<Node>> local;
        std::vector<std::shared_ptr<Node>> commits;
        std::string buf;
        buf.reserve(1 << 20);

        for (;;) {
            {
                std::unique_lock<std::mutex> lk(qMtx_);
                qCv_.wait(lk, [&] { return stopping_ || !queue_.empty(); });
                if (stopping_ && queue_.empty()) break;
                local.clear();
                for (auto& n : queue_) local.push_back(n);
                queue_.clear();
            }

            // Coalesce a burst of concurrent submitters into one batch.
            bool hasCommit = false;
            for (auto& n : local) if (n->kind == Node::Commit) { hasCommit = true; break; }
            if (hasCommit && cfg_.coalesce_us > 0) {
                auto deadline = steady_clock::now() + microseconds(cfg_.coalesce_us);
                for (;;) {
                    size_t cb = 0, cc = 0;
                    for (auto& n : local) {
                        if (n->kind == Node::Commit) {
                            cb += frame::kHeaderSize + n->payload.size() + frame::kCrcSize;
                            ++cc;
                        }
                    }
                    if (cb >= cfg_.batch_max_bytes || cc >= cfg_.batch_max_records) break;
                    auto rem = deadline - steady_clock::now();
                    if (rem <= milliseconds(0)) break;
                    std::unique_lock<std::mutex> lk(qMtx_);
                    qCv_.wait_for(lk, rem, [&] { return stopping_ || !queue_.empty(); });
                    while (!queue_.empty()) {
                        local.push_back(queue_.front());
                        queue_.pop_front();
                    }
                }
            }

            for (auto& n : local) {
                if (n->kind == Node::Commit) {
                    frame::encode(buf, n->seq, n->payload.data(),
                                  static_cast<uint32_t>(n->payload.size()));
                    commits.push_back(n);
                    activeBytes_ += frame::kHeaderSize + n->payload.size() + frame::kCrcSize;
                    if (buf.size() >= cfg_.batch_max_bytes ||
                        commits.size() >= cfg_.batch_max_records) {
                        flush_commits(commits, buf);
                    }
                    if (activeFd_ >= 0 && activeBytes_ >= cfg_.segment_max_bytes) {
                        flush_commits(commits, buf);
                        try {
                            do_rotate();
                        } catch (const std::exception& e) {
                            // The just-flushed commit is already completed
                            // successfully; mark the writer stopping so every
                            // subsequent node fails fast instead of hanging.
                            (void)e;
                            std::lock_guard<std::mutex> lk(qMtx_);
                            stopping_ = true;
                            qCv_.notify_all();
                        }
                    }
                } else {
                    flush_commits(commits, buf); // ordering barrier
                    if (n->kind == Node::Boundary) {
                        try {
                            if (n->task) n->task();
                            complete_node(n, true);
                        } catch (const std::exception& e) {
                            complete_node(n, false, e.what());
                        }
                    } else { // Rotate
                        try {
                            n->sealed = do_rotate();
                            complete_node(n, true);
                        } catch (const std::exception& e) {
                            complete_node(n, false, e.what());
                        }
                    }
                }
            }
            flush_commits(commits, buf);
            local.clear();

            if (stopping_) {
                // Drain any nodes that arrived with the stop flag, then exit.
                std::lock_guard<std::mutex> lk(qMtx_);
                if (queue_.empty()) break;
            }
        }
    }

    // ------------------------------------------------------------- public ops
    std::shared_ptr<Node> enqueue_commit(const void* data, size_t len) {
        if (len > frame::kMaxPayload) throw TxnLogError("payload too large");
        auto n = std::make_shared<Node>();
        n->kind = Node::Commit;
        n->payload.assign(static_cast<const uint8_t*>(data),
                          static_cast<const uint8_t*>(data) + len);
        {
            std::lock_guard<std::mutex> lk(qMtx_);
            if (stopping_) throw TxnLogError("TxnLog is closed");
            n->seq = nextSeq_++;
            queue_.push_back(n);
            if (queue_.size() > queueDepthMax_) queueDepthMax_ = queue_.size();
        }
        qCv_.notify_one();
        return n;
    }

    uint64_t append(const void* data, size_t len) {
        auto n = enqueue_commit(data, len);
        std::unique_lock<std::mutex> lk(n->done_m);
        n->done_cv.wait(lk, [&] { return n->done; });
        if (!n->ok) throw TxnLogError(n->error.empty() ? "commit failed" : n->error);
        return n->seq;
    }

    uint64_t append_async(const void* data, size_t len) {
        return enqueue_commit(data, len)->seq;
    }

    void wait_durable(uint64_t seq) {
        std::unique_lock<std::mutex> lk(durableMtx_);
        durableCv_.wait(lk, [&] {
            return fatal_.load(std::memory_order_acquire) ||
                   durableSeq_.load(std::memory_order_acquire) >= seq;
        });
        if (fatal_.load(std::memory_order_acquire))
            throw TxnLogError("TxnLog entered a fatal I/O state");
    }

    void boundary(std::function<void()> fn) {
        auto n = std::make_shared<Node>();
        n->kind = Node::Boundary;
        n->task = std::move(fn);
        {
            std::lock_guard<std::mutex> lk(qMtx_);
            if (stopping_) throw TxnLogError("TxnLog is closed");
            queue_.push_back(n);
        }
        qCv_.notify_one();
        std::unique_lock<std::mutex> lk(n->done_m);
        n->done_cv.wait(lk, [&] { return n->done; });
        if (!n->ok) throw TxnLogError(n->error);
    }

    SegmentRef rotate() {
        auto n = std::make_shared<Node>();
        n->kind = Node::Rotate;
        {
            std::lock_guard<std::mutex> lk(qMtx_);
            if (stopping_) throw TxnLogError("TxnLog is closed");
            queue_.push_back(n);
        }
        qCv_.notify_one();
        std::unique_lock<std::mutex> lk(n->done_m);
        n->done_cv.wait(lk, [&] { return n->done; });
        if (!n->ok) throw TxnLogError(n->error);
        return n->sealed;
    }

    size_t archive_sealed() {
        std::unique_lock<std::shared_mutex> lk(archiveRw_);
        std::string active = active_segment_path();
        size_t moved = 0;
        for (const auto& name : list_names(segDir_)) {
            if (!starts_with(name, "seg-") || !ends_with(name, ".log")) continue;
            std::string path = segDir_ + "/" + name;
            if (path == active) continue;
            FileScan s = scan_file(path);
            if (s.file_size == 0) {
                ::unlink(path.c_str());
                fsync_dir(segDir_);
                continue;
            }
            if (!s.clean) {
                if (s.valid_frames == 0 || !repair_tail(s)) {
                    quarantine(path);
                    continue;
                }
            }
            std::string dest = arcDir_ + "/arc-" + frame::seq_name(s.first_seq) + "-" +
                               frame::seq_name(s.last_seq) + ".log";
            if (exists(dest)) {
                if (files_equal(path, dest)) {
                    ::unlink(path.c_str()); // identical copy already archived
                    fsync_dir(segDir_);
                    ++stMoves_; // count as reconciled
                    continue;
                }
                dest = arcDir_ + "/arc-" + frame::seq_name(s.first_seq) + "-" +
                       frame::seq_name(s.last_seq) + "-dup" +
                       std::to_string(moved + 1) + ".log";
            }
            if (::rename(path.c_str(), dest.c_str()) != 0)
                throw TxnLogError("archive rename failed: " + path + " -> " + dest +
                                  ": " + errno_str());
            fsync_dir(segDir_);
            fsync_dir(arcDir_);
            ++moved;
            stMoves_.fetch_add(1, std::memory_order_relaxed);
        }
        rebuild_manifest_locked();
        return moved;
    }

    void rebuild_manifest_locked() {
        std::vector<FileScan> scans = candidate_scans();
        uint64_t anchor = 0;
        for (const auto& name : list_names(snapDir_)) {
            if (starts_with(name, "snap-") && ends_with(name, ".snap")) {
                uint64_t b = 0, l = 0;
                if (parse_seq_name(name, b, l)) anchor = std::max(anchor, b);
            }
        }
        write_manifest_locked(nextSeq_, anchor, scans);
    }

    size_t prune_archive_before(uint64_t seq) {
        std::unique_lock<std::shared_mutex> lk(archiveRw_);
        size_t removed = 0;
        for (const auto& name : list_names(arcDir_)) {
            if (!starts_with(name, "arc-") || !ends_with(name, ".log")) continue;
            uint64_t b = 0, last = 0;
            if (!parse_seq_name(name, b, last)) continue;
            if (last <= seq) {
                std::string p = arcDir_ + "/" + name;
                if (::unlink(p.c_str()) == 0) {
                    ++removed;
                    stPruned_.fetch_add(1, std::memory_order_relaxed);
                }
            }
        }
        if (removed) {
            fsync_dir(arcDir_);
            rebuild_manifest_locked();
        }
        return removed;
    }

    void write_snapshot(uint64_t seq, const std::vector<uint8_t>& blob) {
        std::string path = snapDir_ + "/snap-" + frame::seq_name(seq) + ".snap";
        if (!atomic_write_file(path, blob))
            throw TxnLogError("write snapshot failed: " + path);
    }

    std::optional<SnapshotInfo> latest_snapshot() const {
        std::optional<SnapshotInfo> best;
        for (const auto& name : list_names(snapDir_)) {
            if (!starts_with(name, "snap-") || !ends_with(name, ".snap")) continue;
            uint64_t b = 0, l = 0;
            if (!parse_seq_name(name, b, l)) continue;
            if (!best || b > best->seq) best = SnapshotInfo{b, snapDir_ + "/" + name};
        }
        return best;
    }

    uint64_t replay(uint64_t fromSeq, const ReplayFn& fn) const {
        std::shared_lock<std::shared_mutex> lk(archiveRw_);
        std::vector<FileScan> scans;
        for (const auto& d : {segDir_, arcDir_}) {
            for (const auto& name : list_names(d)) {
                bool okName = (starts_with(name, "seg-") || starts_with(name, "arc-")) &&
                              ends_with(name, ".log");
                if (!okName) continue;
                FileScan s = scan_file(d + "/" + name);
                if (s.valid_frames > 0) scans.push_back(std::move(s));
            }
        }
        std::sort(scans.begin(), scans.end(), [](const FileScan& a, const FileScan& b) {
            if (a.first_seq != b.first_seq) return a.first_seq < b.first_seq;
            return a.path < b.path;
        });

        uint64_t last = fromSeq ? fromSeq - 1 : 0;
        uint64_t delivered = 0;
        for (const auto& s : scans) {
            int fd = ::open(s.path.c_str(), O_RDONLY | O_CLOEXEC);
            if (fd < 0) continue;
            struct stat st;
            if (::fstat(fd, &st) != 0) { ::close(fd); continue; }
            size_t sz = static_cast<size_t>(st.st_size);
            if (sz == 0) { ::close(fd); continue; }
            void* map = ::mmap(nullptr, sz, PROT_READ, MAP_PRIVATE, fd, 0);
            if (map == MAP_FAILED) { ::close(fd); continue; }
            const uint8_t* buf = static_cast<const uint8_t*>(map);
            size_t pos = 0;
            bool stop = false;
            while (pos < sz) {
                frame::FrameCheck fc = frame::check_at(buf, sz, pos);
                if (!fc.ok) break;
                if (fc.seq >= fromSeq && fc.seq > last) {
                    const uint8_t* payload = buf + pos + frame::kHeaderSize;
                    if (!fn(fc.seq, payload, fc.payload_len)) { stop = true; break; }
                    last = fc.seq;
                    ++delivered;
                }
                pos += fc.frame_len;
            }
            ::munmap(map, sz);
            ::close(fd);
            if (stop) break;
        }
        return delivered;
    }

    std::string active_segment_path() const {
        std::lock_guard<std::mutex> lk(pathMtx_);
        return activePath_;
    }

    RuntimeStats runtime_stats() const {
        RuntimeStats rs;
        rs.appended = stAppended_.load(std::memory_order_relaxed);
        rs.durable_batches = stBatches_.load(std::memory_order_relaxed);
        rs.fsync_calls = stFsync_.load(std::memory_order_relaxed);
        rs.bytes_written = stBytes_.load(std::memory_order_relaxed);
        rs.archive_moves = stMoves_.load(std::memory_order_relaxed);
        rs.rotations = stRotations_.load(std::memory_order_relaxed);
        rs.pruned_files = stPruned_.load(std::memory_order_relaxed);
        {
            std::lock_guard<std::mutex> lk(qMtx_);
            rs.queue_depth_max = queueDepthMax_;
        }
        return rs;
    }

    void close() {
        if (closed_.exchange(true)) return;
        {
            std::lock_guard<std::mutex> lk(qMtx_);
            stopping_ = true;
        }
        qCv_.notify_all();
        if (writer_.joinable()) writer_.join();
        if (activeFd_ >= 0) {
            ::close(activeFd_);
            activeFd_ = -1;
        }
        if (lockFd_ >= 0) {
            ::flock(lockFd_, LOCK_UN);
            ::close(lockFd_);
            lockFd_ = -1;
        }
    }
};

// ----------------------------------------------------------------- facade
TxnLog::TxnLog(std::unique_ptr<Impl> impl) : impl_(std::move(impl)) {}

TxnLog::~TxnLog() { close(); }

std::unique_ptr<TxnLog> TxnLog::open(const Config& cfg, CommitListener listener) {
    auto impl = std::make_unique<Impl>(cfg, std::move(listener));
    impl->start();
    return std::unique_ptr<TxnLog>(new TxnLog(std::move(impl)));
}

void TxnLog::add_commit_listener(CommitListener listener) {
    std::lock_guard<std::mutex> lk(impl_->listMtx_);
    impl_->listeners_.push_back(std::move(listener));
}

uint64_t TxnLog::append(const void* data, size_t len) { return impl_->append(data, len); }
uint64_t TxnLog::append_async(const void* data, size_t len) {
    return impl_->append_async(data, len);
}
void TxnLog::wait_durable(uint64_t seq) { impl_->wait_durable(seq); }
void TxnLog::boundary(std::function<void()> fn) { impl_->boundary(std::move(fn)); }
SegmentRef TxnLog::rotate() { return impl_->rotate(); }
size_t TxnLog::archive_sealed() { return impl_->archive_sealed(); }
size_t TxnLog::prune_archive_before(uint64_t seq) { return impl_->prune_archive_before(seq); }
void TxnLog::write_snapshot(uint64_t seq, const std::vector<uint8_t>& blob) {
    impl_->write_snapshot(seq, blob);
}
std::optional<SnapshotInfo> TxnLog::latest_snapshot() const {
    return impl_->latest_snapshot();
}
uint64_t TxnLog::replay(uint64_t from_seq, const ReplayFn& fn) const {
    return impl_->replay(from_seq, fn);
}
uint64_t TxnLog::durable_seq() const { return impl_->durableSeq_.load(); }
uint64_t TxnLog::next_seq() const {
    std::lock_guard<std::mutex> lk(impl_->qMtx_);
    return impl_->nextSeq_;
}
std::string TxnLog::root() const { return impl_->root_; }
std::string TxnLog::segments_dir() const { return impl_->segDir_; }
std::string TxnLog::archive_dir() const { return impl_->arcDir_; }
std::string TxnLog::snapshot_dir() const { return impl_->snapDir_; }
std::string TxnLog::active_segment_path() const { return impl_->active_segment_path(); }
const RecoveryStats& TxnLog::recovery_stats() const { return impl_->rec_; }
RuntimeStats TxnLog::runtime_stats() const { return impl_->runtime_stats(); }
void TxnLog::rebuild_manifest() { impl_->rebuild_manifest_locked(); }
void TxnLog::close() { impl_->close(); }

} // namespace txnlog
