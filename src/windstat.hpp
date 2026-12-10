// 风向圆周统计核心：矢量合成、补偿求和累加器、可增删的滚动窗口。
#pragma once

#include <cstdint>
#include <vector>

namespace windstat {

enum class Kind { Valid, Missing, Undefined };

enum class Unit { Deg, Rad, Grad, Turn };

Unit parse_unit(const std::string& s);
const char* unit_name(Unit u);

// 统一折算为角度制（度，[0,360) 之外也允许，后续再归一化）。
double to_degrees(double v, Unit u);

// 归一化到 [0,360)。
double wrap360(double deg);

// 两个方向之间的圆周夹角（度，[0,180]）。
double circular_distance_deg(double a, double b);

constexpr double kDefaultRelTol = 1e-12;

// 一个时段（或一个窗口）的汇总结果。
struct Stats {
    long n_valid = 0;
    long n_missing = 0;
    long n_undefined = 0;

    double weight_sum = 0.0;  // Σw
    double s = 0.0;           // Σw·sinθ
    double c = 0.0;           // Σw·cosθ

    long total() const { return n_valid + n_missing + n_undefined; }
    double resultant() const;           // sqrt(s²+c²)
    double concentration() const;       // R = resultant / Σw，无有效权重时为 0

    bool direction_defined(double rel_tol = kDefaultRelTol) const;
    double direction_deg(double rel_tol = kDefaultRelTol) const; // 无方向时返回 NaN
};

// 状态标签：OK / UNDEFINED / MISSING / EMPTY
const char* state_label(const Stats& st, double rel_tol = kDefaultRelTol);

// 补偿求和（Neumaier）累加器：合并分段、打乱顺序时结果稳定。
class CircAcc {
public:
    void add_valid(double angle_deg, double weight);
    void add(Kind kind);  // 缺测 / 无法定向，只计数
    void merge(const CircAcc& other);
    Stats snapshot() const;
    long total() const { return n_valid_ + n_missing_ + n_undefined_; }

private:
    static void neumaier(double& sum, double& corr, double x);

    double w_sum_ = 0, w_corr_ = 0;
    double s_sum_ = 0, s_corr_ = 0;
    double c_sum_ = 0, c_corr_ = 0;
    long n_valid_ = 0, n_missing_ = 0, n_undefined_ = 0;
};

// 固定容量滚动窗口：新记录进入、最旧记录移出，内存与窗口容量成正比。
// 每条记录 16 字节（两个 double），缺测/无法定向用负权重哨兵表示。
class RollingWindow {
public:
    explicit RollingWindow(std::size_t capacity);

    void push_valid(double angle_deg, double weight);
    void push(Kind kind);

    Stats stats() const;          // 由运行中的增量和给出
    Stats recompute() const;      // 用窗口内原始读数重新统计（复核用）

    // long double 参考重算，用于精度实测。
    void recompute_long_double(long double& W, long double& S,
                               long double& C) const;

    std::size_t size() const { return size_; }
    std::size_t capacity() const { return cap_; }

private:
    struct Entry {
        double angle_deg;
        double weight;  // >0 有效；-1 缺测；-2 无法定向
    };

    void evict_oldest();

    std::vector<Entry> ring_;
    std::size_t cap_;
    std::size_t head_ = 0;  // 下一个写入位置
    std::size_t size_ = 0;

    double W_ = 0, S_ = 0, C_ = 0;
    long n_valid_ = 0, n_missing_ = 0, n_undefined_ = 0;
};

}  // namespace windstat
