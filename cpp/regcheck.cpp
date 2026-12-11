/*
 * regcheck.cpp — 色标套准核对核心实现（C++17）。
 *
 * 性能思路：
 *   1. 整版灰度按该卷 threshold 二值化为“深位平面”，失效掩码落成“有效位平面”
 *      （bit=1 表示该像素可参与核对），横向加 PAD 列零填充，候选窗口可直接
 *      按 64-bit 非对齐取出；
 *   2. 每张校样按行打包成 dark/light 两个 uint64 掩码（64x64 校样每行恰一个字）；
 *   3. 每个候选位置、每一行只用 3 条 POPCNT 统计 V / M，内层无字节遍历；
 *   4. 候选之间用 int64 交叉相乘做精确有理比较，并列不丢、不引入浮点歧义；
 *   5. 色标之间互不依赖，按块并行（结果仍按输入顺序写回，候选按 (dy,dx) 有序）。
 */
#include "regcheck.h"

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#if defined(__x86_64__) || defined(_M_X64)
#  include <immintrin.h>
#endif

namespace {

constexpr int kPad = 128;          // 横向两侧零填充列数（覆盖贴边时的负起点）
constexpr int kMaxThreads = 8;

thread_local std::string g_last_error;
std::atomic<int> g_threads{0};      // 0 = 默认（硬件并发，上限 kMaxThreads）

void set_error(const std::string& msg) { g_last_error = msg; }

inline int popcount64(uint64_t x) {
    return __builtin_popcountll(x);
}

/* 从一行打包位平面中取出从 bitpos 开始的 64 位；越界部分按 0 处理。 */
inline uint64_t extract64(const uint64_t* row, int bitpos, int words_per_row) {
    if (bitpos >= 0) {
        const int w = bitpos >> 6;
        const unsigned b = static_cast<unsigned>(bitpos) & 63u;
        if (w < words_per_row) {
            uint64_t lo = row[w];
            if (b == 0) return lo;
            if (w + 1 < words_per_row) {
                return (lo >> b) | (row[w + 1] << (64 - b));
            }
            return lo >> b;  // 右端越界：高位补 0
        }
    }
    // 极端越界（bitpos<0 或起点已在缓冲外）：逐位安全组装，正常数据不会走到。
    uint64_t out = 0;
    for (int k = 0; k < 64; ++k) {
        const int bp = bitpos + k;
        if (bp >= 0) {
            const int w = bp >> 6;
            if (w < words_per_row && ((row[w] >> (bp & 63)) & 1ULL)) {
                out |= (1ULL << k);
            }
        }
    }
    return out;
}

struct ProofBits {
    int pw = 0, ph = 0;
    int total_checked = 0;
    std::vector<uint64_t> dark;   // 每行：校样要求深的像素位
    std::vector<uint64_t> light;   // 每行：校样要求浅的像素位
    std::vector<uint64_t> check;   // dark | light
};

struct Candidate {
    int32_t dx, dy;
    int32_t valid;
    int32_t matches;
};

/* 打包一个色标校样；返回 false 表示校样没有任何待核对像素或尺寸非法。 */
bool pack_proof(const rc_mark_input& m, ProofBits& p) {
    if (m.pw <= 0 || m.ph <= 0 || m.proof == nullptr) {
        set_error("mark " + std::to_string(m.mark_id) + ": 校样尺寸/指针非法");
        return false;
    }
    p.pw = m.pw;
    p.ph = m.ph;
    p.dark.assign(m.ph, 0);
    p.light.assign(m.ph, 0);
    p.check.assign(m.ph, 0);
    int total = 0;
    for (int r = 0; r < m.ph; ++r) {
        const uint8_t* row = m.proof + static_cast<size_t>(r) * m.pw;
        for (int c = 0; c < m.pw; ++c) {
            const uint8_t v = row[c];
            if (v == 1) {
                p.dark[r] |= (1ULL << c);
                p.check[r] |= (1ULL << c);
                ++total;
            } else if (v == 2) {
                p.light[r] |= (1ULL << c);
                p.check[r] |= (1ULL << c);
                ++total;
            } else if (v != 0) {
                set_error("mark " + std::to_string(m.mark_id) +
                          ": 校样字节只允许 0/1/2，遇到 " + std::to_string(v));
                return false;
            }
            // v == 0：不核对
        }
    }
    p.total_checked = total;
    return total > 0;
}

/* 位平面：每行 words_per_row 个 uint64（末个为守卫零字），横向两侧各 PAD 零列。 */
struct BitPlanes {
    int W = 0, H = 0;
    int packed_cols = 0;
    int words = 0;          // 逻辑字数 = ceil(packed_cols/64)
    int wpr = 0;            // 每行实际步长 = words + 1（守卫字）
    std::vector<uint64_t> dark;   // 1 = 扫描判深
    std::vector<uint64_t> valid;  // 1 = 图内且非失效
};

bool build_planes(const uint8_t* image, const uint8_t* invalid,
                  int W, int H, uint32_t threshold, BitPlanes& bp) {
    bp.W = W;
    bp.H = H;
    bp.packed_cols = W + 2 * kPad;
    bp.words = (bp.packed_cols + 63) / 64;
    bp.wpr = bp.words + 1;
    const size_t words_total = static_cast<size_t>(H) * bp.wpr;
    bp.dark.assign(words_total, 0);
    bp.valid.assign(words_total, 0);

    for (int y = 0; y < H; ++y) {
        const uint8_t* img_row = image + static_cast<size_t>(y) * W;
        const uint8_t* inv_row = invalid ? invalid + static_cast<size_t>(y) * W : nullptr;
        uint64_t* drow = bp.dark.data() + static_cast<size_t>(y) * bp.wpr;
        uint64_t* vrow = bp.valid.data() + static_cast<size_t>(y) * bp.wpr;
        for (int x = 0; x < W; ++x) {
            const int q = x + kPad;  // 打包位坐标
            const uint64_t bit = 1ULL << (q & 63);
            if (static_cast<uint32_t>(img_row[x]) < threshold) {
                drow[q >> 6] |= bit;
            }
            if (inv_row == nullptr || inv_row[x] == 0) {
                vrow[q >> 6] |= bit;
            }
        }
    }
    return true;
}

/* 核对单个色标，填充结果（best 数组由本函数 new，调用方经 rc_free_result_set 释放）。 */
void evaluate_mark(const rc_mark_input& m, const BitPlanes& bp,
                   rc_mark_result& out) {
    out.mark_id = m.mark_id;
    out.status = RC_NO_VALID;
    out.best_count = 0;
    out.best = nullptr;
    out.valid_candidate_count = 0;

    ProofBits p;
    if (!pack_proof(m, p)) {
        // pack_proof 已设置线程局部错误；这里把该标记记为 no_valid 并不再继续。
        // 整批参数在入口已做基础校验，正常不会走到；保留防御路径。
        return;
    }

    const int R = m.radius < 0 ? 0 : m.radius;
    const int T = p.total_checked;
    std::vector<Candidate> cands;
    cands.reserve(static_cast<size_t>((2 * R + 1) * (2 * R + 1)));

    for (int dy = -R; dy <= R; ++dy) {
        const int ry_base = m.y + dy;
        for (int dx = -R; dx <= R; ++dx) {
            const int c0 = m.x + dx;
            int V = 0;
            int M = 0;
            const int bit_base = c0 + kPad;  // 窗口第 0 列在打包平面中的位起点

            for (int r = 0; r < p.ph; ++r) {
                const int ry = ry_base + r;
                if (ry < 0 || ry >= bp.H) continue;  // 整行在图外：无有效像素
                const uint64_t* drow = bp.dark.data() +
                                       static_cast<size_t>(ry) * bp.wpr;
                const uint64_t* vrow = bp.valid.data() +
                                       static_cast<size_t>(ry) * bp.wpr;
                const uint64_t s = extract64(drow, bit_base, bp.wpr);
                const uint64_t v = extract64(vrow, bit_base, bp.wpr);
                const uint64_t ck = p.check[r];
                const uint64_t pd = p.dark[r];
                const uint64_t pl = p.light[r];
                V += popcount64(ck & v);
                // 校样深且扫描深；校样浅且扫描不深（浅）。v 已排除失效/图外。
                M += popcount64(pd & s & v);
                M += popcount64(pl & (~s) & v);
            }

            // 3/4 门槛：4*V >= 3*T
            if (static_cast<int64_t>(4) * V >= static_cast<int64_t>(3) * T) {
                cands.push_back({dx, dy, V, M});
            }
        }
    }

    out.valid_candidate_count = static_cast<int32_t>(cands.size());
    if (cands.empty()) {
        out.status = RC_NO_VALID;
        return;
    }

    // 精确有理比 M/V 找最大；并列全部保留。枚举顺序即 (dy,dx) 字典序。
    size_t best_idx = 0;
    for (size_t i = 1; i < cands.size(); ++i) {
        const Candidate& a = cands[best_idx];
        const Candidate& b = cands[i];
        // 比较 b.M/b.V 与 a.M/a.V
        const int64_t lhs = static_cast<int64_t>(b.matches) * a.valid;
        const int64_t rhs = static_cast<int64_t>(a.matches) * b.valid;
        if (lhs > rhs) best_idx = i;
    }
    const Candidate& winner = cands[best_idx];
    std::vector<Candidate> ties;
    for (const Candidate& c : cands) {
        const int64_t lhs = static_cast<int64_t>(c.matches) * winner.valid;
        const int64_t rhs = static_cast<int64_t>(winner.matches) * c.valid;
        if (lhs == rhs) ties.push_back(c);
    }

    out.best_count = static_cast<int32_t>(ties.size());
    rc_candidate* arr = new rc_candidate[ties.size()];
    for (size_t i = 0; i < ties.size(); ++i) {
        arr[i].dx = ties[i].dx;
        arr[i].dy = ties[i].dy;
        arr[i].valid = ties[i].valid;
        arr[i].matches = ties[i].matches;
        arr[i].total_checked = T;
        arr[i].ratio = ties[i].valid > 0
                           ? static_cast<double>(ties[i].matches) /
                                 static_cast<double>(ties[i].valid)
                           : 0.0;
    }
    out.best = arr;
    out.status = ties.size() == 1 ? RC_UNIQUE : RC_AMBIGUOUS;
}

int resolve_threads(int n_marks) {
    int n = g_threads.load();
    if (n <= 0) {
        unsigned hc = std::thread::hardware_concurrency();
        n = hc == 0 ? 1 : static_cast<int>(hc);
        n = std::min(n, kMaxThreads);
    }
    return std::max(1, std::min(n, n_marks));
}

}  // namespace

