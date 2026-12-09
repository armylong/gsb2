// C++ 内核原生 ASan/UBSan 模糊与不变量测试。
//
// 直接 #include 真实的 src/core.cpp(其 Python 绑定部分不被调用, 但随 TU 编译),
// 在进程内构造 sw::EngineState 并驱动 intern_group/handle_event, 覆盖:
//   * 数百万随机事件 + 随机配置(W/K/分位数/阈值/分组数/键元数);
//   * 空输入、单点、全重复时间戳、微乱序、空洞、极端尖峰、超大值;
//   * 反复创建/销毁 EngineState(配合 ASan 查泄漏/越界/UAF);
//   * 用 harness 内的朴素参考模型逐条核对窗口计数/求和/告警序列。
//
// 构建/运行: bash scripts/build_cpp_fuzz.sh
// 退出码非 0 表示断言失败或 sanitizer 报告。

#include "../src/core.cpp"

#include <cassert>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <random>
#include <string>
#include <vector>

using namespace sw;

namespace {

// 朴素参考模型: 每个分组一个 deque, 完全照口径规则推进。
struct RefGroup {
    std::deque<std::pair<double, double>> win;  // (ts, v)
    double wm = -INFINITY;
    long long n = 0;
    double sum = 0.0;
    int streak = 0;
    bool has_low = false, has_high = false;
    double low = 0.0, high = 0.0;
};

struct RefAlert {
    long long index;
    std::vector<std::string> keys;
    double ts, value, threshold;
    int side, streak;
};

struct RefModel {
    double W = 60.0;
    int K = 3;
    bool g_has_low = false, g_has_high = false;
    double g_low = 0, g_high = 0;
    const std::unordered_map<std::vector<std::string>, Limit, KeyHash, KeyEq>* limits = nullptr;
    std::vector<std::vector<std::string>> keys;
    std::unordered_map<std::vector<std::string>, int, KeyHash, KeyEq> gid_map;
    std::vector<RefGroup> groups;
    std::vector<RefAlert> alerts;
    long long count = 0;

    int gid_of(const std::vector<std::string>& k) {
        auto it = gid_map.find(k);
        if (it != gid_map.end()) return it->second;
        int gid = static_cast<int>(keys.size());
        keys.push_back(k);
        RefGroup g;
        g.has_low = g_has_low; g.has_high = g_has_high;
        g.low = g_low; g.high = g_high;
        if (limits != nullptr) {
            auto lit = limits->find(k);
            if (lit != limits->end()) {
                g.has_low = lit->second.has_low;
                g.has_high = lit->second.has_high;
                g.low = lit->second.low;
                g.high = lit->second.high;
            }
        }
        groups.push_back(std::move(g));
        gid_map.emplace(k, gid);
        return gid;
    }

