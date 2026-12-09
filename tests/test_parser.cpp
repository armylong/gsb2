//
// test_parser.cpp - unit tests + arbitrary-chunk-cut equivalence suite for
// the SSE + incremental JSON parser.
//
// Build: make test   (or: clang++ -std=c++17 -O2 -Iinclude tests/test_parser.cpp
//                      src/json_stream.cpp src/sse_parser.cpp -o test_sse)
//
#include "sse/sse_parser.hpp"

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <random>
#include <sstream>
#include <string>
#include <vector>

using namespace sse;

namespace {

int g_failures = 0;
int g_checks = 0;

#define CHECK(cond)                                                                 \
  do {                                                                              \
    ++g_checks;                                                                     \
    if (!(cond)) {                                                                  \
      ++g_failures;                                                                 \
      std::printf("  FAIL %s:%d: CHECK(%s)\n", __FILE__, __LINE__, #cond);          \
    }                                                                               \
  } while (0)

#define CHECK_EQ(a, b)                                                              \
  do {                                                                              \
    auto _va = (a);                                                                 \
    auto _vb = (b);                                                                 \
    ++g_checks;                                                                     \
    if (!(_va == _vb)) {                                                            \
      ++g_failures;                                                                 \
      std::printf("  FAIL %s:%d: CHECK_EQ(%s,%s) => '%s' vs '%s'\n", __FILE__,     \
                 __LINE__, #a, #b, std::to_string((uint64_t)_va).c_str(),           \
                 std::to_string((uint64_t)_vb).c_str());                           \
    }                                                                               \
  } while (0)

// ---------------------------------------------------------------------------
// Trace recorder: captures the externally observable result of parsing.
// String fragments are normalized (concatenated per path, recorded at last).
// ---------------------------------------------------------------------------
struct Trace : EventListener {
  std::vector<std::string> events;
  std::vector<std::string> comments;
  std::vector<int> errors;
  std::vector<std::string> jsonLeaves;

  std::map<std::string, std::string> strAcc;

  static std::string q(std::string_view s) {
    std::string out;
    out.push_back('"');
    for (unsigned char c : s) {
      switch (c) {
        case '"': out += "\\\""; break;
        case '\\': out += "\\\\"; break;
        case '\n': out += "\\n"; break;
        case '\r': out += "\\r"; break;
        case '\t': out += "\\t"; break;
        default:
          if (c < 0x20 || c == 0x7F) {
            char buf[8];
            std::snprintf(buf, sizeof(buf), "\\x%02X", c);
            out += buf;
          } else {
            out.push_back(static_cast<char>(c));
          }
      }
    }
    out.push_back('"');
    return out;
  }

  void onEvent(const Event& e) override {
    std::ostringstream os;
    os << "EVENT type=" << q(e.event) << " id=" << q(e.id)
       << " id_present=" << e.id_present << " retry_present=" << e.retry_present
       << " retry_ms=" << e.retry_ms << " data=" << q(e.data)
       << " eof_flush=" << e.eof_flush;
    events.push_back(os.str());
  }

  void onComment(std::string_view t) override {
    comments.push_back("COMMENT " + q(t));
  }

  void onError(const Error& e) override { errors.push_back(static_cast<int>(e.code)); }

  void onJsonValue(const json::ValueEvent& v) override {
    std::string path(v.path);
    if (v.kind == json::ValueKind::StringChunk) {
      strAcc[path].append(v.text.data(), v.text.size());
      if (v.string_last) {
        jsonLeaves.push_back("STR " + q(path) + " = " + q(strAcc[path]));
        strAcc.erase(path);
      }
    } else {
      const char* kind = v.kind == json::ValueKind::Number   ? "NUM"
                       : v.kind == json::ValueKind::Boolean ? "BOOL"
                                                            : "NULL";
      jsonLeaves.push_back(std::string("SCAL ") + kind + " " + q(path) + " = " +
                           q(std::string_view(v.text)));
    }
  }
};

Trace runTrace(const std::string& bytes, const Config& cfg, size_t chunkSize = 0,
               const std::vector<size_t>& cuts = {}) {
  Trace tr;
  Parser p(cfg);
  p.setListener(&tr);

  if (!cuts.empty()) {
    size_t prev = 0;
    for (size_t cut : cuts) {
      if (cut > bytes.size()) cut = bytes.size();
      if (cut > prev) p.feed(bytes.data() + prev, cut - prev);
      prev = cut;
    }
    if (prev < bytes.size()) p.feed(bytes.data() + prev, bytes.size() - prev);
  } else if (chunkSize == 0) {
    p.feed(bytes);
  } else {
    for (size_t off = 0; off < bytes.size(); off += chunkSize) {
      size_t n = std::min(chunkSize, bytes.size() - off);
      p.feed(bytes.data() + off, n);
    }
  }
  p.finish();
  return tr;
}

bool sameTrace(const Trace& a, const Trace& b, std::string& diff) {
  auto cmpVec = [&](const char* name, const std::vector<std::string>& x,
                    const std::vector<std::string>& y) {
    if (x.size() != y.size()) {
      diff = std::string(name) + " size " + std::to_string(x.size()) + " vs " +
             std::to_string(y.size());
      return false;
    }
    for (size_t i = 0; i < x.size(); ++i) {
      if (x[i] != y[i]) {
        diff = std::string(name) + "[" + std::to_string(i) + "]\n  one: " + x[i] +
               "\n  cut: " + y[i];
        return false;
      }
    }
    return true;
  };
  if (!cmpVec("events", a.events, b.events)) return false;
  if (!cmpVec("comments", a.comments, b.comments)) return false;
  if (!cmpVec("json", a.jsonLeaves, b.jsonLeaves)) return false;
  if (a.errors != b.errors) {
    diff = "errors mismatch";
    return false;
  }
  return true;
}

// Feed `stream` under every relevant chunking and require the identical
// normalized result. This is the central "any cut is irrelevant" guarantee.
void checkEquivalent(const std::string& stream, const Config& cfg = Config{}) {
  Trace base = runTrace(stream, cfg, 0);

  const size_t sizes[] = {1, 2, 3, 4, 5, 7, 8, 13, 16, 31, 64, 127, 256, 4096};
  for (size_t k : sizes) {
    if (k > stream.size() + 1) continue;
    Trace t = runTrace(stream, cfg, k);
    std::string diff;
    if (!sameTrace(base, t, diff)) {
      ++g_failures;
      std::printf("  FAIL equivalence chunk=%zu stream=%zu\n    %s\n    stream head: ",
                  k, stream.size(), diff.c_str());
      std::string head = Trace::q(std::string_view(stream).substr(0, std::min<size_t>(80, stream.size())));
      std::printf("%s\n", head.c_str());
      return;
    }
  }

  // Every single two-cut position.
  for (size_t pos = 0; pos <= stream.size(); ++pos) {
    Trace t = runTrace(stream, cfg, 0, {pos});
    std::string diff;
    if (!sameTrace(base, t, diff)) {
      ++g_failures;
      std::printf("  FAIL equivalence cut-pos=%zu stream=%zu\n    %s\n", pos,
                  stream.size(), diff.c_str());
      return;
    }
  }

  // Deterministic random multi-cuts.
  std::mt19937 rng(0x5EED ^ static_cast<uint32_t>(stream.size()));
  for (int round = 0; round < 24; ++round) {
    std::vector<size_t> cuts;
    size_t ncuts = 1 + rng() % 12;
    for (size_t c = 0; c < ncuts; ++c) cuts.push_back(rng() % (stream.size() + 1));
    std::sort(cuts.begin(), cuts.end());
    cuts.erase(std::unique(cuts.begin(), cuts.end()), cuts.end());
    Trace t = runTrace(stream, cfg, 0, cuts);
    std::string diff;
    if (!sameTrace(base, t, diff)) {
      ++g_failures;
      std::printf("  FAIL equivalence random cuts round=%d\n    %s\n", round,
                  diff.c_str());
      return;
    }
  }
}

// ---------------------------------------------------------------------------
// Individual behavior tests
// ---------------------------------------------------------------------------
void testBasicFieldsAndDefaults() {
  std::printf("[test] basic fields and defaults\n");
  Trace tr = runTrace("data: hello world\n\n", Config{});
  CHECK_EQ(tr.events.size(), 1u);
  if (!tr.events.empty()) {
    CHECK(tr.events[0].find("type=\"message\"") != std::string::npos);
    CHECK(tr.events[0].find("data=\"hello world\"") != std::string::npos);
  }

  Trace tr2 = runTrace("event: custom-type\nid: 7\ndata: payload\n\n", Config{});
  CHECK_EQ(tr2.events.size(), 1u);
  CHECK(tr2.events[0].find("type=\"custom-type\"") != std::string::npos);
  CHECK(tr2.events[0].find("id=\"7\"") != std::string::npos);
  CHECK(tr2.events[0].find("id_present=1") != std::string::npos);
  CHECK(tr2.events[0].find("data=\"payload\"") != std::string::npos);

  // No data field at all -> no dispatch (SSE spec).
  Trace tr3 = runTrace("event: ping\nevent: pong\n\n", Config{});
  CHECK_EQ(tr3.events.size(), 0u);

  // Empty `data:` line dispatches with empty data.
  Trace tr4 = runTrace("data:\n\n", Config{});
  CHECK_EQ(tr4.events.size(), 1u);
  CHECK(tr4.events[0].find("data=\"\"") != std::string::npos);
}

void testLineEndingMixing() {
  std::printf("[test] mixed \\n / \\r\\n / bare \\r line endings\n");
  const char* streams[] = {
      "a: 1\ndata: lf\n\n",
      "a: 1\r\ndata: crlf\r\n\r\n",
      "a: 1\rdata: cr\r\r",
      "event: mix\r\nid: 1\rdata: one\ndata: two\r\ndata: three\n\n",
  };
  for (const char* s : streams) {
    Trace tr = runTrace(s, Config{});
    CHECK_EQ(tr.events.size(), 1u);
    if (!tr.events.empty()) {
      CHECK(tr.events[0].find("data=") != std::string::npos);
    }
    checkEquivalent(s);
  }
  // Exact joined data for the fully mixed case.
  Trace tr = runTrace("event: mix\r\nid: 1\rdata: one\ndata: two\r\ndata: three\n\n",
                      Config{});
  CHECK_EQ(tr.events.size(), 1u);
  CHECK(tr.events[0].find("data=\"one\\ntwo\\nthree\"") != std::string::npos);
  CHECK(tr.events[0].find("id=\"1\"") != std::string::npos);
}

void testBom() {
  std::printf("[test] UTF-8 BOM at start (whole and split)\n");
  std::string withBom = "\xEF\xBB\xBF" "data: {\"ok\":1}\n\n";
  Trace tr = runTrace(withBom, Config{});
  CHECK_EQ(tr.events.size(), 1u);
  CHECK(tr.events[0].find("data=\"{\\\"ok\\\":1}\"") != std::string::npos);
  CHECK_EQ(tr.errors.size(), 0u);
  checkEquivalent(withBom);

  // BOM split 1 byte at a time must still be stripped.
  Trace bytewise = runTrace(withBom, Config{}, 1);
  CHECK_EQ(bytewise.events.size(), 1u);
  CHECK(bytewise.events[0].find("data=\"{\\\"ok\\\":1}\"") != std::string::npos);

  Config noBomStrip;
  noBomStrip.strip_bom = false;
  Trace tr2 = runTrace(withBom, noBomStrip);
  // With BOM passing through, the first field name is garbage -> data line
  // still parses because the BOM bytes precede `data:` on the SAME line? The
  // BOM is at the very start of the first line, so the first line is
  // "<BOM>data: ok" -> field name includes BOM -> unknown field; no data.
  CHECK_EQ(tr2.events.size(), 0u);
}

void testMultiLineDataJoin() {
  std::printf("[test] multi-line data concatenation\n");
  std::string s = "data: first\ndata: second\ndata: third\n\n";
  Trace tr = runTrace(s, Config{});
  CHECK_EQ(tr.events.size(), 1u);
  CHECK(tr.events[0].find("data=\"first\\nsecond\\nthird\"") != std::string::npos);
  checkEquivalent(s);

  // The join LF is real whitespace to the inner JSON when it sits between
  // tokens (here the two lines are separate JSON-ish fragments).
  std::string j = "data: {\"a\":1}\ndata: {\"b\":2}\n\n";
  Trace tr2 = runTrace(j, Config{});
  CHECK_EQ(tr2.events.size(), 1u);
  // The joined payload is not a single JSON document -> one syntax error,
  // but the outer event is still delivered with the exact joined data.
  CHECK_EQ(tr2.events[0].find("data=\"{\\\"a\\\":1}\\n{\\\"b\\\":2}\"") !=
               std::string::npos,
           true);
  CHECK(!tr2.errors.empty());
}

void testCommentsAndHeartbeats() {
  std::printf("[test] ':' comments / heartbeats\n");
  std::string s = ": keepalive\n: another heartbeat\r\n:\n:   spaced comment  \r\n"
                  "data: {\"after\":\"comments\"}\n\n";
  Trace tr = runTrace(s, Config{});
  CHECK_EQ(tr.comments.size(), 4u);
  CHECK(tr.comments[0] == "COMMENT \"keepalive\"");
  CHECK(tr.comments[1] == "COMMENT \"another heartbeat\"");
  CHECK(tr.comments[2] == "COMMENT \"\"");
  // Exactly one leading space is stripped; the second remains.
  CHECK(tr.comments[3] == "COMMENT \"  spaced comment  \"");
  CHECK_EQ(tr.events.size(), 1u);
  CHECK(tr.events[0].find("data=\"{\\\"after\\\":\\\"comments\\\"}\"") !=
        std::string::npos);
  CHECK_EQ(tr.errors.size(), 0u);
  checkEquivalent(s);

  // Comment-only stream: no events, no errors, state stays clean.
  Trace tr2 = runTrace(": ping\n\n: pong\r\n\r\n", Config{});
  CHECK_EQ(tr2.events.size(), 0u);
  CHECK_EQ(tr2.comments.size(), 2u);
  CHECK_EQ(tr2.errors.size(), 0u);
}

void testIdAndRetry() {
  std::printf("[test] id persistence, NUL id rejection, retry parsing\n");
  Config cfg;
  cfg.enable_json = false; // this test targets SSE field semantics only
  std::string s =
      "id: 100\nretry: 1500\ndata: e1\n\n"
      "event: update\ndata: e2\n\n"
      "id: 200\ndata: e3\n\n"
      "id: bad";
  s.push_back('\0'); // embedded NUL must be length-preserved by the parser
  s += "id\ndata: e4\n\n"
       "retry: not-a-number\ndata: e5\n\n"
       "retry: 007\ndata: e6\n\n";
  Trace tr = runTrace(s, cfg);
  CHECK_EQ(tr.events.size(), 6u);
  // id persists and updates.
  CHECK(tr.events[0].find("id=\"100\"") != std::string::npos);
  CHECK(tr.events[1].find("id=\"100\" id_present=0") != std::string::npos);
  CHECK(tr.events[2].find("id=\"200\" id_present=1") != std::string::npos);
  // NUL-bearing id field ignored -> id stays 200 and id_present false.
  CHECK(tr.events[3].find("id=\"200\" id_present=0") != std::string::npos);
  // Non-numeric retry ignored; the valid `retry: 007` parses as 7.
  CHECK(tr.events[4].find("retry_present=0") != std::string::npos);
  CHECK(tr.events[5].find("retry_present=1 retry_ms=7") != std::string::npos);
  CHECK_EQ(tr.errors.size(), 0u);
  checkEquivalent(s, cfg);
}

void testIncrementalJsonDeliveryOrder() {
  std::printf("[test] incremental JSON key updates arrive before event dispatch\n");
  struct OrderListener : Trace {
    std::vector<std::string> order;
    void onJsonValue(const json::ValueEvent& v) override {
      Trace::onJsonValue(v);
      if (v.kind == json::ValueKind::StringChunk)
        order.push_back("json:" + std::string(v.path));
      else
        order.push_back("scalar:" + std::string(v.path));
    }
    void onEvent(const Event& e) override {
      order.push_back("event");
      Trace::onEvent(e);
    }
  };

  const std::string stream =
      "event: delta\ndata: {\"id\":\"chat-1\",\"choices\":[{\"index\":0,"
      "\"delta\":{\"content\":\"Hello world\"}}]}\n\n";

  // Feed one byte at a time: every content fragment is observed while the
  // outer event has not yet been dispatched.
  OrderListener l;
  Parser p;
  p.setListener(&l);
  for (size_t i = 0; i < stream.size(); ++i) p.feed(stream.data() + i, 1);
  p.finish();

  CHECK(!l.order.empty());
  size_t firstEvent = l.order.size();
  for (size_t i = 0; i < l.order.size(); ++i) {
    if (l.order[i] == "event") { firstEvent = i; break; }
  }
  CHECK(firstEvent < l.order.size()); // event present
  // All JSON updates (including the full content string chunks) precede it.
  for (size_t i = 0; i < firstEvent; ++i) {
    CHECK(l.order[i].rfind("json:", 0) == 0 || l.order[i].rfind("scalar:", 0) == 0);
  }
  CHECK_EQ(l.events.size(), 1u);
  // Normalized leaves contain the complete decoded content.
  bool foundContent = false;
  for (const auto& leaf : l.jsonLeaves) {
    if (leaf == "STR \"/choices/0/delta/content\" = \"Hello world\"")
      foundContent = true;
  }
  CHECK(foundContent);
  bool foundId = false;
  for (const auto& leaf : l.jsonLeaves)
    if (leaf.find("SCAL BOOL") == std::string::npos &&
        leaf.find("\"/id\" = \"chat-1\"") != std::string::npos)
      foundId = true;
  CHECK(foundId);
}

void testJsonFieldSplitAcrossShards() {
  std::printf("[test] inner JSON field/token split at arbitrary cuts\n");
  const std::string streams[] = {
      "{\"a\":12345,\"b\":\"xy\"}",
      "{\"choices\":[{\"delta\":{\"content\":\"A\"}}],\"usage\":{\"tokens\":9}}",
      "[1,2,3,{\"k\":\"v\"}]",
      "{\"t\":true,\"f\":false,\"n\":null,\"neg\":-42,\"frac\":3.14}",
      "{\"unicode\":\"\\u00e9\\uD83D\\uDE00\"}",
  };
  for (const std::string& j : streams) {
    std::string s = "data: " + j + "\n\n";
    checkEquivalent(s);
    Trace tr = runTrace(s, Config{});
    CHECK_EQ(tr.errors.size(), 0u);
    CHECK_EQ(tr.events.size(), 1u);
  }
}

void testLongNoNewlineFloodCap() {
  std::printf("[test] oversized no-newline line is capped and parser recovers\n");
  Config cfg;
  cfg.max_line_bytes = 64;
  cfg.max_event_bytes = 4096;

  std::string evil = "data: ";
  evil.append(100000, 'x'); // no line ending at all
  evil += "\n\n";
  evil += "data: {\"ok\":true}\n\n";

  Trace tr = runTrace(evil, cfg, 7); // nasty small chunks too
  bool sawLineTooLong = false;
  for (int c : tr.errors)
    if (c == static_cast<int>(ErrorCode::LineTooLong)) sawLineTooLong = true;
  CHECK(sawLineTooLong);
  CHECK_EQ(tr.events.size(), 1u);
  CHECK(tr.events[0].find("data=\"{\\\"ok\\\":true}\"") != std::string::npos);

  // Same attack delivered in a single feed.
  Trace tr2 = runTrace(evil, cfg, 0);
  bool saw2 = false;
  for (int c : tr2.errors)
    if (c == static_cast<int>(ErrorCode::LineTooLong)) saw2 = true;
  CHECK(saw2);
  CHECK_EQ(tr2.events.size(), 1u);
}

void testEventTooLargeCap() {
  std::printf("[test] oversized accumulated event is capped and skipped\n");
  Config cfg;
  cfg.max_line_bytes = 1 << 20;
  cfg.max_event_bytes = 128;

  std::string s;
  for (int i = 0; i < 64; ++i) {
    s += "data: ";
    s.append(20, 'a');
    s += "\n";
  }
  s += "\n";
  s += "data: recovered\n\n";

  Trace tr = runTrace(s, cfg);
  bool sawEventTooLarge = false;
  for (int c : tr.errors)
    if (c == static_cast<int>(ErrorCode::EventTooLarge)) sawEventTooLarge = true;
  CHECK(sawEventTooLarge);
  CHECK_EQ(tr.events.size(), 1u);
  CHECK(tr.events[0].find("data=\"recovered\"") != std::string::npos);
}

void testInvalidUtf8Recovery() {
  std::printf("[test] illegal UTF-8 in inner JSON reports and recovers\n");
  std::string bad = "data: {\"a\":\"";
  bad.push_back(static_cast<char>(0xFF));
  bad.push_back(static_cast<char>(0xFE));
  bad += "\"}\n\n";
  bad += "data: {\"good\":1}\n\n";

  Trace tr = runTrace(bad, Config{});
  bool sawUtf8 = false;
  for (int c : tr.errors)
    if (c == static_cast<int>(ErrorCode::InvalidUtf8)) sawUtf8 = true;
  CHECK(sawUtf8);
  CHECK_EQ(tr.events.size(), 2u); // outer events both delivered
  CHECK(tr.events[1].find("data=\"{\\\"good\\\":1}\"") != std::string::npos);
  // The good event's JSON leaf is present.
  bool goodLeaf = false;
  for (const auto& l : tr.jsonLeaves)
    if (l.find("\"/good\" = \"1\"") != std::string::npos) goodLeaf = true;
  CHECK(goodLeaf);
  checkEquivalent(bad);
}

void testBrokenJsonRecovery() {
  std::printf("[test] corrupted inner JSON reports and stream continues\n");
  std::string s =
      "data: {\"a\": }\n\n"
      "data: {\"b\": [1,2,]\n\n"
      "data: {\"c\":\"ok\"}\n\n";
  Trace tr = runTrace(s, Config{});
  int syntaxErrors = 0;
  for (int c : tr.errors)
    if (c == static_cast<int>(ErrorCode::JsonSyntax)) ++syntaxErrors;
  CHECK_EQ(syntaxErrors, 2);
  CHECK_EQ(tr.events.size(), 3u);
  CHECK(tr.events[2].find("data=\"{\\\"c\\\":\\\"ok\\\"}\"") != std::string::npos);
  checkEquivalent(s);
}

void testTruncatedTail() {
  std::printf("[test] truncated tail packet reports truncation and reset works\n");
  // Complete outer framing but incomplete inner JSON at the final event.
  std::string tail = "data: {\"a\":1";
  Trace tr = runTrace(tail, Config{}); // runTrace calls finish()
  bool sawTrunc = false;
  for (int c : tr.errors)
    if (c == static_cast<int>(ErrorCode::JsonTruncated)) sawTrunc = true;
  CHECK(sawTrunc);
  CHECK_EQ(tr.events.size(), 1u); // EOF flush delivers the pending event
  CHECK(tr.events[0].find("eof_flush=1") != std::string::npos);
  bool leafA = false;
  for (const auto& l : tr.jsonLeaves)
    if (l.find("SCAL NUM \"/a\" = \"1\"") != std::string::npos) leafA = true;
  CHECK(leafA);

  // Reuse the parser after finish()+reset() for a fresh stream (reconnect).
  {
    Parser p;
    Trace l2;
    p.setListener(&l2);
    p.feed(tail);
    p.finish();
    CHECK_EQ(l2.events.size(), 1u); // EOF-flushed truncated event
    p.reset();
    l2.events.clear();
    l2.comments.clear();
    l2.errors.clear();
    l2.jsonLeaves.clear();
    l2.strAcc.clear();
    p.feed("data: {\"fresh\":true}\n\n");
    p.finish();
    CHECK_EQ(l2.events.size(), 1u);
    CHECK(l2.events[0].find("fresh") != std::string::npos);
    bool freshLeaf = false;
    for (const auto& l : l2.jsonLeaves)
      if (l.find("\"/fresh\" = \"true\"") != std::string::npos) freshLeaf = true;
    CHECK(freshLeaf);
  }

  // Arbitrary cuts of the truncated stream are equivalent in outcome.
  checkEquivalent(tail);
}

void testEofBoundariesAndRootScalars() {
  std::printf("[test] EOF without blank line and root JSON scalars\n");

  // Complete JSON event whose data line is EOL-terminated but the stream closes
  // before the SSE blank line: finish() must flush it as eof_flush.
  {
    std::string s = "data: {\"a\":1}\n";
    Trace tr = runTrace(s, Config{});
    CHECK_EQ(tr.events.size(), 1u);
    CHECK(tr.events[0].find("eof_flush=1") != std::string::npos);
    CHECK(tr.events[0].find("data=\"{\\\"a\\\":1}\"") != std::string::npos);
    CHECK_EQ(tr.errors.size(), 0u);
    checkEquivalent(s);
  }

  // EOF exactly after the `data:` colon (empty value, no line ending).
  {
    Trace tr = runTrace("data:", Config{});
    CHECK_EQ(tr.events.size(), 1u);
    CHECK(tr.events[0].find("data=\"\"") != std::string::npos);
    CHECK(tr.events[0].find("eof_flush=1") != std::string::npos);
    CHECK_EQ(tr.errors.size(), 0u);
  }

  // Root-level JSON scalars are complete documents, not truncations.
  const char* docs[] = {"data: 42\n\n", "data: -7\n\n", "data: 3.5\n\n",
                        "data: true\n\n", "data: false\n\n", "data: null\n\n",
                        "data: \"hello\"\n\n"};
  for (const char* s : docs) {
    Trace tr = runTrace(s, Config{});
    CHECK_EQ(tr.events.size(), 1u);
    CHECK_EQ(tr.errors.size(), 0u);
    checkEquivalent(s);
  }
  {
    Trace tr = runTrace("data: 42\n\n", Config{});
    bool rootNum = false;
    for (const auto& l : tr.jsonLeaves)
      if (l == "SCAL NUM \"\" = \"42\"") rootNum = true;
    CHECK(rootNum);
  }

  // A clean stream ending with a blank line must not double-dispatch at finish.
  {
    Trace tr = runTrace("data: {\"a\":1}\n\n", Config{});
    CHECK_EQ(tr.events.size(), 1u);
    CHECK(tr.events[0].find("eof_flush=0") != std::string::npos);
  }

  // A trailing unterminated comment after a dispatched event is delivered and
  // does not resurrect the event.
  {
    Trace tr = runTrace("data: {\"a\":1}\n\n: bye", Config{});
    CHECK_EQ(tr.events.size(), 1u);
    CHECK_EQ(tr.comments.size(), 1u);
    CHECK(tr.comments[0] == "COMMENT \"bye\"");
    CHECK_EQ(tr.errors.size(), 0u);
  }
}

void testDepthCap() {
  std::printf("[test] JSON nesting depth cap\n");
  Config cfg;
  cfg.max_json_depth = 8;
  std::string deep = "data: ";
  deep.append(30, '[');
  deep.append(30, ']');
  deep += "\n\n";
  deep += "data: ok\n\n";
  Trace tr = runTrace(deep, cfg);
  bool sawDepth = false;
  for (int c : tr.errors)
    if (c == static_cast<int>(ErrorCode::JsonDepthExceeded)) sawDepth = true;
  CHECK(sawDepth);
  CHECK_EQ(tr.events.size(), 2u);
}

void testUnknownFieldsAndWhitespace() {
  std::printf("[test] unknown fields and field-value whitespace rules\n");
  std::string s =
      "unknown: whatever\n"
      "x:no-space\n"
      "data:    leading spaces preserved after one stripped\n\n";
  Trace tr = runTrace(s, Config{});
  CHECK_EQ(tr.events.size(), 1u);
  // Colon followed by one space is stripped; here `data:` is followed by four
  // spaces -> one stripped, three remain as value.
  CHECK(tr.events[0].find("data=\"   leading spaces preserved after one stripped\"") !=
        std::string::npos);
}

void testRealisticGatewayStream() {
  std::printf("[test] realistic LLM gateway multi-event stream\n");
  std::string s;
  s += "\xEF\xBB\xBF: connected\n";
  s += "id: evt-0\nretry: 3000\n";
  s += "event: message\n";
  s += "data: {\"id\":\"chatcmpl-1\",\"object\":\"chat.completion.chunk\","
       "\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\"},"
       "\"finish_reason\":null}]}\n\n";
  const char* pieces[] = {"The", " quick", " brown", " fox", " jumps"};
  int id = 1;
  for (const char* piece : pieces) {
    s += "id: evt-" + std::to_string(id++) + "\n";
    s += "event: message\n";
    std::string js =
        "data: {\"id\":\"chatcmpl-1\",\"choices\":[{\"index\":0,"
        "\"delta\":{\"content\":\"";
    js += piece;
    js += "\"},\"finish_reason\":null}]}\n\n";
    s += js;
    s += ": heartbeat " + std::to_string(id) + "\n";
  }
  s += "data: {\"id\":\"chatcmpl-1\",\"choices\":[{\"index\":0,"
       "\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{"
       "\"prompt_tokens\":11,\"completion_tokens\":25,\"total_tokens\":36}}\n\n";

  Trace tr = runTrace(s, Config{});
  CHECK_EQ(tr.events.size(), 7u); // 1 role + 5 content + 1 final
  CHECK_EQ(tr.comments.size(), 6u); // 1 connected + 5 heartbeats
  CHECK_EQ(tr.errors.size(), 0u);
  // Concatenated content pieces in path order.
  std::string content;
  for (const auto& leaf : tr.jsonLeaves) {
    const std::string marker = "STR \"/choices/0/delta/content\" = ";
    if (leaf.rfind(marker, 0) == 0) {
      // strip the trailing quoted representation; simpler: collect via map is
      // already normalized per event path but same path repeats across events,
      // so each completed string is its own leaf record. Extract quoted value.
      auto pos = leaf.find("= \"");
      if (pos != std::string::npos) {
        std::string val = leaf.substr(pos + 3);
        if (!val.empty() && val.back() == '"') val.pop_back();
        // q() escapes are minimal here (plain ascii pieces).
        content += val;
      }
    }
  }
  CHECK(content == std::string("The quick brown fox jumps"));
  checkEquivalent(s);
}

void testRandomChaosNoCrash() {
  std::printf("[test] random byte chaos under small caps (no crash)\n");
  Config cfg;
  cfg.max_line_bytes = 128;
  cfg.max_event_bytes = 1024;
  std::mt19937 rng(12345);
  for (int round = 0; round < 300; ++round) {
    std::string blob;
    size_t len = rng() % 400;
    static const char alphabet[] = "data: event: id: retry: :\n\r{}[]\"\\,0123456789x \xFF\xBB\xBF";
    for (size_t i = 0; i < len; ++i) blob.push_back(alphabet[rng() % (sizeof(alphabet) - 1)]);
    // Always append a legal recovery event after the chaos.
    blob += "\n\ndata: {\"ok\":1}\n\n";
    Trace tr = runTrace(blob, cfg, 1 + rng() % 9); // random small chunks
    // The recovery event must always be parsed (its bytes are well formed and
    // the blank lines resync unless a cap-skip is still active... cap skip
    // ends at the blank line preceding the recovery data).
    bool recovered = false;
    for (const auto& e : tr.events)
      if (e.find("data=\"{\\\"ok\\\":1}\"") != std::string::npos) recovered = true;
    CHECK(recovered);
  }
}

void testJsonUnitEdges() {
  std::printf("[test] JSON scanner edge cases directly\n");
  struct J : json::Listener {
    std::vector<std::string> vals;
    std::map<std::string, std::string> acc;
    int errs = 0;
    void onJsonValue(const json::ValueEvent& v) override {
      std::string path(v.path);
      if (v.kind == json::ValueKind::StringChunk) {
        acc[path].append(v.text.data(), v.text.size());
        if (v.string_last) vals.push_back(path + "=" + acc[path] + "<last>");
      } else {
        vals.push_back(path + "=" + std::string(v.text));
      }
    }
    void onJsonError(const json::ErrorInfo&) override { ++errs; }
  };
  {
    J l;
    json::StreamParser p;
    p.setListener(&l);
    p.feed("{\"a\":\"line\\nbreak\",\"b\":1.0e3,\"c\":-0}");
    p.finish();
    CHECK_EQ(l.errs, 0);
    bool has = false;
    for (auto& v : l.vals) if (v.find("/a=line\nbreak<last>") != std::string::npos) has = true;
    CHECK(has);
  }
  {
    // Four nested object frames with cap 4 -> allowed.
    J l;
    json::StreamParser p(4, 16);
    p.setListener(&l);
    p.feed("{\"a\":{\"b\":{\"c\":{\"d\":1}}}}");
    p.finish();
    CHECK_EQ(l.errs, 0);
  }
  {
    // Two nested object frames with cap 1 -> depth exceeded.
    J l;
    json::StreamParser p(1, 16);
    p.setListener(&l);
    p.feed("{\"a\":{\"b\":1}}");
    p.finish();
    CHECK(l.errs >= 1);
  }
  {
    // Trailing commas are rejected.
    J l;
    json::StreamParser p;
    p.setListener(&l);
    p.feed("{\"a\":[1,2,]}");
    p.finish();
    CHECK(l.errs >= 1);
  }
  {
    // Chunked escape split across the backslash / 'u' / hex digits.
    J l;
    json::StreamParser p;
    p.setListener(&l);
    std::string j = "{\"k\":\"A\\u0042C\"}";
    for (size_t i = 0; i < j.size(); ++i) p.feed(j.data() + i, 1);
    p.finish();
    CHECK_EQ(l.errs, 0);
    bool has = false;
    for (auto& v : l.vals) if (v.find("/k=ABC<last>") != std::string::npos) has = true;
    CHECK(has);
  }
  {
    // Illegal raw UTF-8 is rejected but the parser latches safely.
    J l;
    json::StreamParser p;
    p.setListener(&l);
    std::string j = "{\"k\":\"";
    j.push_back(static_cast<char>(0xC3)); // truncated two-byte lead
    j += "\"}";
    p.feed(j);
    p.finish();
    CHECK(l.errs >= 1);
    CHECK(p.hasError());
    p.reset();
    J l2;
    p.setListener(&l2);
    p.feed("{\"ok\":true}");
    p.finish();
    CHECK_EQ(l2.errs, 0);
  }
}

} // namespace

int main() {
  testBasicFieldsAndDefaults();
  testLineEndingMixing();
  testBom();
  testMultiLineDataJoin();
  testCommentsAndHeartbeats();
  testIdAndRetry();
  testIncrementalJsonDeliveryOrder();
  testJsonFieldSplitAcrossShards();
  testLongNoNewlineFloodCap();
  testEventTooLargeCap();
  testInvalidUtf8Recovery();
  testBrokenJsonRecovery();
  testTruncatedTail();
  testEofBoundariesAndRootScalars();
  testDepthCap();
  testUnknownFieldsAndWhitespace();
  testRealisticGatewayStream();
  testRandomChaosNoCrash();
  testJsonUnitEdges();

  std::printf("\n==== %d checks, %d failures ====\n", g_checks, g_failures);
  return g_failures == 0 ? 0 : 1;
}
