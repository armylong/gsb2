// dedup.cpp — 工位交班记录快速查重引擎
//
// 距离定义(OSA / Damerau-Levenshtein 限制版):
//   任意位置增、删、换一个字符计 1 次;相邻两字符交换计 1 次。
//   字符 = Unicode 码位(UTF-8 解码后),支持多语言文字。
//
// 确定性:结果按 (距离, 原始编号, 内部序号) 排序,与批次切分、并行次序无关。
// 版本化:索引快照不可变;更新产生新版本,旧版本查询继续命中旧快照。
//
// 性能要点:
//   - 记录按长度排序,查询时从等长处向外扩展,|Δlen| > 当前第 5 名距离即停;
//   - 公共前后缀剥离(对 OSA 安全:边界换位只可能发生在相同字符之间,无收益);
//   - 带状(banded)DP,带宽 = 当前第 5 名距离,行最小值超带宽提前退出;
//   - 长记录(≥1024 码位)建 16 位 3-gram 多重集,编辑距离下界过滤;
//   - 精确距离用倍增带宽求得,近重复场景一次命中。

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <memory>
#include <mutex>
#include <thread>
#include <unordered_map>
#include <vector>

namespace {

constexpr uint32_t INF = 0x3f3f3f3fu;
constexpr size_t LONG_REC_MIN = 1024;  // 码位数达到该值即建 q-gram 索引
constexpr int Q = 3;               // q-gram 长度
constexpr int TOPK = 5;

// ---------------- UTF-8 解码(宽容:非法字节记为 U+FFFD 并前进 1 字节) ----------------
std::vector<uint32_t> decodeUtf8(const uint8_t* s, size_t n) {
    std::vector<uint32_t> out;
    out.reserve(n);
    size_t i = 0;
    while (i < n) {
        uint8_t c = s[i];
        if (c < 0x80) { out.push_back(c); ++i; continue; }
        int len; uint32_t cp;
        if ((c & 0xE0) == 0xC0)      { len = 2; cp = c & 0x1F; }
        else if ((c & 0xF0) == 0xE0) { len = 3; cp = c & 0x0F; }
        else if ((c & 0xF8) == 0xF0) { len = 4; cp = c & 0x07; }
        else { out.push_back(0xFFFD); ++i; continue; }
        if (i + (size_t)len > n) { out.push_back(0xFFFD); ++i; continue; }
        bool ok = true;
        for (int k = 1; k < len; ++k) {
            uint8_t cc = s[i + k];
            if ((cc & 0xC0) != 0x80) { ok = false; break; }
            cp = (cp << 6) | (cc & 0x3F);
        }
        if (!ok) { out.push_back(0xFFFD); ++i; continue; }
        out.push_back(cp);
        i += (size_t)len;
    }
    return out;
}

// ---------------- 带状 OSA 距离 ----------------
// 返回 a 与 b 的精确距离(若 <= band),否则返回 band + 1。
// buf: 至少 3 * (m + 2) 个 uint32 的临时空间。
uint32_t osaBanded(const uint32_t* a, uint32_t n, const uint32_t* b, uint32_t m,
                   uint32_t band, uint32_t* buf) {
    if (n > m) { std::swap(a, b); std::swap(n, m); }
    if (m - n > band) return band + 1;
    if (n == 0) return m;  // m <= band 已由上行保证

    uint32_t* d0 = buf;              // 行 i-2
    uint32_t* d1 = buf + (m + 2);    // 行 i-1
    uint32_t* d2 = buf + 2 * (m + 2);// 行 i
    // 行 0:d[0][j] = j (j <= band),窗外 INF
    {
        uint32_t hi = band < m ? band : m;
        for (uint32_t j = 0; j <= hi; ++j) d1[j] = j;
        if (hi < m) d1[hi + 1] = INF;
    }
    for (uint32_t i = 1; i <= n; ++i) {
        uint32_t lo = i > band ? i - band : 1;
        uint32_t hi = i + band < m ? i + band : m;
        if (lo > 1) d2[lo - 1] = INF;       // 左窗外
        if (lo == 1) d2[0] = i;             // 第 0 列
        uint32_t rowMin = INF;
        uint32_t ai = a[i - 1];
        for (uint32_t j = lo; j <= hi; ++j) {
            uint32_t cost = (ai == b[j - 1]) ? 0u : 1u;
            uint32_t v = d1[j] + 1;                    // 删
            uint32_t t = d2[j - 1] + 1;                // 增
            if (t < v) v = t;
            t = d1[j - 1] + cost;                      // 换
            if (t < v) v = t;
            if (i >= 2 && j >= 2 && ai == b[j - 2] && a[i - 2] == b[j - 1]) {
                t = d0[j - 2] + 1;                     // 相邻换位
                if (t < v) v = t;
            }
            d2[j] = v;
            if (v < rowMin) rowMin = v;
        }
        if (hi < m) d2[hi + 1] = INF;       // 右窗外
        if (rowMin > band) return band + 1; // 提前退出
        uint32_t* tmp = d0; d0 = d1; d1 = d2; d2 = tmp;
    }
    uint32_t ans = d1[m];
    return ans > band ? band + 1 : ans;
}

// 公共前后缀剥离。对 OSA 安全:跨界换位要求两字符相同,换位无收益。
inline void trimCommon(const uint32_t*& a, uint32_t& n, const uint32_t*& b, uint32_t& m) {
    uint32_t mn = n < m ? n : m;
    uint32_t p = 0;
    while (p < mn && a[p] == b[p]) ++p;
    uint32_t s = 0;
    while (s < mn - p && a[n - 1 - s] == b[m - 1 - s]) ++s;
    a += p; b += p; n -= p + s; m -= p + s;
}

// ---------------- 记录与快照 ----------------
struct Record {
    uint64_t id;
    uint32_t seq;
    std::vector<uint32_t> cps;
    std::vector<uint16_t> grams;  // 排序后的 16 位 3-gram 哈希(仅长记录)
};

uint16_t gramHash(uint32_t x, uint32_t y, uint32_t z) {
    uint64_t h = (uint64_t)x * 0x9E3779B1ull ^ (uint64_t)y * 0x85EBCA77ull ^
                 (uint64_t)z * 0xC2B2AE3Dull;
    h ^= h >> 33; h *= 0xFF51AFD7ED558CCDull; h ^= h >> 29;
    return (uint16_t)h;
}

std::vector<uint16_t> buildGrams(const std::vector<uint32_t>& cps) {
    std::vector<uint16_t> g;
    if (cps.size() < Q) return g;
    g.reserve(cps.size() - Q + 1);
    for (size_t i = 0; i + Q <= cps.size(); ++i)
        g.push_back(gramHash(cps[i], cps[i + 1], cps[i + 2]));
    std::sort(g.begin(), g.end());
    return g;
}

// q-gram 多重集 L1 下界:每次编辑(含换位)改变量 <= 2*(Q+1)
uint32_t gramLowerBound(const std::vector<uint16_t>& ga, const std::vector<uint16_t>& gb) {
    size_t i = 0, j = 0, common = 0;
    while (i < ga.size() && j < gb.size()) {
        if (ga[i] == gb[j]) { ++common; ++i; ++j; }
        else if (ga[i] < gb[j]) ++i;
        else ++j;
    }
    uint64_t l1 = (uint64_t)ga.size() + gb.size() - 2 * common;
    return (uint32_t)((l1 + 2 * (Q + 1) - 1) / (2 * (Q + 1)));
}

struct Snapshot {
    uint64_t version = 0;
    // 按 (长度, seq) 排序,查询时按 |Δlen| 向外扩展
    std::vector<std::shared_ptr<const Record>> byLen;
    // 按原始编号索引(支持重复编号),用于更新时删除
    std::unordered_map<uint64_t, std::vector<std::shared_ptr<const Record>>> byId;
};

struct Hit {  // 排序键:(距离, 原始编号, 内部序号)
    uint32_t dist, seq;
    uint64_t id;
    bool better(const Hit& o) const {
        if (dist != o.dist) return dist < o.dist;
        if (id != o.id) return id < o.id;
        return seq < o.seq;
    }
};

class Engine {
public:
    uint64_t build(const uint8_t* data, size_t len) {
        std::lock_guard<std::mutex> lk(mu_);
        std::unordered_map<uint64_t, std::vector<std::shared_ptr<const Record>>> byId;
        uint32_t count;
        if (!read(data, len, count)) return 0;
        for (uint32_t i = 0; i < count; ++i) {
            auto rec = readRecord(data, len);
            if (!rec) return 0;
            byId[rec->id].push_back(rec);
        }
        return commitLocked(std::move(byId));
    }

