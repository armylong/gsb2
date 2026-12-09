#pragma once
// Event-sourced key/value state store built on top of TxnLog.
//
// Business events are arbitrary variable-length bytes; this header defines a
// tiny, deterministic TLV event codec used by the bundled tests/benchmarks and
// a thread-safe in-memory map that is reconstructed by replaying the log
// (snapshot + tail) after restart. Applications can implement their own
// CommitListener / snapshot format the same way.

#include "txnlog/txnlog.h"

#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace txnlog {

// Minimal variable-length business event codec.
//   SET  (1): op u8 | keylen u32LE | key bytes | vallen u32LE | value bytes
//   DEL  (2): op u8 | keylen u32LE | key bytes
//   ADD  (3): op u8 | keylen u32LE | key bytes | delta i64LE
// ADD keeps the numeric value as a decimal string in the map.
namespace kvcodec {

constexpr uint8_t kOpSet = 1;
constexpr uint8_t kOpDel = 2;
constexpr uint8_t kOpAdd = 3;

std::vector<uint8_t> encode_set(const std::string& key, const std::string& value);
std::vector<uint8_t> encode_del(const std::string& key);
std::vector<uint8_t> encode_add(const std::string& key, int64_t delta);

// Decode + apply one event to `map`. Throws std::runtime_error on malformed
// bytes. `seq` is the log sequence (used only for bookkeeping).
void apply_event(uint64_t seq, const uint8_t* data, size_t len,
                 std::unordered_map<std::string, std::string>& map,
                 uint64_t& applied_seq);

} // namespace kvcodec

class KVState {
public:
    KVState() = default;

    // TxnLog commit listener (writer thread).
    void on_committed(uint64_t seq, const uint8_t* data, size_t len);

    // Startup replay entry point (same codec, ordered).
    void apply_replayed(uint64_t seq, const uint8_t* data, size_t len);

    std::string get(const std::string& key) const;
    bool contains(const std::string& key) const;
    size_t size() const;
    uint64_t applied_seq() const;
    std::vector<std::pair<std::string, std::string>> dump() const;

    struct Snapshot {
        uint64_t seq = 0;
        std::vector<uint8_t> blob;
    };
    Snapshot snapshot() const;
    // Validate and load a snapshot blob, replacing the map.
    uint64_t load_snapshot(const std::vector<uint8_t>& blob);

private:
    mutable std::mutex mu_;
    std::unordered_map<std::string, std::string> map_;
    uint64_t applied_seq_ = 0;
};

// Facade composing TxnLog + KVState with automatic snapshot recovery.
class Engine {
public:
    explicit Engine(const Config& cfg);
    ~Engine();

    Engine(const Engine&) = delete;
    Engine& operator=(const Engine&) = delete;

    // Append a raw encoded business event; returns its global sequence.
    uint64_t append_event(const uint8_t* data, size_t len);
    uint64_t append_event(const std::vector<uint8_t>& event) {
        return append_event(event.data(), event.size());
    }

    uint64_t put(const std::string& key, const std::string& value) {
        return append_event(kvcodec::encode_set(key, value));
    }
    uint64_t erase(const std::string& key) {
        return append_event(kvcodec::encode_del(key));
    }
    uint64_t add(const std::string& key, int64_t delta) {
        return append_event(kvcodec::encode_add(key, delta));
    }

    std::string get(const std::string& key) const { return kv_->get(key); }
    bool contains(const std::string& key) const { return kv_->contains(key); }
    size_t state_size() const { return kv_->size(); }
    uint64_t applied_seq() const { return kv_->applied_seq(); }
    std::vector<std::pair<std::string, std::string>> dump() const {
        return kv_->dump();
    }

    TxnLog& log() { return *log_; }
    KVState& state() { return *kv_; }

    struct ArchiveResult {
        uint64_t snapshot_seq = 0;
        size_t moved_files = 0;
        size_t pruned_files = 0;
    };

    // Take a sequence-exact state snapshot at a writer boundary, persist it
    // atomically, then move sealed segments into archive/. When `prune` is
    // true, archive files fully covered by the snapshot are deleted to free
    // hot storage. Foreground appends keep running throughout.
    ArchiveResult checkpoint_and_archive(bool prune);

    void close();

private:
    Config cfg_;
    std::shared_ptr<KVState> kv_;
    std::unique_ptr<TxnLog> log_;
};

} // namespace txnlog
