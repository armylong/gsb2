// scoretool: 双评审台打分核对工具
//
// 输入协议（每行一条，# 开头或空行忽略）：
//   RESERVE n                 预登记 n 篇稿件（可选，消除哈希表扩容峰值）
//   PUT id rev left right     上报/修订一篇；left/right 为 0..4095 或 "."(缺失)
//   BEGIN                     开始一批修订单（期间报表仍反映上一批已确认状态）
//   COMMIT                    确认本批，按修订号取舍后整体生效
//   ROLLBACK                  作废本批
//   REPORT                    输出五个对数 + 缺分稿件数
//   SELFCHECK                 从全量当前分数重算并与增量结果核对
//   MARK                      清空性能采样（只影响 METRICS，不影响数据）
//   METRICS                   输出 PUT/REPORT 延迟分位数与峰值内存
//
// REPORT 输出：
//   REPORT concordant discordant left_only_tie right_only_tie both_tie incomplete
//
// 构建：见 Makefile（c++17, 无第三方依赖）。

#include <algorithm>
#include <cerrno>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <string>
#include <vector>

#include <sys/resource.h>

namespace {

using u16 = uint16_t;
using u32 = uint32_t;
using u64 = uint64_t;

constexpr u16 MISSING = 0xFFFF;
constexpr int SCORE_BITS = 12;
constexpr int SCORE_DIM = 1 << SCORE_BITS;           // 4096

// ---------------- 哈希 ----------------
u64 splitmix64(u64 x) {
    x += 0x9e3779b97f4a7c15ULL;
    x = (x ^ (x >> 30)) * 0xbf58476d1ce4e5b9ULL;
    x = (x ^ (x >> 27)) * 0x94d049bb133111ebULL;
    return x ^ (x >> 31);
}

// ---------------- 稿件表 ----------------
// 紧凑布局（N=200 万时）：
//   哈希槽  4,194,304 * 8B = 32 MiB（负载因子 0.7，开放寻址线性探测）
//   ID arena               ~13 MiB（编号原文连续存放）
//   稠密记录 2,000,000 * 8B = 16 MiB
// 每个哈希槽是一个打包 u64：arena 偏移(32) | 记录号(24) | 编号长度(8)
constexpr u64 SLOT_EMPTY = ~u64(0);
constexpr size_t MAX_ID_LEN = 255;
constexpr u32 MAX_RECORDS = (1u << 24) - 1;

struct Record {
    u32 rev;
    u16 left;
    u16 right;
};

struct PendingPut {
    std::string id;
    u32 rev;
    u16 left;
    u16 right;
};

class ManuscriptTable {
public:
    ManuscriptTable() { reserve(1024); }

    void reserve(u64 expected) {
        size_t need = expected * 10 / 7 + 8;   // 负载因子上限 0.7
        size_t cap = 1;
        while (cap < need) cap <<= 1;
        if (cap > cap_) {
            std::vector<u64> grown(cap, SLOT_EMPTY);
            for (u64 packed : slots_) {
                if (packed == SLOT_EMPTY) continue;
                std::string sid = id_of(packed);
                size_t j = size_t(hash_id(sid)) & (cap - 1);
                while (grown[j] != SLOT_EMPTY) j = (j + 1) & (cap - 1);
                grown[j] = packed;
            }
            slots_.swap(grown);
            cap_ = cap;
        }
        // 稠密结构按预期条目精确预留，避免各自按 2 次幂扩容的冗余峰值
        if (records_.capacity() < expected) records_.reserve(size_t(expected));
        // 编号按平均 8 字节估；arena 不足时仍会自动增长
        size_t arena_need = size_t(expected) * 8;
        if (arena_.capacity() < arena_need) arena_.reserve(arena_need);
    }