    uint64_t update(uint64_t baseVersion, const uint8_t* data, size_t len) {
        std::lock_guard<std::mutex> lk(mu_);
        auto it = versions_.find(baseVersion);
        if (it == versions_.end()) return 0;
        auto byId = it->second->byId;  // 共享 Record,拷贝开销小
        uint32_t remCount, addCount;
        if (!read(data, len, remCount)) return 0;
        for (uint32_t i = 0; i < remCount; ++i) {
            uint64_t id;
            if (!read(data, len, id)) return 0;
            byId.erase(id);  // 删除该编号下全部记录
        }
        if (!read(data, len, addCount)) return 0;
        for (uint32_t i = 0; i < addCount; ++i) {
            auto rec = readRecord(data, len);
            if (!rec) return 0;
            byId[rec->id].push_back(rec);
        }
        return commitLocked(std::move(byId));
    }

    // 每条查询输出:uint32 cnt,随后 cnt 个 (uint64 id, uint32 dist)
    size_t query(uint64_t version, const uint8_t* data, size_t len,
                 uint8_t* out, size_t outCap) {
        std::shared_ptr<const Snapshot> snap;
        {
            std::lock_guard<std::mutex> lk(mu_);
            auto it = versions_.find(version);
            if (it == versions_.end()) return 0;
            snap = it->second;  // 快照不可变,之后无需持锁
        }
        uint32_t qcount;
        if (!read(data, len, qcount)) return 0;
        std::vector<std::vector<uint32_t>> queries(qcount);
        for (uint32_t i = 0; i < qcount; ++i) {
            uint32_t slen;
            if (!read(data, len, slen)) return 0;
            if (len < slen) return 0;
            queries[i] = decodeUtf8(data, slen);
            data += slen; len -= slen;
        }
        size_t need = (size_t)qcount * (4 + (size_t)TOPK * 12);
        if (outCap < need) return 0;

        std::vector<std::vector<Hit>> results(qcount);
        unsigned hw = std::thread::hardware_concurrency();
        unsigned nthreads = qcount >= 64 ? (hw ? hw : 4) : 1;
        if (nthreads > 1) {
            std::vector<std::thread> pool;
            std::atomic<uint32_t> next{0};
            for (unsigned t = 0; t < nthreads; ++t) {
                pool.emplace_back([&] {
                    std::vector<uint32_t> scratch;
                    for (uint32_t i = next.fetch_add(1); i < qcount; i = next.fetch_add(1))
                        results[i] = queryOne(*snap, queries[i], scratch);
                });
            }
            for (auto& th : pool) th.join();
        } else {
            std::vector<uint32_t> scratch;
            for (uint32_t i = 0; i < qcount; ++i)
                results[i] = queryOne(*snap, queries[i], scratch);
        }

        uint8_t* w = out;
        for (uint32_t i = 0; i < qcount; ++i) {
            uint32_t cnt = (uint32_t)results[i].size();
            std::memcpy(w, &cnt, 4); w += 4;
            for (const Hit& h : results[i]) {
                std::memcpy(w, &h.id, 8); w += 8;
                std::memcpy(w, &h.dist, 4); w += 4;
            }
            w += (TOPK - cnt) * 12;  // 定长槽位,便于解析
        }
        return need;
    }