    void feed(const std::vector<std::string>& k, double ts, double v) {
        int gid = gid_of(k);
        RefGroup& g = groups[gid];
        if (std::isinf(g.wm)) g.wm = ts;
        else if (ts > g.wm) g.wm = ts;
        double cut = g.wm - W;
        while (!g.win.empty() && g.win.front().first < cut) {
            auto old = g.win.front(); g.win.pop_front();
            --g.n; g.sum -= old.second;
        }
        g.win.push_back({ts, v});
        ++g.n; g.sum += v;
        bool breach = false; int side = 0; double thr = 0;
        if (g.has_high && v > g.high) { breach = true; side = 1; thr = g.high; }
        else if (g.has_low && v < g.low) { breach = true; side = -1; thr = g.low; }
        if (breach) {
            ++g.streak;
            if (g.streak == K)
                alerts.push_back({count, k, ts, v, thr, side, g.streak});
        } else g.streak = 0;
        ++count;
    }
};

static std::string make_key_part(std::mt19937_64& rng) {
    static const char* pool[] = {"dev-0", "dev-1", "dev-7", "motor", "pump",
                                 "temp", "vib", "press", "a", "b"};
    if (rng() % 100 < 88) {
        return std::string(pool[rng() % (sizeof(pool) / sizeof(pool[0]))]);
    }
    return "k" + std::to_string(rng() % 200);  // 有界新键, 控制分组规模
}

static void fail(const char* msg) {
    std::fprintf(stderr, "[cpp-fuzz] INVARIANT FAILURE: %s\n", msg);
    std::fflush(stderr);
    std::abort();
}

static void check_state_invariants(const EngineState& st, const RefModel& ref) {
    if (st.groups.size() != ref.groups.size())
        fail(("group count mismatch st=" + std::to_string(st.groups.size()) +
              " ref=" + std::to_string(ref.groups.size())).c_str());
    if (st.alerts.size() != ref.alerts.size()) {
        std::string msg = "alert count mismatch st=" + std::to_string(st.alerts.size()) +
                          " ref=" + std::to_string(ref.alerts.size());
        std::fprintf(stderr, "[cpp-fuzz] %s\n  first st alerts:\n", msg.c_str());
        for (size_t i = 0; i < std::min<size_t>(5, st.alerts.size()); ++i) {
            const AlertRec& a = st.alerts[i];
            std::fprintf(stderr, "    st[%zu] idx=%lld side=%d streak=%d ts=%.17g v=%.17g\n",
                         i, a.index, a.side, a.streak, a.ts, a.value);
        }
        std::fprintf(stderr, "  first ref alerts:\n");
        for (size_t i = 0; i < std::min<size_t>(5, ref.alerts.size()); ++i) {
            const RefAlert& a = ref.alerts[i];
            std::fprintf(stderr, "    ref[%zu] idx=%lld side=%d streak=%d ts=%.17g v=%.17g\n",
                         i, a.index, a.side, a.streak, a.ts, a.value);
        }
        std::abort();
    }
    for (size_t i = 0; i < st.groups.size(); ++i) {
        const Group& g = st.groups[i];
        const RefGroup& rg = ref.groups[i];
        if (g.n != static_cast<long long>(g.win.size())) fail("n != win.size()");
        if (g.n != rg.n)
            fail(("group " + std::to_string(i) + " n mismatch " +
                  std::to_string(g.n) + " vs " + std::to_string(rg.n)).c_str());
        if (std::memcmp(&g.sum, &rg.sum, sizeof(double)) != 0)
            fail(("group " + std::to_string(i) + " sum bit mismatch").c_str());
        if (g.win.size() != rg.win.size())
            fail(("group " + std::to_string(i) + " win size mismatch").c_str());
        auto it1 = g.win.begin();
        auto it2 = rg.win.begin();
        for (; it1 != g.win.end(); ++it1, ++it2) {
            if (std::memcmp(&it1->ts, &it2->first, sizeof(double)) != 0 ||
                std::memcmp(&it1->v, &it2->second, sizeof(double)) != 0)
                fail(("group " + std::to_string(i) + " entry sequence mismatch").c_str());
        }
    }
    for (size_t i = 0; i < st.alerts.size(); ++i) {
        const AlertRec& a = st.alerts[i];
        const RefAlert& b = ref.alerts[i];
        if (a.index != b.index || a.keys != b.keys || a.side != b.side ||
            a.streak != b.streak ||
            std::memcmp(&a.ts, &b.ts, sizeof(double)) != 0 ||
            std::memcmp(&a.value, &b.value, sizeof(double)) != 0 ||
            std::memcmp(&a.threshold, &b.threshold, sizeof(double)) != 0) {
            std::fprintf(stderr,
                         "[cpp-fuzz] alert[%zu] mismatch:\n"
                         "  st  idx=%lld keys=%s side=%d streak=%d ts=%.17g v=%.17g thr=%.17g\n"
                         "  ref idx=%lld keys=%s side=%d streak=%d ts=%.17g v=%.17g thr=%.17g\n",
                         i, a.index,
                         std::string([&]{ std::string s; for (auto& p : a.keys) { s += p; s += '|'; } return s; }()).c_str(),
                         a.side, a.streak, a.ts, a.value, a.threshold,
                         b.index,
                         std::string([&]{ std::string s; for (auto& p : b.keys) { s += p; s += '|'; } return s; }()).c_str(),
                         b.side, b.streak, b.ts, b.value, b.threshold);
            std::abort();
        }
    }
}

static void run_scenario(uint64_t seed, long long events, bool adversarial) {
    std::mt19937_64 rng(seed);
    EngineState st;
    RefModel ref;

    st.window_sec = 0.2 + (rng() % 2000) / 10.0;   // 0.2 .. 200.1
    ref.W = st.window_sec;
    st.consecutive = 1 + rng() % 6;
    ref.K = st.consecutive;
    st.quantiles = {0.0, 0.1, 0.5, 0.9, 0.99, 1.0};

    bool use_global_limits = (rng() % 2) == 0;
    if (use_global_limits) {
        st.g_has_high = ref.g_has_high = true;
        st.g_high = ref.g_high = -50.0 + (rng() % 200);   // 随机高阈值
        st.g_has_low = ref.g_has_low = (rng() % 2 == 0);
        st.g_low = ref.g_low = st.g_high - 100.0 - (rng() % 50);
    }
    // 少量分组级阈值覆盖
    if (rng() % 3 == 0) {
        for (int gi = 0; gi < 6; ++gi) {
            std::vector<std::string> k = {make_key_part(rng), make_key_part(rng)};
            Limit lim;
            lim.has_high = true; lim.high = 20.0 + (rng() % 40);
            st.limits.emplace(k, lim);
        }
        ref.limits = &st.limits;
    }

    const int key_arity_max = adversarial ? 4 : 2;
    double t = 0.0;
    for (long long i = 0; i < events; ++i) {
        int arity = 1 + rng() % key_arity_max;
        std::vector<std::string> k;
        for (int a = 0; a < arity; ++a) k.push_back(make_key_part(rng));

        // 时间戳推进:  mostly 单调小步, 偶尔微乱序 / 空洞 / 全重复
        int mode = rng() % 100;
        if (adversarial && mode < 15) {
            t += (rng() % 100) / 1000.0;                 // 小步前进
        } else if (mode < 30) {
            t += (rng() % 200 - 100) / 1000.0;            // 微幅乱序(可负)
        } else if (mode < 40) {
            t += 1.0 + (rng() % 50) / 10.0;               // 窗口空洞
        } else if (mode < 48) {
            // 全重复时间戳: 不推进
        } else {
            t += (rng() % 10) / 1000.0;
        }
        double ts = t;

        double v;
        int vmode = rng() % 100;
        if (adversarial && vmode < 5) {
            v = (rng() % 2 == 0) ? 1e15 : -1e15;          // 极端尖峰
        } else if (vmode < 12) {
            v = 1e8 + (rng() % 1000) / 100.0;             // 大常数偏移
        } else if (vmode < 20) {
            v = (double)(rng() % 2000 - 1000);            // 整数重复值
        } else {
            v = -100.0 + (rng() % 4000) / 10.0;           // -100 .. 300
        }

        int gid = intern_group(&st, k);
        handle_event(&st, gid, st.event_count, ts, v);
        ++st.event_count;
        ref.feed(k, ts, v);

        if (i % 200000 == 0) check_state_invariants(st, ref);
    }
    check_state_invariants(st, ref);

    // 分位数函数性质: 对任意有序序列, q=0/q=1 端点与单调性
    std::vector<double> vals;
    for (double x = 0; x < 1000; ++x) vals.push_back(x * 0.5);
    std::sort(vals.begin(), vals.end());
    double prev = -1e300;
    for (double q : {0.0, 0.1, 0.5, 0.9, 0.99, 1.0}) {
        double qv = quantile_linear(vals, q);
        assert(qv >= prev - 1e-9);
        assert(qv >= vals.front() - 1e-9 && qv <= vals.back() + 1e-9);
        prev = qv;
    }
    // EngineState 析构(含 key_py 为 nullptr 的 C++ 路径)在作用域结束时进行,
    // ASan 会检查容器/deque 释放。
}

}  // namespace

