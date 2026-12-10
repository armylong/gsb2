#pragma once
// 极简测试框架：注册式用例 + 断言，失败打印坐标并统计。
#include <cstdio>
#include <cstdlib>
#include <functional>
#include <string>
#include <vector>

namespace tst {

struct Case {
    std::string name;
    std::function<void()> fn;
};

inline std::vector<Case>& registry() {
    static std::vector<Case> r;
    return r;
}

struct Registrar {
    Registrar(const std::string& name, std::function<void()> fn) {
        registry().push_back({name, std::move(fn)});
    }
};

inline int& failures() {
    static int f = 0;
    return f;
}

inline void fail(const char* expr, const char* file, int line, const std::string& extra) {
    ++failures();
    std::fprintf(stderr, "  FAIL %s:%d: %s%s%s\n", file, line, expr,
                 extra.empty() ? "" : " — ", extra.c_str());
}

} // namespace tst

#define TEST_CASE(name)                                                          \
    static void name();                                                          \
    static tst::Registrar reg_##name(#name, name);                               \
    static void name()

#define CHECK(cond)                                                               \
    do {                                                                          \
        if (!(cond)) tst::fail(#cond, __FILE__, __LINE__, "");                   \
    } while (0)

#define CHECK_MSG(cond, msg)                                                      \
    do {                                                                          \
        if (!(cond)) tst::fail(#cond, __FILE__, __LINE__, (msg));                \
    } while (0)

#define CHECK_EQ(a, b)                                                            \
    do {                                                                          \
        auto va_ = (a);                                                           \
        auto vb_ = (b);                                                           \
        if (!(va_ == vb_))                                                        \
            tst::fail(#a " == " #b, __FILE__, __LINE__,                          \
                      std::to_string(static_cast<long long>(va_)) + " vs " +        \
                          std::to_string(static_cast<long long>(vb_)));              \
    } while (0)
