//
// sse_parser.hpp - high-performance streaming Server-Sent Events parser with
// an integrated incremental inner-JSON field extractor.
//
// Design goals (matching the gateway consumption use case):
//   * Byte-stream state machine: every network cut is irrelevant; feeding the
//     same bytes in different chunk sizes yields identical events.
//   * Accepts '\n', '\r\n' and bare '\r' line endings mixed freely, and a
//     leading UTF-8 BOM (even when split across chunks).
//   * Implements the SSE field rules: event / data / id / retry, one optional
//     leading space after the colon, multi-line data joined with '\n',
//     ':' comments (heartbeats), NUL-bearing ids ignored, digit-only retry.
//   * Data-field bytes are forwarded to the incremental JSON scanner AS THEY
//     ARRIVE, so leaf key updates (e.g. choices[0].delta.content fragments)
//     are delivered before the enclosing SSE event is complete.
//   * Hard, configurable buffer caps (per physical line and per event) plus
//     JSON depth/token caps: an unbounded no-newline flood or a giant event
//     cannot grow memory without bound. Protocol/JSON errors are reported and
//     the parser resynchronizes at the next blank-line event boundary.
//   * Per-event buffers are released/cleared on dispatch; steady-state memory
//     is O(caps + largest in-flight chunk), independent of total stream size.
//
// Threading: a Parser instance is single-threaded; all callbacks are invoked
// synchronously from feed()/finish().
//
#pragma once

#include "sse/json_stream.hpp"

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>

namespace sse {

struct Config {
  // Maximum length in bytes of a single physical line (including field name
  // and value, excluding the line ending). A line crossing this cap triggers
  // ErrorCode::LineTooLong and the whole enclosing event is discarded up to
  // the next blank line.
  size_t max_line_bytes = 1u << 20; // 1 MiB

  // Maximum total joined data bytes accumulated for one event (each data line
  // contributes its value plus one '\n' separator). Crossing this triggers
  // ErrorCode::EventTooLarge and resynchronization at the next blank line.
  size_t max_event_bytes = 16u << 20; // 16 MiB

  // Inner JSON scanner caps.
  size_t max_json_depth = 256;
  size_t max_json_token_bytes = 64u << 10; // keys and number tokens

  // Strip a leading UTF-8 BOM (EF BB BF) at the very start of the stream.
  bool strip_bom = true;

  // Bridge `data` field bytes into the incremental JSON scanner and emit
  // onJsonValue / inner-JSON errors. Set false for pure SSE consumption with
  // non-JSON data payloads.
  bool enable_json = true;
};

struct Event {
  std::string event; // resolved event type; "message" when the field is absent
  std::string id;    // current last-event-id buffer (persists across events)
  bool id_present = false;   // an `id:` field was seen in this event
  bool retry_present = false; // a valid `retry:` field was seen in this event
  uint64_t retry_ms = 0;     // parsed reconnection time in milliseconds
  std::string data;          // joined data lines, trailing join LF removed
  bool eof_flush = false;    // dispatched by finish() without a terminating blank line
};

enum class ErrorCode : uint8_t {
  LineTooLong,      // physical line exceeded max_line_bytes
  EventTooLarge,    // accumulated event data exceeded max_event_bytes
  InvalidUtf8,      // inner JSON contained illegal UTF-8
  JsonSyntax,       // inner JSON is malformed
  JsonDepthExceeded,
  JsonTokenTooLong,
  JsonTruncated,    // inner JSON incomplete at event boundary / EOF
  // Internal/defensive:
  NullInput
};

struct Error {
  ErrorCode code;
  std::string message;
  uint64_t offset = 0; // approximate stream byte offset at detection
};

class EventListener {
public:
  virtual ~EventListener() = default;

  // Called once per dispatched SSE event (blank line, or EOF flush).
  virtual void onEvent(const Event& event) {}

  // Incremental inner-JSON leaf updates. Path is a JSON Pointer valid for the
  // duration of the call. String fields may arrive as multiple chunks with
  // string_last marking the final one.
  virtual void onJsonValue(const json::ValueEvent& value) {}

  // Protocol / payload error. The parser has already resynchronized (or will
  // by the time feed() returns for errors detected mid-line) and continues
  // with the next legal event.
  virtual void onError(const Error& error) {}

