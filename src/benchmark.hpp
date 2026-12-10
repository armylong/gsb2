// 性能与精度实测：一百万条输入、滚动窗口、内存上限、误差统计。
#pragma once

#include <cstddef>

namespace windstat {

struct BenchConfig {
    long n_records = 1'000'000;
    std::size_t window_capacity = 200'000;
    long report_every = 100'000;
    bool check_each_report = false;  // 对每个滚动报告做原始读数重算复核
};

// 0 = 全部通过。会把实测精度、耗时、内存增量打印到标准输出。
int run_benchmark(const BenchConfig& cfg);

}  // namespace windstat
