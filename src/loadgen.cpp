// loadgen: 生成可复现的大样本命令流（默认 200 万在册 + 2 万笔单稿更正）。
//
// usage:
//   loadgen [--submissions N] [--corrections K] [--seed S]
//           [--batched B] [--output FILE]
//
// 默认输出单稿更正流：每条 PUT 后紧跟一条 REPORT，对应规格里的
// “每笔更正之后都能取到报表”。
// --batched B 改为每 B 条修订单一个 BEGIN/COMMIT 批次，批次内各条报表
// 仍反映上一批状态，用于验证“更正未收齐时可查上一批完整结果”和送达
// 顺序无关性（配合 check_small.py --shuffle-seed 做乱序对照）。

#include <cerrno>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

using u16 = uint16_t;
using u32 = uint32_t;
using u64 = uint64_t;

static u64 rng_state;
static u64 next_rand() {
    u64 x = rng_state;
    x += 0x9e3779b97f4a7c15ULL;
    x = (x ^ (x >> 30)) * 0xbf58476d1ce4e5b9ULL;
    x = (x ^ (x >> 27)) * 0x94d049bb133111ebULL;
    rng_state = x;
    return x ^ (x >> 31);
}
static u32 rand_range(u32 n) { return u32(next_rand() % n); }

int main(int argc, char** argv) {
    u64 N = 2'000'000;
    u64 K = 20'000;
    u64 seed = 50141;
    u32 batch = 0;
    const char* outpath = nullptr;

    for (int i = 1; i < argc; ++i) {
        auto need = [&](const char* flag) -> const char* {
            if (i + 1 >= argc) {
                std::fprintf(stderr, "%s needs a value\n", flag);
                std::exit(2);
            }
            return argv[++i];
        };
        std::string a = argv[i];
        if (a == "--submissions") N = std::strtoull(need("--submissions"), nullptr, 10);
        else if (a == "--corrections") K = std::strtoull(need("--corrections"), nullptr, 10);
        else if (a == "--seed") seed = std::strtoull(need("--seed"), nullptr, 10);
        else if (a == "--batched") batch = u32(std::strtoul(need("--batched"), nullptr, 10));
        else if (a == "--output") outpath = need("--output");
        else {
            std::fprintf(stderr, "unknown argument: %s\n", a.c_str());
            return 2;
        }
    }
    rng_state = seed;

    FILE* out = stdout;
    if (outpath) {
        out = std::fopen(outpath, "wb");
        if (!out) {
            std::fprintf(stderr, "cannot open %s: %s\n", outpath, std::strerror(errno));
            return 2;
        }
    }

    std::fprintf(out, "# loadgen N=%llu K=%llu seed=%llu batched=%u\n",
                 (unsigned long long)N, (unsigned long long)K,
                 (unsigned long long)seed, batch);
    std::fprintf(out, "RESERVE %llu\n", (unsigned long long)N);

    auto emit_score = [&](u16& l, u16& r) {
        // 约 5% 的初始记录只收齐一边
        bool miss_l = next_rand() % 20 == 0;
        bool miss_r = next_rand() % 20 == 0;
        l = miss_l ? u16(0xFFFF) : u16(rand_range(4096));
        r = miss_r ? u16(0xFFFF) : u16(rand_range(4096));
    };

    std::vector<u32> rev(N, 1);
    for (u64 id = 0; id < N; ++id) {
        u16 l, r;
        emit_score(l, r);
        std::fprintf(out, "PUT %llu 1 %s %s\n", (unsigned long long)id,
                     l == 0xFFFF ? "." : std::to_string(l).c_str(),
                     r == 0xFFFF ? "." : std::to_string(r).c_str());
    }
    std::fprintf(out, "MARK\n");  // 初始装载不纳入更正阶段的延迟统计
    std::fprintf(out, "REPORT\n");

    auto emit_correction = [&](u64 idx) {
        u64 id = next_rand() % N;
        u32 r2 = ++rev[id];
        // 更正里约 10% 把某一边改回缺失，覆盖“改回缺失”路径
        bool miss_l = next_rand() % 10 == 0;
        bool miss_r = next_rand() % 10 == 0;
        u16 l = miss_l ? u16(0xFFFF) : u16(rand_range(4096));
        u16 r = miss_r ? u16(0xFFFF) : u16(rand_range(4096));
        std::fprintf(out, "PUT %llu %u %s %s\n", (unsigned long long)id, r2,
                     l == 0xFFFF ? "." : std::to_string(l).c_str(),
                     r == 0xFFFF ? "." : std::to_string(r).c_str());
        (void)idx;
    };

    if (batch == 0) {
        for (u64 k = 0; k < K; ++k) {
            emit_correction(k);
            std::fprintf(out, "REPORT\n");
        }
    } else {
        u64 done = 0;
        while (done < K) {
            u32 b = batch;
            if (u64(b) > K - done) b = u32(K - done);
            std::fprintf(out, "BEGIN\n");
            for (u32 j = 0; j < b; ++j) {
                emit_correction(done + j);
                std::fprintf(out, "REPORT\n");  // 批内报表：上一批状态
            }
            std::fprintf(out, "COMMIT\n");
            std::fprintf(out, "REPORT\n");      // 批后报表：本批全部影响
            done += b;
        }
    }

    std::fprintf(out, "SELFCHECK\n");
    std::fprintf(out, "METRICS\n");
    std::fflush(out);
    if (out != stdout) std::fclose(out);
    return 0;
}
