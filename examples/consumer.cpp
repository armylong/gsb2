//
// consumer.cpp - example real-time consumer: reads an SSE byte stream from a
// file or stdin and prints parsed events plus incremental inner-JSON leaf
// updates as they arrive.
//
// Build: make example
// Run:   ./build/sse_consumer stream.sse
//        cat stream.sse | ./build/sse_consumer
//
#include "sse/sse_parser.hpp"

#include <cstdio>
#include <cstring>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

using namespace sse;

namespace {

class PrintListener : public EventListener {
public:
  explicit PrintListener(bool verboseJson) : verbose_json_(verboseJson) {}

  void onEvent(const Event& e) override {
    std::printf("\n[event] type=%s id=%s", e.event.c_str(), e.id.c_str());
    if (e.retry_present) std::printf(" retry=%llums",
                                      static_cast<unsigned long long>(e.retry_ms));
    if (e.eof_flush) std::printf(" eof-flush=1");
    std::printf("\n        data=%s\n", e.data.c_str());
    std::fflush(stdout);
  }

  void onJsonValue(const json::ValueEvent& v) override {
    if (!verbose_json_) return;
    const char* kind = "?";
    switch (v.kind) {
      case json::ValueKind::StringChunk: kind = "str"; break;
      case json::ValueKind::Number:      kind = "num"; break;
      case json::ValueKind::Boolean:     kind = "bool"; break;
      case json::ValueKind::Null:        kind = "null"; break;
    }
    std::printf("  [json] %-4s %.*s = %.*s%s\n", kind,
                 static_cast<int>(v.path.size()), v.path.data(),
                 static_cast<int>(v.text.size()), v.text.data(),
                 v.string_last ? "  <last>" : "");
    std::fflush(stdout);
  }

  void onError(const Error& e) override {
    std::fprintf(stderr, "[error] code=%d offset=%llu: %s\n",
                 static_cast<int>(e.code),
                 static_cast<unsigned long long>(e.offset), e.message.c_str());
  }

  void onComment(std::string_view text) override {
    std::printf("  [heartbeat] %.*s\n", static_cast<int>(text.size()),
                text.data());
    std::fflush(stdout);
  }

private:
  bool verbose_json_;
};

bool readAndFeed(std::istream& in, Parser& parser) {
  std::vector<char> buf(8192);
  while (in) {
    in.read(buf.data(), static_cast<std::streamsize>(buf.size()));
    std::streamsize got = in.gcount();
    if (got > 0) parser.feed(buf.data(), static_cast<size_t>(got));
  }
  return true;
}

} // namespace

int main(int argc, char** argv) {
  bool verboseJson = true;
  bool enableJson = true;
  const char* path = nullptr;
  for (int i = 1; i < argc; ++i) {
    if (std::strcmp(argv[i], "--no-json") == 0) {
      verboseJson = false;
      enableJson = false;
    } else if (std::strcmp(argv[i], "--help") == 0 || std::strcmp(argv[i], "-h") == 0) {
      std::printf("usage: %s [--no-json] [file]\n"
                  "  --no-json  parse SSE frames only (disable inner JSON scan)\n",
                  argv[0]);
      return 0;
    } else {
      path = argv[i];
    }
  }

  PrintListener listener(verboseJson);
  Config config;
  config.enable_json = enableJson;
  Parser parser(config);
  parser.setListener(&listener);

  if (path != nullptr) {
    std::ifstream file(path, std::ios::binary);
    if (!file) {
      std::fprintf(stderr, "cannot open %s\n", path);
      return 2;
    }
    readAndFeed(file, parser);
  } else {
    readAndFeed(std::cin, parser);
  }
  parser.finish();

  std::fprintf(stderr,
               "done: %llu events, %llu comments, %llu json updates, %llu errors\n",
               static_cast<unsigned long long>(parser.eventsDispatched()),
               static_cast<unsigned long long>(parser.commentsSeen()),
               static_cast<unsigned long long>(parser.jsonValuesEmitted()),
               static_cast<unsigned long long>(parser.errorsReported()));
  return parser.errorsReported() > 0 ? 1 : 0;
}
