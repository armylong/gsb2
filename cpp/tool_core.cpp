// toolscan — C++17 implementation of the mixed-tool moving-point scan.
// See tool_core.h for the full contract.  The hot loop is allocation-free:
// every result row is written into caller-provided arrays and all descriptor
// tables are read-only for the duration of the call.

#include "tool_core.h"

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <thread>
#include <vector>

namespace {

constexpr int64_t kNoCoord = -1;

// Widen a raw height-map element to int64 without ever interpreting an
// unsigned value as negative.
template <class H>
inline int64_t read_height(const void *base, int64_t i) {
    return static_cast<int64_t>(static_cast<const H *>(base)[i]);
}

using HeightReader = int64_t (*)(const void *, int64_t);

HeightReader make_reader(int dtype) {
    switch (dtype) {
        case TOOLSCAN_DTYPE_INT8:   return &read_height<int8_t>;
        case TOOLSCAN_DTYPE_INT16:  return &read_height<int16_t>;
        case TOOLSCAN_DTYPE_INT32:  return &read_height<int32_t>;
        case TOOLSCAN_DTYPE_INT64:  return &read_height<int64_t>;
        case TOOLSCAN_DTYPE_UINT8:  return &read_height<uint8_t>;
        case TOOLSCAN_DTYPE_UINT16: return &read_height<uint16_t>;
        case TOOLSCAN_DTYPE_UINT32: return &read_height<uint32_t>;
        default:                    return nullptr;
    }
}

struct CallArgs {
    const void *heights;
    HeightReader read_h;
    int64_t n;
    const uint8_t *valid;
    const int32_t *tool_width;
    const int64_t *tool_start;
    const int32_t *tool_prof;
    int32_t k_tools;
    const int32_t *q_tool;
    const int64_t *q_pos;
    int64_t q;
    int orientation;
    int64_t *out_safety;
    int64_t *out_point;
    int64_t *out_grid;
    int32_t *out_offset;
    int32_t *out_tie_cnt;
    uint8_t *out_tie;
    uint8_t *out_status;
};

// Process one query.  Pure function of the read-only inputs; writes exactly
// one row of every output array.
inline void process_query(const CallArgs &a, int64_t qi) {
    const int32_t tid = a.q_tool[qi];
    const int64_t p = a.q_pos[qi];
    const int32_t w = a.tool_width[tid];
    const int64_t tbase = a.tool_start[tid];
    const int32_t *t = a.tool_prof + tbase;

    // Best candidate state.  key is 128-bit so the subtraction of two full
    // int64 records cannot wrap and corrupt the comparison.
    __int128 best_key = 0;
    bool have = false;
    int64_t best_z = kNoCoord;
    int64_t best_i = kNoCoord;
    int32_t best_k = -1;
    int32_t tie_cnt = 0;

    for (int32_t k = 0; k < w; ++k) {
        // Physical grid coordinate of this profile offset.  Compute in 128
        // bits so an extreme move coordinate cannot overflow the index math.
        const __int128 z128 = static_cast<__int128>(p) + static_cast<__int128>(k);
        if (z128 < 0 || z128 >= static_cast<__int128>(a.n)) {
            continue;  // footprint offset outside the map span
        }
        const int64_t z = static_cast<int64_t>(z128);
        const int64_t i = (a.orientation == TOOLSCAN_ORIENT_REVERSE)
                              ? (a.n - 1 - z)
                              : z;
        if (a.valid != nullptr && a.valid[i] == 0) {
            continue;  // irregular missing station: never read its height
        }

        const int64_t hv = a.read_h(a.heights, i);
        const int64_t tv = static_cast<int64_t>(t[k]);  // profile is int32
        const __int128 key = static_cast<__int128>(hv) - static_cast<__int128>(tv);

        if (!have || key > best_key) {
            have = true;
            best_key = key;
            best_z = z;
            best_i = i;
            best_k = k;
            tie_cnt = 1;
        } else if (key == best_key) {
            ++tie_cnt;
            // Canonical representative: leftmost physical coordinate among
            // all equal-best candidates.  k ascends with z, so the first
            // max is already leftmost; the explicit comparison keeps the
            // rule visible and robust.
            if (z < best_z) {
                best_z = z;
                best_i = i;
                best_k = k;
            }
        }
    }

    if (!have) {
        a.out_status[qi] = static_cast<uint8_t>(TOOLSCAN_STATUS_EMPTY);
        a.out_safety[qi] = 0;
        a.out_point[qi] = kNoCoord;
        a.out_grid[qi] = kNoCoord;
        a.out_offset[qi] = -1;
        a.out_tie_cnt[qi] = 0;
        a.out_tie[qi] = 0;
        return;
    }

    // Signed clearance = T[k*] - H[i*] = -best_key.  For the supported
    // signed-32-bit height domain this is exactly representable in int64.
    const __int128 safety128 = -best_key;
    int64_t safety;
    if (safety128 >= static_cast<__int128>(INT64_MIN) &&
        safety128 <= static_cast<__int128>(INT64_MAX)) {
        safety = static_cast<int64_t>(safety128);
    } else {
        // Outside the documented exact-output domain (int64-wide records at
        // extreme values).  Selection above remains exact; saturate the
        // reported clearance instead of emitting an implementation-defined
        // wrapped value.
        safety = (safety128 > 0) ? INT64_MAX : INT64_MIN;
    }

    a.out_status[qi] = static_cast<uint8_t>(TOOLSCAN_STATUS_OK);
    a.out_safety[qi] = safety;
    a.out_point[qi] = best_i;
    a.out_grid[qi] = best_z;
    a.out_offset[qi] = best_k;
    a.out_tie_cnt[qi] = tie_cnt;
    a.out_tie[qi] = (tie_cnt >= 2) ? 1u : 0u;
}

void run_serial(const CallArgs &a) {
    for (int64_t qi = 0; qi < a.q; ++qi) {
        process_query(a, qi);
    }
}

void run_parallel(const CallArgs &a, int nthreads) {
    constexpr int64_t kChunk = 64;
    std::atomic<int64_t> cursor{0};
    std::vector<std::thread> workers;
    workers.reserve(static_cast<size_t>(nthreads));
    for (int w = 0; w < nthreads; ++w) {
        workers.emplace_back([&]() {
            for (;;) {
                const int64_t base = cursor.fetch_add(kChunk,
                                                      std::memory_order_relaxed);
                if (base >= a.q) {
                    break;
                }
                const int64_t end = std::min(a.q, base + kChunk);
                for (int64_t qi = base; qi < end; ++qi) {
                    process_query(a, qi);
                }
            }
        });
    }
    for (auto &th : workers) {
        th.join();
    }
}

int g_last_threads = 1;

}  // namespace

