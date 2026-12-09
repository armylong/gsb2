//
// json_stream.cpp - implementation of the incremental JSON scanner.
//
#include "sse/json_stream.hpp"

#include <cstring>

namespace sse::json {

namespace {

constexpr bool isWs(unsigned char c) {
  return c == ' ' || c == '\t' || c == '\n' || c == '\r';
}

int hexDigit(unsigned char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

void appendUtf8(uint32_t cp, std::string& out) {
  if (cp <= 0x7F) {
    out.push_back(static_cast<char>(cp));
  } else if (cp <= 0x7FF) {
    out.push_back(static_cast<char>(0xC0 | (cp >> 6)));
    out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
  } else if (cp <= 0xFFFF) {
    out.push_back(static_cast<char>(0xE0 | (cp >> 12)));
    out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
    out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
  } else {
    out.push_back(static_cast<char>(0xF0 | (cp >> 18)));
    out.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3F)));
    out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
    out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
  }
}

// Strict JSON number grammar gate used when a number token ends (delimiter or
// EOF). Returns true for forms: -?(0 | [1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?
bool validNumber(const std::string& t) {
  size_t pos = 0;
  const size_t n = t.size();
  if (n == 0) return false;
  if (t[pos] == '-') {
    ++pos;
    if (pos == n) return false;
  }
  if (t[pos] == '0') {
    ++pos;
    if (pos < n && t[pos] >= '0' && t[pos] <= '9') return false; // leading zero
  } else if (t[pos] >= '1' && t[pos] <= '9') {
    while (pos < n && t[pos] >= '0' && t[pos] <= '9') ++pos;
  } else {
    return false;
  }
  if (pos < n && t[pos] == '.') {
    ++pos;
    if (pos >= n || t[pos] < '0' || t[pos] > '9') return false;
    while (pos < n && t[pos] >= '0' && t[pos] <= '9') ++pos;
  }
  if (pos < n && (t[pos] == 'e' || t[pos] == 'E')) {
    ++pos;
    if (pos < n && (t[pos] == '+' || t[pos] == '-')) ++pos;
    if (pos >= n || t[pos] < '0' || t[pos] > '9') return false;
    while (pos < n && t[pos] >= '0' && t[pos] <= '9') ++pos;
  }
  return pos == n;
}

} // namespace

bool StreamParser::Utf8Validator::accept(unsigned char b) {
  if (remaining == 0) {
    if (b < 0x80) return true;
    if (b >= 0xC2 && b <= 0xDF) {
      remaining = 1;
      seq_len = 2;
      codepoint = static_cast<uint32_t>(b) & 0x1F;
      return true;
    }
    if (b >= 0xE0 && b <= 0xEF) {
      remaining = 2;
      seq_len = 3;
      codepoint = static_cast<uint32_t>(b) & 0x0F;
      return true;
    }
    if (b >= 0xF0 && b <= 0xF4) {
      remaining = 3;
      seq_len = 4;
      codepoint = static_cast<uint32_t>(b) & 0x07;
      return true;
    }
    return false; // stray continuation / overlong lead / lead above U+10FFFF
  }

  if ((b & 0xC0) != 0x80) return false;
  codepoint = (codepoint << 6) | static_cast<uint32_t>(b & 0x3F);
  --remaining;
  if (remaining == 0) {
    if (seq_len == 2 && codepoint < 0x80) return false;          // overlong
    if (seq_len == 3 && codepoint < 0x800) return false;         // overlong
    if (seq_len == 4 && codepoint < 0x10000) return false;       // overlong
    if (codepoint > 0x10FFFF) return false;
    if (codepoint >= 0xD800 && codepoint <= 0xDFFF) return false; // surrogate
  }
  return true;
}

StreamParser::StreamParser(size_t max_depth, size_t max_token_bytes)
    : max_depth_(max_depth == 0 ? 256 : max_depth),
      max_token_bytes_(max_token_bytes == 0 ? 65536 : max_token_bytes) {}