    void release(uint64_t version) {
        std::lock_guard<std::mutex> lk(mu_);
        versions_.erase(version);
    }

    ~Engine() = default;

private:
    std::mutex mu_;
    std::unordered_map<uint64_t, std::shared_ptr<const Snapshot>> versions_;
    uint64_t nextVersion_ = 1;
    uint32_t nextSeq_ = 0;

    template <typename T>
    static bool read(const uint8_t*& p, size_t& n, T& v) {
        if (n < sizeof(T)) return false;
        std::memcpy(&v, p, sizeof(T));
        p += sizeof(T); n -= sizeof(T);
        return true;
    }

    std::shared_ptr<Record> readRecord(const uint8_t*& p, size_t& n) {
        uint64_t id; uint32_t slen;
        if (!read(p, n, id) || !read(p, n, slen) || n < slen) return nullptr;
        auto rec = std::make_shared<Record>();
        rec->id = id;
        rec->seq = nextSeq_++;
        rec->cps = decodeUtf8(p, slen);
        p += slen; n -= slen;
        if (rec->cps.size() >= LONG_REC_MIN) rec->grams = buildGrams(rec->cps);
        return rec;
    }

    uint64_t commitLocked(std::unordered_map<uint64_t, std::vector<std::shared_ptr<const Record>>> byId) {
        auto snap = std::make_shared<Snapshot>();
        snap->version = nextVersion_++;
        snap->byId = std::move(byId);
        for (auto& [id, vec] : snap->byId)
            for (auto& r : vec) snap->byLen.push_back(r);
        std::sort(snap->byLen.begin(), snap->byLen.end(),
                  [](const auto& x, const auto& y) {
                      if (x->cps.size() != y->cps.size()) return x->cps.size() < y->cps.size();
                      return x->seq < y->seq;
                  });
        versions_[snap->version] = snap;
        return snap->version;
    }