extern "C" const char *toolscan_version(void) {
    return "1.0.0";
}

extern "C" int toolscan_last_threads(void) {
    return g_last_threads;
}

extern "C" int toolscan_scan(const void *heights, int h_dtype, int64_t n,
                            const uint8_t *valid,
                            const int32_t *tool_width, const int64_t *tool_start,
                            const int32_t *tool_prof, int32_t k_tools,
                            int64_t prof_len,
                            const int32_t *q_tool, const int64_t *q_pos,
                            int64_t q, int orientation, int threads,
                            int64_t *out_safety, int64_t *out_point,
                            int64_t *out_grid, int32_t *out_offset,
                            int32_t *out_tie_cnt, uint8_t *out_tie,
                            uint8_t *out_status) {
    if (n < 0 || q < 0 || k_tools < 0 || prof_len < 0) {
        return TOOLSCAN_ERR_ARG;
    }
    if (orientation != TOOLSCAN_ORIENT_FORWARD &&
        orientation != TOOLSCAN_ORIENT_REVERSE) {
        return TOOLSCAN_ERR_ARG;
    }
    const HeightReader reader = make_reader(h_dtype);
    if (reader == nullptr) {
        return TOOLSCAN_ERR_ARG;
    }
    if (q > 0) {
        if (heights == nullptr || tool_width == nullptr ||
            tool_start == nullptr || tool_prof == nullptr ||
            q_tool == nullptr || q_pos == nullptr ||
            out_safety == nullptr || out_point == nullptr ||
            out_grid == nullptr || out_offset == nullptr ||
            out_tie_cnt == nullptr || out_tie == nullptr ||
            out_status == nullptr) {
            return TOOLSCAN_ERR_ARG;
        }
    }
    if (k_tools > 0) {
        if (tool_width == nullptr || tool_start == nullptr ||
            tool_prof == nullptr) {
            return TOOLSCAN_ERR_ARG;
        }
        int64_t expected_len = 0;
        for (int32_t t = 0; t < k_tools; ++t) {
            const int32_t w = tool_width[t];
            if (w <= 0) {
                return TOOLSCAN_ERR_ARG;
            }
            const int64_t st = tool_start[t];
            if (st < 0 || st > prof_len ||
                st + static_cast<int64_t>(w) > prof_len) {
                return TOOLSCAN_ERR_ARG;
            }
            if (st != expected_len) {
                // The Python packer uses dense, ordered starts; a gap or
                // overlap means the descriptor table is inconsistent.
                return TOOLSCAN_ERR_ARG;
            }
            expected_len = st + static_cast<int64_t>(w);
        }
        if (expected_len != prof_len) {
            return TOOLSCAN_ERR_ARG;
        }
    }
    for (int64_t qi = 0; qi < q; ++qi) {
        const int32_t tid = q_tool[qi];
        if (tid < 0 || tid >= k_tools) {
            return TOOLSCAN_ERR_ARG;
        }
    }
    if (q == 0) {
        g_last_threads = 1;
        return TOOLSCAN_OK;
    }

    CallArgs a{heights, reader, n, valid, tool_width, tool_start, tool_prof,
               k_tools, q_tool, q_pos, q, orientation, out_safety, out_point,
               out_grid, out_offset, out_tie_cnt, out_tie, out_status};

    unsigned hw = std::thread::hardware_concurrency();
    int nthreads = (threads <= 0) ? static_cast<int>(hw == 0 ? 1u : hw)
                                  : threads;
    if (nthreads < 1) {
        nthreads = 1;
    }
    if (nthreads > q) {
        nthreads = static_cast<int>(q);
    }
    // Small batches pay more for thread creation than they save; the single
    // position / unit-call path always goes through the same serial kernel.
    if (nthreads == 1 || q < 256) {
        g_last_threads = 1;
        run_serial(a);
    } else {
        g_last_threads = nthreads;
        run_parallel(a, nthreads);
    }
    return TOOLSCAN_OK;
}
