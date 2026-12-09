// Throughput benchmark for the TBC decoder on a representative medium-size
// industrial telemetry message (device nested object + 16 readings with
// mixed types + packed arrays + bytes/strings + v2 fields; ~1 KiB encoded).
//
// Reports decode throughput in messages/s and bytes/s over several rounds
// and fails (exit 1) if the best sustained rate is below the 100k msg/s
// requirement. Also reports encode throughput for reference.
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <vector>

#include "tbc/tbc.hpp"
#include "telemetry_model.hpp"

using namespace tbc;
using namespace telem;

namespace {

volatile uint64_t g_sink = 0;

uint64_t checksum(const TelemetryMessage& m) {
  uint64_t h = m.sequence ^ (m.timestamp_ns * 0x9E3779B97F4A7C15ULL);
  h ^= m.device.device_id;
  h ^= static_cast<uint64_t>(m.readings.size()) * 0xBF58476D1CE4E5B9ULL;
  for (const Reading& r : m.readings) {
    h = h * 1000003u + r.sensor_id;
    h ^= static_cast<uint64_t>(r.value_milli) + static_cast<uint64_t>(r.kind);
  }
  h ^= m.alarms.size() * 7u + m.vibration.size() * 13u;
  h ^= m.counters.size();
  return h;
}

template <typename Fn>
double time_round(size_t iterations, Fn&& fn, uint64_t& sink) {
  auto t0 = std::chrono::steady_clock::now();
  for (size_t i = 0; i < iterations; ++i) {
    sink += fn(i);
  }
  auto t1 = std::chrono::steady_clock::now();
  return std::chrono::duration<double>(t1 - t0).count();
}

}  // namespace

int main() {
  const TelemetryMessage sample = TelemetryMessage::sample(20261210);
  std::vector<uint8_t> payload;
  Error err;
  if (!encode_message(sample, payload, err)) {
    std::fprintf(stderr, "encode failed: %s\n", err.describe().c_str());
    return 2;
  }
  const size_t msg_bytes = payload.size();
  std::printf("TBC throughput benchmark\n");
  std::printf("  message size      : %zu bytes\n", msg_bytes);
  std::printf("  readings per msg  : %zu\n", sample.readings.size());

  const size_t kIter = 300000;
  const int kRounds = 3;
  double best_decode = 0.0;
  double best_encode = 0.0;
  uint64_t sink = 0;

  // Warmup (also warms allocator caches and branch predictors).
  for (int w = 0; w < 20000; ++w) {
    TelemetryMessage m;
    Error e;
    if (!decode_message(ByteSpan(payload.data(), payload.size()), Limits{}, m,
                        e)) {
      std::fprintf(stderr, "warmup decode failed: %s\n", e.describe().c_str());
      return 2;
    }
    sink += checksum(m);
  }

  for (int round = 0; round < kRounds; ++round) {
    uint64_t round_sink = 0;
    double secs = time_round(kIter, [&](size_t i) -> uint64_t {
      TelemetryMessage m;  // fresh message: vectors/strings allocate
      Error e;
      if (!decode_message(ByteSpan(payload.data(), payload.size()), Limits{},
                          m, e)) {
        std::fprintf(stderr, "decode failed at iter %zu: %s\n", i,
                     e.describe().c_str());
        std::exit(2);
      }
      return checksum(m);
    }, round_sink);
    sink += round_sink;
    double rate = static_cast<double>(kIter) / secs;
    best_decode = std::max(best_decode, rate);
    std::printf("  decode round %d  : %8.0f msg/s  (%6.2f ns/msg, %8.1f MiB/s)\n",
                round + 1, rate, secs / kIter * 1e9,
                rate * msg_bytes / (1024.0 * 1024.0));
  }

  for (int round = 0; round < kRounds; ++round) {
    double secs = time_round(kIter, [&](size_t /*i*/) -> uint64_t {
      std::vector<uint8_t> out;
      Error e;
      if (!encode_message(sample, out, e)) {
        std::fprintf(stderr, "encode failed: %s\n", e.describe().c_str());
        std::exit(2);
      }
      return out.size();
    }, sink);
    double rate = static_cast<double>(kIter) / secs;
    best_encode = std::max(best_encode, rate);
    std::printf("  encode round %d  : %8.0f msg/s  (%6.2f ns/msg)\n",
                round + 1, rate, secs / kIter * 1e9);
  }

  g_sink = sink;  // prevent dead-code elimination
  std::printf("\n  BEST decode : %.0f msg/s (requirement: 100000)\n",
              best_decode);
  std::printf("  BEST encode : %.0f msg/s\n", best_encode);
  std::printf("  checksum    : %llu\n", (unsigned long long)sink);

  if (best_decode < 100000.0) {
    std::fprintf(stderr, "FAIL: decode throughput %.0f msg/s below 100000\n",
                 best_decode);
    return 1;
  }
  std::printf("PASS: throughput requirement met with margin\n");
  return 0;
}
