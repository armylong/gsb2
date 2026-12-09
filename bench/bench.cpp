//
// bench.cpp - throughput / steady-state memory benchmark for the SSE parser.
//
// Usage: bench_sse [event_count] [chunk_bytes]
//
// Generates a realistic LLM-gateway style stream (event + id + retry-ish
// fields, a JSON data payload with a delta content string, and a heartbeat
// comment per event) and feeds it through the parser using fixed-size network
// reads from a reusable producer buffer. The parser never sees the whole
// stream at once.
//
#include "sse/sse_parser.hpp"

#include <cstdio>
#include <cstring>
#include <string>
#include <sys/resource.h>
#include <chrono>
#include <cstdint>

using namespace sse;

namespace {

struct CountingListener : EventListener {
  uint64_t events = 0;
  uint64_t comments = 0;
  uint64_t jsonValues = 0;
  uint64_t jsonStrings = 0;
  uint64_t errors = 0;

  void onEvent(const Event&) override { ++events; }
  void onComment(std::string_view) override { ++comments; }
  void onJsonValue(const json::ValueEvent& v) override {
    ++jsonValues;
    if (v.kind == json::ValueKind::StringChunk) ++jsonStrings;
  }
  void onError(const Error&) override { ++errors; }
};

void appendEvent(std::string& out, uint64_t i) {
  static const char* phrases[] = {
      "Hello", " world", " from", " the", " streaming", " gateway",
      " with", " incremental", " JSON", " updates"};
  const char* piece = phrases[i % (sizeof(phrases) / sizeof(phrases[0]))];

  char head[256];
  int n = std::snprintf(head, sizeof(head),
                        "id: evt-%llu\n"
                        "event: message\n"
                        "data: {\"id\":\"chatcmpl-bench\",\"object\":"
                        "\"chat.completion.chunk\",\"created\":1733800000,"
                        "\"choices\":[{\"index\":0,\"delta\":{\"content\":\"",
                        (unsigned long long)i);
  out.append(head, static_cast<size_t>(n));
  out += piece;
  out += "\"},\"finish_reason\":null}]}\n\n";
  char hb[64];
  n = std::snprintf(hb, sizeof(hb), ": heartbeat %llu\n",
                    (unsigned long long)i);
  out.append(hb, static_cast<size_t>(n));
}

double nowSeconds() {
  using clock = std::chrono::steady_clock;
  return std::chrono::duration<double>(clock::now().time_since_epoch()).count();
}

double peakRssMiB() {
  struct rusage ru;
  if (getrusage(RUSAGE_SELF, &ru) != 0) return 0.0;
#ifdef __APPLE__
  return static_cast<double>(ru.ru_maxrss) / (1024.0 * 1024.0); // ru_maxrss: bytes
#else
  return static_cast<double>(ru.ru_maxrss) / 1024.0;             // ru_maxrss: KiB
#endif
}

} // namespace

int main(int argc, char** argv) {
  uint64_t target = argc > 1 ? std::strtoull(argv[1], nullptr, 10) : 300000;
  size_t chunk = argc > 2 ? static_cast<size_t>(std::strtoull(argv[2], nullptr, 10))
                          : 4096;
  if (target == 0) target = 1;
  if (chunk < 1) chunk = 1;

  Config cfg; // default caps
  CountingListener listener;
  Parser parser(cfg);
  parser.setListener(&listener);

  std::string producer;
  producer.reserve(65536);
  uint64_t generated = 0;
  const size_t fillCap = 65536;

  const double t0 = nowSeconds();
  while (generated < target || !producer.empty()) {
    while (producer.size() < fillCap && generated < target) {
      appendEvent(producer, generated);
      ++generated;
    }
    size_t n = producer.size();
    for (size_t off = 0; off < n; off += chunk) {
      size_t len = std::min(chunk, n - off);
      parser.feed(producer.data() + off, len);
    }
    producer.clear();
  }
  parser.finish();
  const double dt = nowSeconds() - t0;

  const uint64_t bytes = parser.bytesProcessed();
  const double mb = static_cast<double>(bytes) / (1024.0 * 1024.0);
  std::printf("events target=%llu  dispatched=%llu  comments=%llu\n",
              (unsigned long long)target, (unsigned long long)listener.events,
              (unsigned long long)listener.comments);
  std::printf("json value callbacks=%llu (string chunks=%llu)  errors=%llu\n",
              (unsigned long long)listener.jsonValues,
              (unsigned long long)listener.jsonStrings,
              (unsigned long long)listener.errors);
  std::printf("bytes=%.2f MiB  time=%.3f s  throughput=%.1f MiB/s (%.0f bytes/s)\n",
              mb, dt, mb / dt, static_cast<double>(bytes) / dt);
  std::printf("event rate=%.0f events/s  peak RSS=%.1f MiB\n",
              static_cast<double>(listener.events) / dt, peakRssMiB());

  bool ok = listener.events == target && listener.errors == 0;
  std::printf("self-check: %s\n", ok ? "PASS" : "FAIL");
  return ok ? 0 : 1;
}