  // ':' comment line content (without the leading ':' and one optional space).
  virtual void onComment(std::string_view text) {}
};

class Parser : public json::Listener {
public:
  explicit Parser(Config config = {});
  ~Parser() override;

  Parser(const Parser&) = delete;
  Parser& operator=(const Parser&) = delete;

  void setListener(EventListener* listener) noexcept { listener_ = listener; }

  // Feed a byte chunk. Arbitrary boundaries are supported. Returns n (all
  // input is consumed; the parser retains only bounded partial state).
  size_t feed(const void* data, size_t n);
  size_t feed(std::string_view chunk) { return feed(chunk.data(), chunk.size()); }

  // End-of-stream: finalizes a possible unterminated last line, dispatches a
  // pending event (marked eof_flush) and reports truncated inner JSON.
  void finish();

  // Reset all parser state (new connection / new stream) while keeping config
  // and listener. Cumulative counters are reset too.
  void reset();

  // ---- observability ----
  uint64_t bytesProcessed() const noexcept { return bytes_; }
  uint64_t eventsDispatched() const noexcept { return events_; }
  uint64_t errorsReported() const noexcept { return errors_; }
  uint64_t commentsSeen() const noexcept { return comments_; }
  uint64_t jsonValuesEmitted() const noexcept { return json_values_; }
  const std::string& lastEventId() const { return last_id_; }

private:
  // json::Listener
  void onJsonValue(const json::ValueEvent& event) override;
  void onJsonError(const json::ErrorInfo& error) override;

  enum class Phase : uint8_t {
    LineStart,    // first byte of a physical line not yet classified
    Comment,      // ':' comment / heartbeat line (text accumulated in value_buf_)
    Name,         // reading field name (or a no-colon line)
    ValueLead,    // just saw ':', handling the single optional leading space
    Value,        // reading field value for a non-data field
    DataValue,    // reading a `data` field value (bulk fast path + JSON feed)
    SkipEvent     // discarding the remainder of a tainted event until blank line
  };

  enum class Field : uint8_t { None, Event, Data, Id, Retry, Unknown };

  // Feed bytes through the BOM-aware state machine (the core loop).
  void processBytes(const uint8_t* p, size_t n);

  // Line / event lifecycle helpers.
  // Reset per-line scratch after an EOL and return the index just past the
  // EOL byte (arming CR/LF coalescing for a CR).
  size_t finishLineAfterField(const uint8_t* p, size_t e);
  void finalizeFieldValue(std::string_view name, std::string_view value);
  void dispatchEvent(bool eofFlush);
  void resetEventState();
  void reportError(ErrorCode code, std::string message);
  void enterSkipEvent(ErrorCode code, std::string message);

  // Data path helper: cap checks, append to event data and forward to JSON.
  void forwardDataRun(const uint8_t* p, size_t len);

  static Field fieldFromString(std::string_view name);
  static bool parseRetry(std::string_view value, uint64_t& out);

  Config cfg_;
  EventListener* listener_ = nullptr;
  json::StreamParser json_;

  // ---- stream-level state ----
  bool bom_done_ = false;
  std::string bom_pending_; // up to 3 undecided leading bytes
  bool cr_pending_ = false; // previous byte was CR; a following LF is part of EOL
  uint64_t bytes_ = 0;

  // ---- current physical line ----
  Phase phase_ = Phase::LineStart;
  size_t line_len_ = 0;          // content bytes of the current line (capped)
  std::string name_;             // field name (bounded by max_line_bytes)
  std::string value_buf_;       // value of the current non-data field
  Field current_field_ = Field::None;
  bool leading_space_pending_ = false; // after ':'; one optional space

  // ---- current event ----
  std::string event_type_;
  bool event_present_ = false;
  std::string event_data_;
  size_t data_len_ = 0;
  bool id_seen_ = false;
  bool retry_seen_ = false;
  uint64_t retry_ms_ = 0;
  bool data_field_seen_ = false;
  bool event_tainted_ = false;
  bool join_pending_ = false; // a data line ended; feed its join LF before next data value
  bool skip_at_line_start_ = false; // SkipEvent resync sub-state

  // ---- persistent SSE buffers ----
  std::string last_id_;
  uint64_t last_retry_ms_ = 0;

  // ---- counters ----
  uint64_t events_ = 0;
  uint64_t errors_ = 0;
  uint64_t comments_ = 0;
  uint64_t json_values_ = 0;

  bool finished_ = false;
};

} // namespace sse