    // 返回 false 表示修订号过旧/重复，调用方不得改动任何聚合量。
    // 生效时把覆写前的旧分数拷到 old_*（新插入时为 MISSING/MISSING）。
    bool upsert(const std::string& id, u32 rev, u16 left, u16 right,
                u16* old_left, u16* old_right) {
        if (id.empty() || id.size() > MAX_ID_LEN) return false;
        if (size_ + 1 > cap_ * 7 / 10) grow();
        size_t pos = size_t(hash_id(id)) & (cap_ - 1);
        while (slots_[pos] != SLOT_EMPTY && id_of(slots_[pos]) != id)
            pos = (pos + 1) & (cap_ - 1);

        if (slots_[pos] != SLOT_EMPTY) {
            u32 idx = index_of(slots_[pos]);
            if (rev <= records_[idx].rev) return false;
            *old_left = records_[idx].left;
            *old_right = records_[idx].right;
            records_[idx].rev = rev;
            records_[idx].left = left;
            records_[idx].right = right;
            return true;
        }
        if (records_.size() >= MAX_RECORDS) return false;
        u32 offset = u32(arena_.size());
        arena_.insert(arena_.end(), id.begin(), id.end());
        u32 idx = u32(records_.size());
        records_.push_back(Record{rev, left, right});
        slots_[pos] = (u64(offset) << 32) | (u64(idx) << 8) | u64(id.size());
        ++size_;
        *old_left = *old_right = MISSING;
        return true;
    }

    u64 size() const { return size_; }

    // 稠密记录遍历（SELFCHECK 用）
    const Record* rec_begin() const { return records_.data(); }
    const Record* rec_end() const { return records_.data() + records_.size(); }

    static u64 hash_id(const std::string& s) {
        u64 h = 0x9e3779b97f4a7c15ULL;
        for (unsigned char c : s) {
            h ^= c;
            h *= 0xbf58476d1ce4e5b9ULL;
        }
        return splitmix64(h);
    }

private:
    std::string id_of(u64 packed) const {
        u32 offset = u32(packed >> 32);
        unsigned len = unsigned(packed & 0xFF);
        return std::string(arena_.data() + offset, len);
    }
    static u32 index_of(u64 packed) { return u32((packed >> 8) & 0xFFFFFF); }

    void grow() {
        std::vector<u64> old;
        old.swap(slots_);
        cap_ *= 2;
        slots_.assign(cap_, SLOT_EMPTY);
        for (u64 packed : old) {
            if (packed == SLOT_EMPTY) continue;
            std::string sid = id_of(packed);
            size_t j = size_t(hash_id(sid)) & (cap_ - 1);
            while (slots_[j] != SLOT_EMPTY) j = (j + 1) & (cap_ - 1);
            slots_[j] = packed;
        }
    }

    std::vector<u64> slots_;
    std::vector<char> arena_;
    std::vector<Record> records_;
    size_t cap_ = 0;
    size_t size_ = 0;
};

// ---------------- 二维 Fenwick（稠密 4096 x 4096, u32 计数） ----------------
// 标准 1 基 Fenwick：节点 (i,j) 映射到数组 (i-1)*4096+(j-1)，i,j∈[1,4096]；
// 分数坐标 (x,y)∈[0,4095] 对应节点 (x+1, y+1)。
class Fenwick2D {
public:
    Fenwick2D() : cells_(size_t(SCORE_DIM) * SCORE_DIM, 0) {}

    void add(int x, int y, int delta) {
        for (int i = x + 1; i <= SCORE_DIM; i += i & -i) {
            size_t base = size_t(i - 1) * SCORE_DIM;
            for (int j = y + 1; j <= SCORE_DIM; j += j & -j)
                cells_[base + (j - 1)] += delta;
        }
    }

    // 分数域闭前缀：x' <= x 且 y' <= y（x/y 为 0-based 分数，可为 -1 -> 0）
    u64 prefix(int x, int y) const {
        if (x < 0 || y < 0) return 0;
        return prefixNode(x + 1, y + 1);
    }

