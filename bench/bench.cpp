// bench.cpp -- throughput sanity check on a laptop-class machine.
//
// Not a micro-benchmark framework; just enough to confirm the library runs in
// linear time with bounded memory on realistic sizes.
#include <chrono>
#include <cstdio>
#include <vector>

#include "ope/ope.h"

using namespace ope;
using Clock = std::chrono::steady_clock;

static double seconds_since(Clock::time_point t0) {
  return std::chrono::duration<double>(Clock::now() - t0).count();
}

int main() {
  // 1) Sequence likelihood over 100k steps.
  {
    const std::size_t n = 100000;
    std::vector<double> lr(n), lt(n);
    for (std::size_t i = 0; i < n; ++i) {
      lr[i] = -0.001 * static_cast<double>(i % 1000);
      lt[i] = -0.01;
    }
    auto t0 = Clock::now();
    TrajectoryLikelihood tl = score_trajectory(lr, lt);
    double dt = seconds_since(t0);
    std::printf("trajectory: %zu steps in %.3f ms  (logW=%.3f)\n", n,
                dt * 1e3, tl.log_weight);
  }

  // 2) Estimator over 1M samples, both kinds.
  {
    const std::size_t n = 1000000;
    std::vector<Sample> s(n);
    uint64_t x = 88172645463325252ull;
    for (auto& p : s) {
      x ^= x << 13;
      x ^= x >> 7;
      x ^= x << 17;
      double u = static_cast<double>(x >> 11) * 0x1.0p-53;
      p.log_weight = std::log(2.0 * (0.001 + u));
      p.reward = u;
    }
    for (auto kind : {EstimatorKind::Unnormalized, EstimatorKind::Weighted}) {
      auto t0 = Clock::now();
      auto e = estimate(s, kind);
      double dt = seconds_since(t0);
      std::printf("estimator %s: %zu samples in %.1f ms  (value=%.5f, ess=%.1f)\n",
                  kind == EstimatorKind::Unnormalized ? "IS  " : "SNIS",
                  n, dt * 1e3, e.value, e.effective_sample_size);
    }
  }

  // 3) Streaming accumulation in chunks.
  {
    const std::size_t n = 1000000;
    const std::size_t chunk = 4096;
    PolicyValueAccumulator acc(n);
    auto t0 = Clock::now();
    for (std::size_t off = 0; off < n; off += chunk) {
      std::size_t len = std::min(chunk, n - off);
      for (std::size_t i = 0; i < len; ++i) {
        double u = static_cast<double>((off + i) % 10000) / 10000.0 + 1e-3;
        acc.add(std::log(2.0 * u), u);
      }
    }
    auto e = acc.finalize();
    double dt = seconds_since(t0);
    std::printf("accumulator: %zu samples in %.1f ms  (value=%.5f)\n", n,
                dt * 1e3, e.value);
  }
  return 0;
}