void StreamParser::reset() {
  state_ = State::ExpectValue;
  stack_.clear();
  path_buf_.clear();
  key_decoded_.clear();
  str_out_.clear();
  token_buf_.clear();
  utf8_.reset();
  hex_count_ = 0;
  hex_value_ = 0;
  pending_surrogate_ = 0;
  total_bytes_ = 0;
  error_ = false;
  root_completed_ = false;
  finished_ = false;
}

void StreamParser::fail(ErrorCode code, const char* message) {
  if (error_) return;
  error_ = true;
  state_ = State::Error;
  if (listener_) {
    ErrorInfo info{code, message, total_bytes_};
    listener_->onJsonError(info);
  }
}

void StreamParser::buildPath() {
  path_buf_.clear();
  for (const Frame& f : stack_) {
    path_buf_.push_back('/');
    if (f.object) {
      for (char ch : f.key) {
        if (ch == '~') path_buf_ += "~0";
        else if (ch == '/') path_buf_ += "~1";
        else path_buf_.push_back(ch);
      }
    } else {
      path_buf_ += std::to_string(f.index);
    }
  }
}

void StreamParser::pushFrame(bool object) {
  if (stack_.size() >= max_depth_) {
    fail(ErrorCode::DepthExceeded, "JSON nesting depth exceeds configured limit");
    return;
  }
  Frame f;
  f.object = object;
  f.first = true;
  stack_.push_back(std::move(f));
}

void StreamParser::closeFrame() {
  stack_.pop_back(); // the closed container is a completed value of its parent
  completeValue();
}

void StreamParser::beginValueToken() {
  if (!stack_.empty() && !stack_.back().object) {
    stack_.back().index = stack_.back().next_index;
  }
  if (!stack_.empty()) stack_.back().first = false;
}

void StreamParser::completeValue() {
  if (stack_.empty()) {
    root_completed_ = true;
    state_ = State::AfterValue;
    return;
  }
  Frame& parent = stack_.back();
  if (!parent.object) ++parent.next_index;
  state_ = State::AfterValue;
}

void StreamParser::emitLeaf(ValueKind kind, std::string_view text) {
  buildPath();
  if (listener_) {
    ValueEvent ev{kind, path_buf_, text, /*string_last=*/false};
    listener_->onJsonValue(ev);
  }
  completeValue();
}

void StreamParser::flushStringChunk(bool last) {
  if (str_out_.empty() && !last) return;
  buildPath();
  if (listener_) {
    ValueEvent ev{ValueKind::StringChunk, path_buf_, str_out_, last};
    listener_->onJsonValue(ev);
  }
  str_out_.clear();
  if (last) {
    utf8_.reset();
    pending_surrogate_ = 0;
    completeValue();
  }
}

// Decode a completed \uXXXX escape (or a surrogate pair) and append the UTF-8
// result to the key or value string currently being scanned. Routes state back
// to the enclosing string state.
void StreamParser::finishUnicodeEscape() {
  uint32_t cp = hex_value_;
  hex_count_ = 0;
  hex_value_ = 0;

  const bool in_key = (state_ == State::UnicodeKey);
  std::string& out = in_key ? key_decoded_ : str_out_;
  State resume = in_key ? State::KeyString : State::StringValue;

  if (cp >= 0xD800 && cp <= 0xDBFF) {
    // High surrogate: the immediately following escape must be the low half.
    pending_surrogate_ = cp;
    state_ = resume;
    return;
  }
  if (cp >= 0xDC00 && cp <= 0xDFFF) {
    if (pending_surrogate_ != 0) {
      cp = 0x10000 + ((pending_surrogate_ - 0xD800) << 10) + (cp - 0xDC00);
      pending_surrogate_ = 0;
    } else {
      cp = 0xFFFD; // lone low surrogate
    }
  } else if (pending_surrogate_ != 0) {
    // High surrogate was not paired: emit replacement for it, then the cp.
    appendUtf8(0xFFFD, out);
    pending_surrogate_ = 0;
  }

  if (out.size() + 4 > max_token_bytes_) {
    fail(ErrorCode::TokenTooLong, "JSON string token exceeds configured limit");
    return;
  }
  appendUtf8(cp, out);
  state_ = resume;
}

