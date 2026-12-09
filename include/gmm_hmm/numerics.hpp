// Small numerical building blocks shared by the GMM and HMM implementations:
// log-sum-exp, stable log/exp helpers and a deterministic seeded RNG.
#pragma once

#include <cmath>
#include <cstdint>
#include <limits>
#include <vector>

namespace gmh {

constexpr double kLogTwoPi = 1.8378770664093454835606594728112352797227950276464;
constexpr double kPi = 3.141592653589793238462643383279502884;
constexpr double kNegInf = -std::numeric_limits<double>::infinity();

// log(sum_i exp(v_i)) evaluated with the max-shift trick: no overflow, and
// terms equal to -inf (log of a zero probability) are tolerated.
inline double logSumExp(const double* values, int n) {
    if (n <= 0) return kNegInf;
    double maximum = values[0];
    for (int i = 1; i < n; ++i) {
        if (values[i] > maximum) maximum = values[i];
    }
    if (!std::isfinite(maximum)) {
        // All terms are -inf (or the caller passed NaN-like values).
        return maximum;
    }
    double sum = 0.0;
    for (int i = 0; i < n; ++i) {
        sum += std::exp(values[i] - maximum);
    }
    return maximum + std::log(sum);
}

inline double logSumExp(const std::vector<double>& values) {
    return logSumExp(values.data(), static_cast<int>(values.size()));
}

// log(exp(a) + exp(b)) without overflow/underflow.
inline double logAdd(double a, double b) {
    if (a < b) std::swap(a, b);
    if (!std::isfinite(a)) return a;  // both -inf (or NaN propagates)
    if (b == kNegInf) return a;
    return a + std::log1p(std::exp(b - a));
}

// log(p) with p in [0,1]; zero maps to -inf instead of raising.
inline double safeLog(double p) {
    return (p > 0.0 && std::isfinite(p)) ? std::log(p) : kNegInf;
}

// Deterministic 64-bit RNG (splitmix64) + Box-Muller normals.  The sequence
// depends only on the seed and the number of draws, which makes initialisation
// reproducible and, importantly, invariant to coordinate sign/scale.
class Rng {
public:
    explicit Rng(std::uint64_t seed = 0x9e3779b97f4a7c15ULL) : state_(seed ? seed : 1ULL) {}

    std::uint64_t nextU64() {
        std::uint64_t z = (state_ += 0x9e3779b97f4a7c15ULL);
        z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ULL;
        z = (z ^ (z >> 27)) * 0x94d049bb133111ebULL;
        return z ^ (z >> 31);
    }

    // Uniform on [0, 1).
    double uniform01() {
        return static_cast<double>(nextU64() >> 11) *
               (1.0 / static_cast<double>(1ULL << 53));
    }

    // Standard normal via Box-Muller with a cached spare deviate.
    double normal() {
        if (has_spare_) {
            has_spare_ = false;
            return spare_;
        }
        double u1 = uniform01();
        double u2 = uniform01();
        if (u1 < 1e-300) u1 = 1e-300;  // avoid log(0)
        const double radius = std::sqrt(-2.0 * std::log(u1));
        const double angle = 2.0 * kPi * u2;
        spare_ = radius * std::sin(angle);
        has_spare_ = true;
        return radius * std::cos(angle);
    }

private:
    std::uint64_t state_;
    double spare_ = 0.0;
    bool has_spare_ = false;
};

// Kahan summation for long accumulation loops where order-independent accuracy
// matters (e.g. total log-likelihood over thousands of frames / samples).
class KahanSum {
public:
    void add(double x) {
        const double y = x - compensation_;
        const double t = sum_ + y;
        compensation_ = (t - sum_) - y;
        sum_ = t;
    }
    double value() const noexcept { return sum_; }
    void reset() { sum_ = 0.0; compensation_ = 0.0; }

private:
    double sum_ = 0.0;
    double compensation_ = 0.0;
};

}  // namespace gmh