int main(int argc, char** argv) {
    long long total_events = 1'000'000;
    int scenarios = 4;
    bool adversarial = true;
    if (argc > 1) total_events = std::atoll(argv[1]);
    if (argc > 2) scenarios = std::atoi(argv[2]);

    std::printf("[cpp-fuzz] %d scenarios, %lld events/scenario, adversarial=%d\n",
                scenarios, total_events, adversarial);
    for (int s = 0; s < scenarios; ++s) {
        uint64_t seed = 0x49698ULL + (uint64_t)s * 1000003ULL;
        run_scenario(seed, total_events, adversarial);
        std::printf("[cpp-fuzz] scenario %d OK\n", s);
    }

    // 边界: 空状态 / 单点 / 全重复
    {
        EngineState st;
        RefModel ref;
        check_state_invariants(st, ref);  // 空
        std::vector<std::string> k = {"only", "key"};
        int gid = intern_group(&st, k);
        handle_event(&st, gid, 0, 0.0, 42.0);
        ++st.event_count;
        ref.feed(k, 0.0, 42.0);
        check_state_invariants(st, ref);
        assert(st.groups[0].n == 1);
        assert(quantile_linear(std::vector<double>{42.0}, 0.99) == 42.0);
    }

    std::printf("[cpp-fuzz] ALL NATIVE FUZZ CHECKS PASSED\n");
    return 0;
}