    // 节点上界前缀：节点 i,j ∈ [1,4096]。
    // 用于“严格小于分数 (x,y)”：prefixNode(x, y) 即 x'<=x-1 且 y'<=y-1。
    u64 prefixNode(int i, int j) const {
        u64 sum = 0;
        for (; i > 0; i -= i & -i) {
            const size_t base = size_t(i - 1) * SCORE_DIM;
            for (int jj = j; jj > 0; jj -= jj & -jj)
                sum += cells_[base + (jj - 1)];
        }
        return sum;
    }

    // 单点当前计数（四次前缀和）
    u64 point(int x, int y) const {
        return prefix(x, y) - prefix(x - 1, y) - prefix(x, y - 1) +
               prefix(x - 1, y - 1);
    }

    u64 total() const { return prefixNode(SCORE_DIM, SCORE_DIM); }

private:
    std::vector<u32> cells_;
};

// ---------------- 引擎 ----------------
class Engine {
public:
    Engine() = default;

    void reserve(u64 n) { table_.reserve(n); }

    void put(const std::string& id, u32 rev, u16 left, u16 right) {
        u16 old_left = MISSING, old_right = MISSING;
        if (!table_.upsert(id, rev, left, right, &old_left, &old_right))
            return;  // 旧修订/重复修订：幂等忽略
        if (old_left != MISSING && old_right != MISSING)
            removePoint(old_left, old_right);
        if (left != MISSING && right != MISSING) addPoint(left, right);
    }

    struct Report {
        u64 concordant;
        u64 discordant;
        u64 left_only_tie;
        u64 right_only_tie;
        u64 both_tie;
        u64 incomplete;
    };

    Report report() const {
        Report r{};
        const u64 total = n_ * (n_ - 1) / 2;
        // B 与 C 都由 BIT 直接增量维护；LO/RO 由行/列同对减去 B 得到；
        // D 是五类互斥划分的剩余项。
        r.both_tie = both_pairs_;
        r.left_only_tie = row_pairs_ - both_pairs_;
        r.right_only_tie = col_pairs_ - both_pairs_;
        r.concordant = concordant_;
        r.discordant = total - concordant_ - r.left_only_tie -
                       r.right_only_tie - both_pairs_;
        r.incomplete = table_.size() - n_;
        return r;
    }

    // 从当前全量数据独立重算（不使用任何增量聚合量，也不查 BIT），
    // 与引擎维护的聚合量逐项核对。
    bool selfCheck(Report* out) const {
        std::vector<Record> complete;
        complete.reserve(n_);
        for (const Record* s = table_.rec_begin(); s != table_.rec_end(); ++s) {
            if (s->left != MISSING && s->right != MISSING) complete.push_back(*s);
        }
        u64 n2 = complete.size();
        u64 c2 = 0, d2 = 0, lo2 = 0, ro2 = 0, b2 = 0;
        for (size_t i = 0; i < complete.size(); ++i) {
            for (size_t j = i + 1; j < complete.size(); ++j) {
                int l1 = complete[i].left, r1 = complete[i].right;
                int l2s = complete[j].left, r2s = complete[j].right;
                if (l1 == l2s && r1 == r2s) ++b2;
                else if (l1 == l2s) ++lo2;
                else if (r1 == r2s) ++ro2;
                else if ((l1 - l2s) * (r1 - r2s) > 0) ++c2;
                else ++d2;
            }
        }
        u64 rp2 = 0, cp2 = 0;
        {
            std::vector<u32> rows(SCORE_DIM, 0), cols(SCORE_DIM, 0);
            for (const auto& s : complete) {
                rp2 += rows[s.left];
                cp2 += cols[s.right];
                ++rows[s.left];
                ++cols[s.right];
            }
        }
        // BIT 总量也顺带核对
        if (bit_.total() != n_) return false;
        // 增量聚合量与独立重算值逐项核对
        if (n2 != n_ || rp2 != row_pairs_ || cp2 != col_pairs_ ||
            c2 != concordant_ || b2 != both_pairs_)
            return false;
        Report r{};
        r.both_tie = b2;
        r.left_only_tie = lo2;
        r.right_only_tie = ro2;
        r.discordant = d2;
        r.concordant = c2;
        r.incomplete = table_.size() - n2;
        *out = r;
        return true;
    }