void StreamParser::handleUnicodeDigit(unsigned char c) {
  int d = hexDigit(c);
  if (d < 0) {
    fail(ErrorCode::Syntax, "invalid \\u hexadecimal escape");
    return;
  }
  hex_value_ = (hex_value_ << 4) | static_cast<uint32_t>(d);
  ++hex_count_;
  if (hex_count_ == 4) finishUnicodeEscape();
}

void StreamParser::handleByte(unsigned char c) {
  switch (state_) {
    case State::Error:
      return;

    case State::ExpectValue: {
      if (isWs(c)) return;
      // An immediate ']' closes only an EMPTY array. After a comma the frame
      // is non-empty (first==false), so ']' is a trailing-comma / missing-value
      // syntax error and falls through to token dispatch below.
      if (c == ']' && !stack_.empty() && !stack_.back().object &&
          stack_.back().first) {
        closeFrame();
        return;
      }
      beginValueToken();
      if (c == '{') {
        pushFrame(true);
        if (error_) return;
        state_ = State::ExpectObjectKey;
      } else if (c == '[') {
        pushFrame(false);
        if (error_) return;
        state_ = State::ExpectValue; // elements or immediate ']'
      } else if (c == '"') {
        state_ = State::StringValue;
        utf8_.reset();
        str_out_.clear();
      } else if (c == '-' || (c >= '0' && c <= '9')) {
        token_buf_.clear();
        token_buf_.push_back(static_cast<char>(c));
        state_ = State::Number;
      } else if (c == 't' || c == 'f' || c == 'n') {
        token_buf_.clear();
        token_buf_.push_back(static_cast<char>(c));
        state_ = State::Literal;
      } else {
        fail(ErrorCode::Syntax, "unexpected byte where JSON value expected");
      }
      return;
    }

    case State::ExpectObjectKey: {
      if (isWs(c)) return;
      if (c == '}') {
        // '}' closes an empty object. After a comma first==false, so this is
        // a trailing comma with no following key -> syntax error.
        if (stack_.back().first) closeFrame();
        else fail(ErrorCode::Syntax, "trailing comma in JSON object");
      } else if (c == '"') {
        key_decoded_.clear();
        utf8_.reset();
        state_ = State::KeyString;
      } else {
        fail(ErrorCode::Syntax, "expected object key string or '}'");
      }
      return;
    }

    case State::KeyString: {
      if (c == '"') {
        if (!utf8_.flushed()) {
          fail(ErrorCode::InvalidUtf8, "truncated UTF-8 sequence in object key");
          return;
        }
        if (key_decoded_.size() > max_token_bytes_) {
          fail(ErrorCode::TokenTooLong, "JSON object key exceeds configured limit");
          return;
        }
        if (pending_surrogate_ != 0) {
          appendUtf8(0xFFFD, key_decoded_);
          pending_surrogate_ = 0;
        }
        if (!stack_.empty()) stack_.back().key = std::move(key_decoded_);
        state_ = State::ExpectColon;
      } else if (c == '\\') {
        state_ = State::KeyEscape;
      } else if (c < 0x20) {
        fail(ErrorCode::Syntax, "unescaped control character in object key");
      } else {
        if (!utf8_.accept(c)) {
          fail(ErrorCode::InvalidUtf8, "invalid UTF-8 sequence in object key");
          return;
        }
        if (key_decoded_.size() >= max_token_bytes_) {
          fail(ErrorCode::TokenTooLong, "JSON object key exceeds configured limit");
          return;
        }
        key_decoded_.push_back(static_cast<char>(c));
      }
      return;
    }

    case State::KeyEscape: {
      switch (c) {
        case '"': key_decoded_.push_back('"'); state_ = State::KeyString; break;
        case '\\': key_decoded_.push_back('\\'); state_ = State::KeyString; break;
        case '/': key_decoded_.push_back('/'); state_ = State::KeyString; break;
        case 'b': key_decoded_.push_back('\x08'); state_ = State::KeyString; break;
        case 'f': key_decoded_.push_back('\x0C'); state_ = State::KeyString; break;
        case 'n': key_decoded_.push_back('\n'); state_ = State::KeyString; break;
        case 'r': key_decoded_.push_back('\r'); state_ = State::KeyString; break;
        case 't': key_decoded_.push_back('\t'); state_ = State::KeyString; break;
        case 'u':
          hex_count_ = 0;
          hex_value_ = 0;
          state_ = State::UnicodeKey;
          break;
        default:
          fail(ErrorCode::Syntax, "invalid JSON escape sequence in key");
      }
      return;
    }

    case State::UnicodeKey:
      handleUnicodeDigit(c);
      return;

    case State::ExpectColon: {
      if (isWs(c)) return;
      if (c == ':') state_ = State::ExpectValue;
      else fail(ErrorCode::Syntax, "expected ':' after object key");
      return;
    }

    case State::StringValue: {
      if (c == '"') {
        if (!utf8_.flushed()) {
          fail(ErrorCode::InvalidUtf8, "truncated UTF-8 sequence in JSON string");
          return;
        }
        if (pending_surrogate_ != 0) {
          appendUtf8(0xFFFD, str_out_);
          pending_surrogate_ = 0;
        }
        flushStringChunk(/*last=*/true);
      } else if (c == '\\') {
        state_ = State::StringEscape;
      } else if (c < 0x20) {
        fail(ErrorCode::Syntax, "unescaped control character in JSON string");
      } else {
        if (!utf8_.accept(c)) {
          fail(ErrorCode::InvalidUtf8, "invalid UTF-8 sequence in JSON string");
          return;
        }
        str_out_.push_back(static_cast<char>(c));
      }
      return;
    }

    case State::StringEscape: {
      switch (c) {
        case '"': str_out_.push_back('"'); state_ = State::StringValue; break;
        case '\\': str_out_.push_back('\\'); state_ = State::StringValue; break;
        case '/': str_out_.push_back('/'); state_ = State::StringValue; break;
        case 'b': str_out_.push_back('\x08'); state_ = State::StringValue; break;
        case 'f': str_out_.push_back('\x0C'); state_ = State::StringValue; break;
        case 'n': str_out_.push_back('\n'); state_ = State::StringValue; break;
        case 'r': str_out_.push_back('\r'); state_ = State::StringValue; break;
        case 't': str_out_.push_back('\t'); state_ = State::StringValue; break;
        case 'u':
          hex_count_ = 0;
          hex_value_ = 0;
          state_ = State::UnicodeValue;
          break;
        default:
          fail(ErrorCode::Syntax, "invalid JSON escape sequence in string");
      }
      return;
    }

    case State::UnicodeValue:
      handleUnicodeDigit(c);
      return;

    case State::Number:
      // Number accumulation is driven by feed() so delimiter lookahead can
      // complete the token. Reaching here means a number character arrived
      // through handleByte from another path; accumulate defensively.
      token_buf_.push_back(static_cast<char>(c));
      return;

    case State::Literal: {
      token_buf_.push_back(static_cast<char>(c));
      if (token_buf_.size() > 5) {
        fail(ErrorCode::Syntax, "invalid JSON literal");
        return;
      }
      const std::string& t = token_buf_;
      const char* expected = nullptr;
      ValueKind kind = ValueKind::Null;
      if (t[0] == 't') { expected = "true"; kind = ValueKind::Boolean; }
      else if (t[0] == 'f') { expected = "false"; kind = ValueKind::Boolean; }
      else if (t[0] == 'n') { expected = "null"; kind = ValueKind::Null; }
      else { fail(ErrorCode::Syntax, "invalid JSON literal"); return; }
      if (t.size() > 1 && t.back() != expected[t.size() - 1]) {
        fail(ErrorCode::Syntax, "invalid JSON literal");
        return;
      }
      if (t.size() == std::strlen(expected)) emitLeaf(kind, token_buf_);
      return;
    }

    case State::AfterValue: {
      if (isWs(c)) return;
      if (c == ',') {
        if (stack_.empty()) {
          fail(ErrorCode::Syntax, "unexpected ',' after root JSON value");
          return;
        }
        if (stack_.back().object) {
          state_ = State::ExpectObjectKey;
          stack_.back().first = false;
        } else {
          state_ = State::ExpectValue;
        }
        return;
      }
      if (c == '}' || c == ']') {
        if (stack_.empty()) {
          fail(ErrorCode::Syntax, "unexpected closing bracket");
          return;
        }
        const Frame& f = stack_.back();
        if ((c == '}') != f.object) {
          fail(ErrorCode::Syntax, "mismatched JSON closing bracket");
          return;
        }
        closeFrame();
        return;
      }
      fail(ErrorCode::Syntax, "unexpected byte after JSON value");
      return;
    }
  }
}

