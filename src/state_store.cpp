// KV event codec, snapshot serialization and the Engine facade.
#include "txnlog/state_store.h"
#include "frame_codec.h"

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <stdexcept>
#include <sstream>

namespace txnlog {

namespace kvcodec {

namespace {
void put32(std::vector<uint8_t>& out, uint32_t v) {
    uint8_t b[4];
    frame::put_le32(b, v);
    out.insert(out.end(), b, b + 4);
}
void put64(std::vector<uint8_t>& out, uint64_t v) {
    uint8_t b[8];
    frame::put_le64(b, v);
    out.insert(out.end(), b, b + 8);
}
uint32_t rd32(const uint8_t*& p, const uint8_t* end) {
    if (end - p < 4) throw std::runtime_error("kvcodec: short u32");
    uint32_t v = frame::get_le32(p);
    p += 4;
    return v;
}
int64_t rd64(const uint8_t*& p, const uint8_t* end) {
    if (end - p < 8) throw std::runtime_error("kvcodec: short i64");
    int64_t v = static_cast<int64_t>(frame::get_le64(p));
    p += 8;
    return v;
}
std::string rd_bytes(const uint8_t*& p, const uint8_t* end, uint32_t n) {
    if (static_cast<size_t>(end - p) < n)
        throw std::runtime_error("kvcodec: short bytes");
    std::string s(reinterpret_cast<const char*>(p), n);
    p += n;
    return s;
}
} // namespace

std::vector<uint8_t> encode_set(const std::string& key, const std::string& value) {
    std::vector<uint8_t> e;
    e.reserve(1 + 4 + key.size() + 4 + value.size());
    e.push_back(kOpSet);
    put32(e, static_cast<uint32_t>(key.size()));
    e.insert(e.end(), key.data(), key.data() + key.size());
    put32(e, static_cast<uint32_t>(value.size()));
    e.insert(e.end(), value.data(), value.data() + value.size());
    return e;
}

std::vector<uint8_t> encode_del(const std::string& key) {
    std::vector<uint8_t> e;
    e.reserve(1 + 4 + key.size());
    e.push_back(kOpDel);
    put32(e, static_cast<uint32_t>(key.size()));
    e.insert(e.end(), key.data(), key.data() + key.size());
    return e;
}

std::vector<uint8_t> encode_add(const std::string& key, int64_t delta) {
    std::vector<uint8_t> e;
    e.reserve(1 + 4 + key.size() + 8);
    e.push_back(kOpAdd);
    put32(e, static_cast<uint32_t>(key.size()));
    e.insert(e.end(), key.data(), key.data() + key.size());
    put64(e, static_cast<uint64_t>(delta));
    return e;
}

void apply_event(uint64_t seq, const uint8_t* data, size_t len,
                 std::unordered_map<std::string, std::string>& map,
                 uint64_t& applied_seq) {
    if (len < 1) throw std::runtime_error("kvcodec: empty event");
    const uint8_t* p = data;
    const uint8_t* end = data + len;
    uint8_t op = *p++;
    uint32_t klen = rd32(p, end);
    std::string key = rd_bytes(p, end, klen);
    switch (op) {
        case kOpSet: {
            uint32_t vlen = rd32(p, end);
            std::string val = rd_bytes(p, end, vlen);
            if (p != end) throw std::runtime_error("kvcodec: trailing bytes in SET");
            map[key] = std::move(val);
            break;
        }
        case kOpDel: {
            if (p != end) throw std::runtime_error("kvcodec: trailing bytes in DEL");
            map.erase(key);
            break;
        }
        case kOpAdd: {
            int64_t delta = rd64(p, end);
            if (p != end) throw std::runtime_error("kvcodec: trailing bytes in ADD");
            int64_t cur = 0;
            auto it = map.find(key);
            if (it != map.end()) {
                try { cur = std::stoll(it->second); }
                catch (...) { cur = 0; }
            }
            cur += delta;
            map[key] = std::to_string(cur);
            break;
        }
        default:
            throw std::runtime_error("kvcodec: unknown op");
    }
    applied_seq = seq;
}

} // namespace kvcodec

// ---------------------------------------------------------------- KVState
void KVState::on_committed(uint64_t seq, const uint8_t* data, size_t len) {
    std::lock_guard<std::mutex> lk(mu_);
    kvcodec::apply_event(seq, data, len, map_, applied_seq_);
}

void KVState::apply_replayed(uint64_t seq, const uint8_t* data, size_t len) {
    std::lock_guard<std::mutex> lk(mu_);
    kvcodec::apply_event(seq, data, len, map_, applied_seq_);
}

std::string KVState::get(const std::string& key) const {
    std::lock_guard<std::mutex> lk(mu_);
    auto it = map_.find(key);
    return it == map_.end() ? std::string() : it->second;
}

bool KVState::contains(const std::string& key) const {
    std::lock_guard<std::mutex> lk(mu_);
    return map_.find(key) != map_.end();
}

size_t KVState::size() const {
    std::lock_guard<std::mutex> lk(mu_);
    return map_.size();
}

uint64_t KVState::applied_seq() const {
    std::lock_guard<std::mutex> lk(mu_);
    return applied_seq_;
}

std::vector<std::pair<std::string, std::string>> KVState::dump() const {
    std::lock_guard<std::mutex> lk(mu_);
    std::vector<std::pair<std::string, std::string>> out;
    out.reserve(map_.size());
    for (const auto& kv : map_) out.emplace_back(kv.first, kv.second);
    std::sort(out.begin(), out.end(),
              [](const auto& a, const auto& b) { return a.first < b.first; });
    return out;
}

KVState::Snapshot KVState::snapshot() const {
    std::lock_guard<std::mutex> lk(mu_);
    Snapshot s;
    s.seq = applied_seq_;
    std::vector<uint8_t> b;
    b.insert(b.end(), {'K', 'V', 'S', 'N', 'A', 'P', '1', '\0'});
    auto put = [&](uint64_t v) {
        uint8_t tmp[8];
        frame::put_le64(tmp, v);
        b.insert(b.end(), tmp, tmp + 8);
    };
    put(applied_seq_);
    uint32_t cnt = static_cast<uint32_t>(map_.size());
    uint8_t c4[4];
    frame::put_le32(c4, cnt);
    b.insert(b.end(), c4, c4 + 4);
    for (const auto& kv : map_) {
        uint8_t l4[4];
        frame::put_le32(l4, static_cast<uint32_t>(kv.first.size()));
        b.insert(b.end(), l4, l4 + 4);
        b.insert(b.end(), kv.first.data(), kv.first.data() + kv.first.size());
        frame::put_le32(l4, static_cast<uint32_t>(kv.second.size()));
        b.insert(b.end(), l4, l4 + 4);
        b.insert(b.end(), kv.second.data(), kv.second.data() + kv.second.size());
    }
    uint32_t crc = frame::crc32(b.data(), b.size());
    uint8_t c[4];
    frame::put_le32(c, crc);
    b.insert(b.end(), c, c + 4);
    s.blob = std::move(b);
    return s;
}

uint64_t KVState::load_snapshot(const std::vector<uint8_t>& blob) {
    if (blob.size() < 8 + 8 + 4 + 4)
        throw std::runtime_error("snapshot too short");
    if (std::memcmp(blob.data(), "KVSNAP1\0", 8) != 0)
        throw std::runtime_error("bad snapshot magic");
    size_t crc_off = blob.size() - 4;
    uint32_t stored = frame::get_le32(blob.data() + crc_off);
    uint32_t calc = frame::crc32(blob.data(), crc_off);
    if (stored != calc) throw std::runtime_error("snapshot crc mismatch");

    const uint8_t* p = blob.data() + 8;
    const uint8_t* end = blob.data() + crc_off;
    uint64_t seq = frame::get_le64(p);
    p += 8;
    uint32_t cnt = frame::get_le32(p);
    p += 4;

    std::unordered_map<std::string, std::string> m;
    m.reserve(cnt * 2 + 1);
    for (uint32_t i = 0; i < cnt; ++i) {
        if (end - p < 4) throw std::runtime_error("snapshot: short key len");
        uint32_t kl = frame::get_le32(p);
        p += 4;
        if (static_cast<size_t>(end - p) < kl) throw std::runtime_error("snapshot: short key");
        std::string k(reinterpret_cast<const char*>(p), kl);
        p += kl;
        if (end - p < 4) throw std::runtime_error("snapshot: short val len");
        uint32_t vl = frame::get_le32(p);
        p += 4;
        if (static_cast<size_t>(end - p) < vl) throw std::runtime_error("snapshot: short val");
        std::string v(reinterpret_cast<const char*>(p), vl);
        p += vl;
        m.emplace(std::move(k), std::move(v));
    }
    if (p != end) throw std::runtime_error("snapshot: trailing bytes");

    std::lock_guard<std::mutex> lk(mu_);
    map_ = std::move(m);
    applied_seq_ = seq;
    return seq;
}

// ---------------------------------------------------------------- Engine
Engine::Engine(const Config& cfg) : cfg_(cfg), kv_(std::make_shared<KVState>()) {
    std::shared_ptr<KVState> kv = kv_;
    log_ = TxnLog::open(cfg_, [kv](uint64_t seq, const uint8_t* d, size_t n) {
        kv->on_committed(seq, d, n);
    });

    // Fast state recovery: latest snapshot + ordered replay of the tail.
    uint64_t anchor = 0;
    if (auto snap = log_->latest_snapshot()) {
        std::vector<uint8_t> blob;
        FILE* f = std::fopen(snap->path.c_str(), "rb");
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
            anchor = kv_->load_snapshot(blob);
        }
    }
    log_->replay(anchor + 1, [&](uint64_t seq, const uint8_t* d, size_t n) {
        kv_->apply_replayed(seq, d, n);
        return true;
    });
}

Engine::~Engine() { close(); }

uint64_t Engine::append_event(const uint8_t* data, size_t len) {
    return log_->append(data, len);
}

Engine::ArchiveResult Engine::checkpoint_and_archive(bool prune) {
    ArchiveResult r;
    KVState::Snapshot snap;
    log_->boundary([&] { snap = kv_->snapshot(); });
    r.snapshot_seq = snap.seq;
    log_->write_snapshot(snap.seq, snap.blob);
    r.moved_files = log_->archive_sealed();
    if (prune) r.pruned_files = log_->prune_archive_before(snap.seq);
    return r;
}

void Engine::close() {
    if (log_) log_->close();
}

} // namespace txnlog