    void beginBatch() { pending_.clear(); }

    void stage(const std::string& id, u32 rev, u16 left, u16 right) {
        pending_.push_back(PendingPut{id, rev, left, right});
    }

    void rollback() { pending_.clear(); }

    void commit() {
        for (const auto& p : pending_) put(p.id, p.rev, p.left, p.right);
        pending_.clear();
    }

private:
    // 与点 (x,y) 构成严格同向（一致）的搭档数：严格小于它 + 严格大于它。
    // 在“不含该点自身”的 BIT 上查询，故插入前、删除后调用皆可。
    u64 concordPartners(int x, int y) const {
        u64 strictly_less = bit_.prefix(x - 1, y - 1);
        u64 le_x = bit_.prefix(x, SCORE_DIM - 1);
        u64 le_y = bit_.prefix(SCORE_DIM - 1, y);
        u64 le_xy = bit_.prefix(x, y);
        u64 strictly_greater = n_ - le_x - le_y + le_xy;
        return strictly_less + strictly_greater;
    }

    void addPoint(int x, int y) {
        // 插入前 BIT 只有既有点；新点与其中严格同向的点（无论谁大谁小）
        // 都是新产生的一致对。
        concordant_ += concordPartners(x, y);
        row_pairs_ += row_sum_[x];
        col_pairs_ += col_sum_[y];
        both_pairs_ += bit_.point(x, y);  // 同点对：插入前该格已有的点数
        bit_.add(x, y, +1);
        ++row_sum_[x];
        ++col_sum_[y];
        ++n_;
    }

    void removePoint(int x, int y) {
        bit_.add(x, y, -1);  // 先删，使查询只统计剩余的“其他点”
        --row_sum_[x];
        --col_sum_[y];
        --n_;
        concordant_ -= concordPartners(x, y);
        row_pairs_ -= row_sum_[x];
        col_pairs_ -= col_sum_[y];
        both_pairs_ -= bit_.point(x, y);  // 删除后同格剩余点数即同点搭档数
    }