void StreamParser::feed(const char* data, size_t n) {
  if (data == nullptr || n == 0 || state_ == State::Error) return;

  const unsigned char* p = reinterpret_cast<const unsigned char*>(data);
  for (size_t i = 0; i < n; ++i) {
    unsigned char c = p[i];
    ++total_bytes_;

    // Numbers are completed lazily: accumulate grammar characters; the first
    // non-number byte finalizes the token and is then re-dispatched.
    if (state_ == State::Number) {
      const bool numChar = (c >= '0' && c <= '9') || c == '-' || c == '+' ||
                           c == '.' || c == 'e' || c == 'E';
      if (!numChar) {
        if (!validNumber(token_buf_)) {
          fail(ErrorCode::Syntax, "malformed JSON number");
          return;
        }
        emitLeaf(ValueKind::Number, token_buf_);
        if (error_) return;
        handleByte(c); // delimiter / whitespace / structural byte
        if (error_) return;
        continue;
      }
      if (token_buf_.size() >= max_token_bytes_) {
        fail(ErrorCode::TokenTooLong, "JSON number token exceeds configured limit");
        return;
      }
      token_buf_.push_back(static_cast<char>(c));
      continue;
    }

    handleByte(c);
    if (error_) return;
  }

  // Push decoded string fragments out at chunk boundaries so consumers observe
  // streaming text before the closing quote arrives.
  if ((state_ == State::StringValue || state_ == State::StringEscape ||
       state_ == State::UnicodeValue) &&
      !str_out_.empty()) {
    flushStringChunk(/*last=*/false);
  }
}