    // 单条查询:确定性 top-5
    std::vector<Hit> queryOne(const Snapshot& snap, const std::vector<uint32_t>& qcps,
                              std::vector<uint32_t>& scratch) {
        const auto& v = snap.byLen;
        std::vector<Hit> best;  // 始终保持 <= TOPK 且按 better 排序
        uint32_t L = (uint32_t)qcps.size();

        std::vector<uint16_t> qgrams;
        bool qLong = qcps.size() >= LONG_REC_MIN;
        if (qLong) qgrams = buildGrams(qcps);

        uint32_t maxLen = v.empty() ? 0 : (uint32_t)v.back()->cps.size();
        uint32_t need = 3 * (std::max(maxLen, L) + 2);
        if (scratch.size() < need) scratch.resize(need);

        auto threshold = [&]() -> uint32_t {
            return best.size() == TOPK ? best.back().dist : INF;
        };
        auto insert = [&](uint32_t dist, const Record& r) {
            Hit h{dist, r.seq, r.id};
            if (best.size() == TOPK && !h.better(best.back())) return;
            auto pos = best.begin();
            while (pos != best.end() && pos->better(h)) ++pos;
            best.insert(pos, h);
            if (best.size() > TOPK) best.pop_back();
        };
        auto process = [&](const Record& r) {
            uint32_t m = (uint32_t)r.cps.size();
            uint32_t T = threshold();
            uint32_t lendiff = L > m ? L - m : m - L;
            if (T != INF && lendiff > T) return;
            const uint32_t* a = qcps.data();
            const uint32_t* b = r.cps.data();
            uint32_t n = L, mm = m;
            trimCommon(a, n, b, mm);
            uint32_t mx = n > mm ? n : mm;  // 距离上界 = 较长串长度
            uint32_t band;
            if (T != INF) {
                band = T;
            } else {
                // 堆未满:需要精确距离。短串直接全带宽,长串倍增。
                band = mx <= 4096 ? mx : 256;
            }
            if (!r.grams.empty() && qLong) {
                uint32_t lb = gramLowerBound(qgrams, r.grams);
                if (T != INF && lb > T) return;
                if (lb > band) band = lb;
            }
            uint32_t d = osaBanded(a, n, b, mm, band, scratch.data());
            while (d > band && T == INF) {  // 需要精确值:倍增带宽
                band = band >= mx ? mx : std::min(mx, band * 2);
                d = osaBanded(a, n, b, mm, band, scratch.data());
                if (band == mx) break;
            }
            if (d > band) return;  // T != INF 时 d <= T 才有意义
            insert(d, r);
        };

        // 从长度 >= L 的第一个位置向两侧扩展
        size_t right = 0;
        while (right < v.size() && v[right]->cps.size() < L) ++right;
        size_t left = right;
        while (true) {
            uint32_t dl = left > 0 ? L - (uint32_t)v[left - 1]->cps.size() : UINT32_MAX;
            uint32_t dr = right < v.size() ? (uint32_t)v[right]->cps.size() - L : UINT32_MAX;
            uint32_t dmin = dl < dr ? dl : dr;
            if (dmin == UINT32_MAX) break;
            uint32_t T = threshold();
            if (T != INF && dmin > T) break;  // 长度差已超第 5 名距离
            if (dl <= dr) process(*v[--left]);
            else process(*v[right++]);
        }
        return best;
    }
};

}  // namespace

extern "C" {

void* dd_new() { return new Engine(); }
void dd_free(void* e) { delete static_cast<Engine*>(e); }

uint64_t dd_build(void* e, const uint8_t* data, size_t len) {
    return static_cast<Engine*>(e)->build(data, len);
}
uint64_t dd_update(void* e, uint64_t base, const uint8_t* data, size_t len) {
    return static_cast<Engine*>(e)->update(base, data, len);
}
size_t dd_query(void* e, uint64_t version, const uint8_t* data, size_t len,
                uint8_t* out, size_t outCap) {
    return static_cast<Engine*>(e)->query(version, data, len, out, outCap);
}
void dd_release(void* e, uint64_t version) {
    static_cast<Engine*>(e)->release(version);
}

}  // extern "C"