    ManuscriptTable table_;
    Fenwick2D bit_;
    std::vector<u32> row_sum_{std::vector<u32>(SCORE_DIM, 0)};
    std::vector<u32> col_sum_{std::vector<u32>(SCORE_DIM, 0)};
    std::vector<PendingPut> pending_;
    u64 n_ = 0;           // 两边分数都齐的稿件数
    u64 row_pairs_ = 0;   // Σ C(行计数,2)：左同分对数
    u64 col_pairs_ = 0;   // Σ C(列计数,2)：右同分对数
    u64 concordant_ = 0;  // 严格同向对数 C
    u64 both_pairs_ = 0;  // 两边都同分对数 B（同格点对）
};

// ---------------- 计时/内存 ----------------
u64 now_ns() {
    timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return u64(ts.tv_sec) * 1000000000ULL + u64(ts.tv_nsec);
}

u64 peak_rss_bytes() {
    rusage ru{};
    getrusage(RUSAGE_SELF, &ru);
#if defined(__APPLE__) && defined(__MACH__)
    return u64(ru.ru_maxrss);  // macOS 单位为字节
#else
    return u64(ru.ru_maxrss) * 1024ULL;  // Linux 单位为 KiB
#endif
}

struct Metrics {
    std::vector<u64> put_ns;
    std::vector<u64> report_ns;
    void reset() {
        put_ns.clear();
        report_ns.clear();
    }
};

u64 percentile(std::vector<u64> v, double q) {
    if (v.empty()) return 0;
    std::sort(v.begin(), v.end());
    size_t idx = size_t(q * double(v.size()));
    if (idx >= v.size()) idx = v.size() - 1;
    return v[idx];
}

// ---------------- 解析 ----------------
struct ParseError {
    int line;
    std::string msg;
};

u64 parse_u64(const std::string& tok, int line, const char* what) {
    if (tok.empty()) throw ParseError{line, std::string("empty ") + what};
    u64 v = 0;
    for (char c : tok) {
        if (c < '0' || c > '9')
            throw ParseError{line, std::string("bad ") + what + ": " + tok};
        unsigned d = unsigned(c - '0');
        if (v > UINT64_MAX / 10 ||
            (v == UINT64_MAX / 10 && d > UINT64_MAX % 10))
            throw ParseError{line, std::string(what) + " out of range: " + tok};
        v = v * 10 + d;
    }
    return v;
}

u16 parse_score(const std::string& tok, int line) {
    if (tok == ".") return MISSING;
    u64 v = parse_u64(tok, line, "score");
    if (v >= SCORE_DIM)
        throw ParseError{line, "score out of range [0,4095]: " + tok};
    return static_cast<u16>(v);
}

void emit_report(const Engine::Report& r, FILE* out) {
    std::fprintf(out, "REPORT %llu %llu %llu %llu %llu %llu\n",
                 (unsigned long long)r.concordant,
                 (unsigned long long)r.discordant,
                 (unsigned long long)r.left_only_tie,
                 (unsigned long long)r.right_only_tie,
                 (unsigned long long)r.both_tie,
                 (unsigned long long)r.incomplete);
}

}  // namespace