extern "C" RC_API int rc_check_plate(const uint8_t* image,
                                      int32_t img_w, int32_t img_h,
                                      const uint8_t* invalid,
                                      uint32_t threshold,
                                      const rc_mark_input* marks, int32_t n_marks,
                                      rc_result_set** out) {
    if (out == nullptr) {
        set_error("out 为空指针");
        return -1;
    }
    *out = nullptr;
    if (image == nullptr || img_w <= 0 || img_h <= 0) {
        set_error("image 为空或尺寸非法");
        return -2;
    }
    if (marks == nullptr || n_marks <= 0) {
        set_error("marks 为空或 n_marks<=0");
        return -3;
    }
    for (int i = 0; i < n_marks; ++i) {
        const rc_mark_input& m = marks[i];
        if (m.proof == nullptr || m.pw <= 0 || m.ph <= 0 || m.radius < 0) {
            set_error("marks[" + std::to_string(i) + "] 字段非法");
            return -4;
        }
        if (m.pw > 64) {
            set_error("marks[" + std::to_string(i) +
                      "] 校样宽度超过 64（当前版本按行打包为 uint64）");
            return -5;
        }
        int checked = 0;
        for (int r = 0; r < m.ph; ++r) {
            const uint8_t* prow = m.proof + static_cast<size_t>(r) * m.pw;
            for (int c = 0; c < m.pw; ++c) {
                const uint8_t v = prow[c];
                if (v == 1 || v == 2) {
                    ++checked;
                } else if (v != 0) {
                    set_error("marks[" + std::to_string(i) +
                              "] 校样字节只允许 0/1/2，遇到 " + std::to_string(v));
                    return -6;
                }
            }
        }
        if (checked == 0) {
            set_error("marks[" + std::to_string(i) + "] 校样没有待核对像素");
            return -7;
        }
    }

    BitPlanes bp;
    build_planes(image, invalid, img_w, img_h, threshold, bp);

    rc_result_set* rs = new rc_result_set;
    rs->count = n_marks;
    rs->marks = new rc_mark_result[n_marks]();

    const int nth = resolve_threads(n_marks);
    if (nth == 1) {
        for (int i = 0; i < n_marks; ++i) {
            evaluate_mark(marks[i], bp, rs->marks[i]);
        }
    } else {
        std::vector<std::thread> workers;
        workers.reserve(nth - 1);
        const int chunk = (n_marks + nth - 1) / nth;
        auto run_range = [&](int lo, int hi) {
            for (int i = lo; i < hi; ++i) {
                evaluate_mark(marks[i], bp, rs->marks[i]);
            }
        };
        for (int t = 1; t < nth; ++t) {
            int lo = t * chunk;
            int hi = std::min(n_marks, lo + chunk);
            if (lo >= n_marks) break;
            workers.emplace_back(run_range, lo, hi);
        }
        run_range(0, std::min(n_marks, chunk));  // 主线程处理第一块
        for (auto& th : workers) th.join();
    }

    *out = rs;
    return 0;
}

extern "C" RC_API void rc_free_result_set(rc_result_set* rs) {
    if (rs == nullptr) return;
    if (rs->marks != nullptr) {
        for (int i = 0; i < rs->count; ++i) {
            delete[] rs->marks[i].best;
        }
        delete[] rs->marks;
    }
    delete rs;
}

extern "C" RC_API void rc_set_threads(int32_t n) { g_threads.store(n); }

extern "C" RC_API int32_t rc_get_threads(void) { return g_threads.load(); }

extern "C" RC_API const char* rc_version(void) { return "regcheck 1.0.0"; }

extern "C" RC_API const char* rc_last_error(void) {
    return g_last_error.c_str();
}
