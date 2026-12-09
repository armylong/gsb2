//
// json_stream.hpp - incremental, allocation-bounded JSON scanner.
//
// The scanner is a deterministic byte state machine: it accepts arbitrary
// chunk boundaries (a token / string / escape may be split across feeds),
// validates UTF-8 inside strings, enforces nesting / token caps, and reports
// completed leaf values as soon as they are parsed instead of building a DOM.
//
// Threading: one StreamParser instance is used from a single thread; feed()
// and the listener callbacks run synchronously on the calling thread.
//
#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

namespace sse::json {

enum class ValueKind : uint8_t {
  StringChunk, // decoded UTF-8 fragment of a JSON string (may fire several times)
  Number,      // complete number token, text is the raw source substring
  Boolean,     // true / false
  Null         // null
};

struct ValueEvent {
  ValueKind kind;
  std::string_view path; // JSON Pointer, e.g. "/choices/0/delta/content"; valid only during callback
  std::string_view text; // StringChunk: decoded fragment; Number: raw token; Bool/Null: literal
  bool string_last = false; // meaningful for StringChunk: true on the final fragment
};

enum class ErrorCode : uint8_t {
  Syntax,         // unexpected byte / malformed token
  InvalidUtf8,    // illegal UTF-8 sequence inside a string
  DepthExceeded,  // nesting deeper than configured cap
  TokenTooLong,   // key / number token longer than configured cap
  Truncated       // end of input while a construct is incomplete
};

struct ErrorInfo {
  ErrorCode code;
  const char* message;
  size_t offset; // byte offset within the fed stream where the error was detected
};

class Listener {
public:
  virtual ~Listener() = default;
  virtual void onJsonValue(const ValueEvent& event) = 0;
  virtual void onJsonError(const ErrorInfo& error) = 0;
};

class StreamParser {
public:
  explicit StreamParser(size_t max_depth = 256, size_t max_token_bytes = 65536);

  void setListener(Listener* listener) noexcept { listener_ = listener; }

  // Feed a chunk. May be called repeatedly with arbitrary cuts. All bytes are
  // consumed; errors are delivered through the listener and latch the parser
  // into an error state until reset().
  void feed(const char* data, size_t n);
  void feed(std::string_view s) { feed(s.data(), s.size()); }

  // Signal clean end of input. Reports Truncated if a value/container/string
  // is still open. Safe to call once; does not reset state.
  void finish();

  // Drop all state and return to the initial state (used between SSE events
  // or after reconnect). Keeps configuration and listener.
  void reset();

  bool hasError() const noexcept { return error_; }
  size_t bytesFed() const noexcept { return total_bytes_; }

private:
  enum class State : uint8_t {
    ExpectValue,     // whitespace then a value token (root / array elem / object value)
    ExpectObjectKey, // whitespace then '"' or '}'
    KeyString,       // scanning an object key string
    KeyEscape,       // backslash inside key
    UnicodeKey,     // \uXXXX inside key
    ExpectColon,     // whitespace then ':'
    StringValue,     // scanning a value string
    StringEscape,    // backslash inside value string
    UnicodeValue,    // \uXXXX inside value string
    Number,          // scanning a number token
    Literal,         // scanning true / false / null
    AfterValue,      // scalar or closed container complete; ',' / '}' / ']' expected
    Error
  };

  struct Frame {
    bool object = true;        // true: object, false: array
    bool first = true;         // no member / element yet
    uint32_t index = 0;        // array: index of the element currently being parsed
    uint32_t next_index = 0;  // array: number of elements started
    std::string key;           // object: key of the current value slot
  };

  // Streaming UTF-8 validator for literal (non-escape) string bytes.
  struct Utf8Validator {
    int remaining = 0; // continuation bytes still expected
    int seq_len = 0;    // total sequence length
    uint32_t codepoint = 0;

    // Returns false on an invalid sequence. Byte is the raw source byte.
    bool accept(unsigned char b);
    bool flushed() const noexcept { return remaining == 0; }
    void reset() noexcept { remaining = 0; seq_len = 0; codepoint = 0; }
  };

  void handleByte(unsigned char c);
  void beginValueToken();
  void completeValue();
  void emitLeaf(ValueKind kind, std::string_view text);
  void flushStringChunk(bool last);
  void fail(ErrorCode code, const char* message);
  void buildPath();
  void pushFrame(bool object);
  void closeFrame();
  void appendDecodedUtf8(uint32_t cp, std::string& out);
  void handleUnicodeDigit(unsigned char c);
  void finishUnicodeEscape();

  Listener* listener_ = nullptr;
  size_t max_depth_;
  size_t max_token_bytes_;

  State state_ = State::ExpectValue;
  std::vector<Frame> stack_;
  std::string path_buf_;
  std::string key_decoded_; // decoded object key under construction
  std::string str_out_;    // decoded value-string bytes pending chunk emission
  std::string token_buf_;  // number / literal raw bytes

  Utf8Validator utf8_;

  uint32_t hex_count_ = 0;
  uint32_t hex_value_ = 0;
  uint32_t pending_surrogate_ = 0; // high surrogate awaiting a low surrogate

  size_t total_bytes_ = 0;
  bool error_ = false;
  bool root_completed_ = false;
  bool finished_ = false;
};

} // namespace sse::json