int main(int argc, char** argv) {
    bool metrics_on = false;
    const char* path = nullptr;
    for (int i = 1; i < argc; ++i) {
        std::string a = argv[i];
        if (a == "--metrics")
            metrics_on = true;
        else if (a == "--help" || a == "-h") {
            std::printf("usage: %s [--metrics] [commands-file]\n", argv[0]);
            return 0;
        } else if (!path)
            path = argv[i];
        else {
            std::fprintf(stderr, "unknown argument: %s\n", a.c_str());
            return 2;
        }
    }

    FILE* in = stdin;
    if (path) {
        in = std::fopen(path, "rb");
        if (!in) {
            std::fprintf(stderr, "cannot open %s: %s\n", path, std::strerror(errno));
            return 2;
        }
    }
    FILE* out = stdout;

    Engine engine;
    Metrics metrics;
    bool in_batch = false;
    int line_no = 0;
    std::string line;
    char buf[4096];

    auto tokens_of = [](const std::string& s, std::vector<std::string>* tok) {
        tok->clear();
        auto is_delim = [](char c) {
            return c == ' ' || c == '\t' || c == '\r' || c == '\n';
        };
        size_t i = 0;
        while (i < s.size()) {
            while (i < s.size() && is_delim(s[i])) ++i;
            size_t j = i;
            while (j < s.size() && !is_delim(s[j])) ++j;
            if (j > i) tok->emplace_back(s.substr(i, j - i));
            i = j;
        }
    };

    try {
        while (std::fgets(buf, sizeof(buf), in)) {
            ++line_no;
            // 支持超长行：拼接直到换行
            line.assign(buf);
            while (!line.empty() && line.back() != '\n' &&
                   std::fgets(buf, sizeof(buf), in)) {
                line.append(buf);
            }
            std::vector<std::string> t;
            tokens_of(line, &t);
            if (t.empty() || t[0][0] == '#') continue;
            const std::string& cmd = t[0];

            if (cmd == "RESERVE") {
                if (t.size() != 2) throw ParseError{line_no, "RESERVE needs <n>"};
                engine.reserve(parse_u64(t[1], line_no, "n"));
            } else if (cmd == "PUT") {
                if (t.size() != 5)
                    throw ParseError{line_no, "PUT needs <id> <rev> <left> <right>"};
                const std::string& id = t[1];
                if (id.empty() || id.size() > MAX_ID_LEN)
                    throw ParseError{line_no, "bad id (empty or longer than 255)"};
                u64 rev64 = parse_u64(t[2], line_no, "rev");
                if (rev64 > UINT32_MAX)
                    throw ParseError{line_no, "rev exceeds 2^32-1"};
                u16 left = parse_score(t[3], line_no);
                u16 right = parse_score(t[4], line_no);
                if (in_batch) {
                    engine.stage(id, static_cast<u32>(rev64), left, right);
                } else {
                    u64 t0 = now_ns();
                    engine.put(id, static_cast<u32>(rev64), left, right);
                    if (metrics_on) metrics.put_ns.push_back(now_ns() - t0);
                }
            } else if (cmd == "BEGIN") {
                if (in_batch) throw ParseError{line_no, "nested BEGIN"};
                engine.beginBatch();
                in_batch = true;
            } else if (cmd == "COMMIT") {
                if (!in_batch) throw ParseError{line_no, "COMMIT without BEGIN"};
                u64 t0 = now_ns();
                engine.commit();
                if (metrics_on) metrics.put_ns.push_back(now_ns() - t0);
                in_batch = false;
            } else if (cmd == "ROLLBACK") {
                if (!in_batch) throw ParseError{line_no, "ROLLBACK without BEGIN"};
                engine.rollback();
                in_batch = false;
            } else if (cmd == "REPORT") {
                u64 t0 = now_ns();
                auto r = engine.report();
                if (metrics_on) metrics.report_ns.push_back(now_ns() - t0);
                emit_report(r, out);
            } else if (cmd == "SELFCHECK") {
                Engine::Report r;
                if (!engine.selfCheck(&r))
                    throw ParseError{line_no, "SELFCHECK mismatch"};
                std::fprintf(out, "SELFCHECK OK %llu %llu %llu %llu %llu %llu\n",
                             (unsigned long long)r.concordant,
                             (unsigned long long)r.discordant,
                             (unsigned long long)r.left_only_tie,
                             (unsigned long long)r.right_only_tie,
                             (unsigned long long)r.both_tie,
                             (unsigned long long)r.incomplete);
            } else if (cmd == "MARK") {
                metrics.reset();
            } else if (cmd == "METRICS") {
                auto p50 = [](std::vector<u64> v) { return percentile(v, 0.50); };
                auto p95 = [](std::vector<u64> v) { return percentile(v, 0.95); };
                auto pmax = [](std::vector<u64> v) -> u64 {
                    return v.empty() ? 0 : *std::max_element(v.begin(), v.end());
                };
                std::fprintf(out,
                    "METRICS put_n=%zu put_p50_ns=%llu put_p95_ns=%llu "
                    "put_max_ns=%llu report_n=%zu report_p50_ns=%llu "
                    "report_p95_ns=%llu report_max_ns=%llu peak_rss_bytes=%llu\n",
                    metrics.put_ns.size(),
                    (unsigned long long)p50(metrics.put_ns),
                    (unsigned long long)p95(metrics.put_ns),
                    (unsigned long long)pmax(metrics.put_ns),
                    metrics.report_ns.size(),
                    (unsigned long long)p50(metrics.report_ns),
                    (unsigned long long)p95(metrics.report_ns),
                    (unsigned long long)pmax(metrics.report_ns),
                    (unsigned long long)peak_rss_bytes());
            } else {
                throw ParseError{line_no, "unknown command: " + cmd};
            }
        }
        if (ferror(in)) throw ParseError{line_no, "read error"};
    } catch (const ParseError& e) {
        std::fprintf(stderr, "line %d: %s\n", e.line, e.msg.c_str());
        if (in != stdin) std::fclose(in);
        return 2;
    }

    if (in != stdin) std::fclose(in);
    std::fflush(out);
    return 0;
}