void StreamParser::finish() {
  if (finished_) return;
  finished_ = true;
  if (error_) return;

  switch (state_) {
    case State::ExpectValue:
      // No root value started: zero fed bytes is the empty-data no-op; any
      // bytes here means a half-written value (e.g. just whitespace? whitespace
      // alone leaves state ExpectValue with total>0).
      if (total_bytes_ == 0) return;
      fail(ErrorCode::Truncated, "JSON input ended before a complete value");
      return;

    case State::AfterValue:
      if (stack_.empty() && root_completed_) return; // complete root value
      fail(ErrorCode::Truncated, "JSON container was not closed");
      return;

    case State::StringValue:
    case State::StringEscape:
    case State::UnicodeValue:
      fail(ErrorCode::Truncated, "JSON string was not terminated");
      return;

    case State::KeyString:
    case State::KeyEscape:
    case State::UnicodeKey:
    case State::ExpectColon:
    case State::ExpectObjectKey:
      fail(ErrorCode::Truncated, "JSON object was not terminated");
      return;

    case State::Number:
      // A final number token may itself be complete. Emit the leaf first: if
      // it is the root value (stack empty) the document is complete; otherwise
      // an enclosing container is still open and the input is truncated.
      if (validNumber(token_buf_)) emitLeaf(ValueKind::Number, token_buf_);
      if (error_) return;
      if (stack_.empty()) return; // complete root number
      fail(ErrorCode::Truncated, "JSON input ended with an open container");
      return;

    case State::Literal:
      fail(ErrorCode::Truncated, "JSON literal was not completed");
      return;

    case State::Error:
      return;
  }
}

} // namespace sse::json
