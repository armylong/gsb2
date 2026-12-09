//
// sse_parser.cpp - streaming SSE frame parser with incremental JSON bridging.
//
#include "sse/sse_parser.hpp"

#include <algorithm>
#include <cstring>
#include <utility>

namespace sse {

namespace {

// Earliest index in [start, n) of a '\n' or '\r'; returns n if neither.
size_t findEol(const uint8_t* p, size_t start, size_t n) {
  if (start >= n) return n;
  const void* nl = std::memchr(p + start, '\n', n - start);
  const void* cr = std::memchr(p + start, '\r', n - start);
  size_t i_nl = nl ? static_cast<const uint8_t*>(nl) - p : n;
  size_t i_cr = cr ? static_cast<const uint8_t*>(cr) - p : n;
  return std::min(i_nl, i_cr);
}

} // namespace

Parser::Parser(Config config)
    : cfg_(config),
      json_(config.max_json_depth, config.max_json_token_bytes) {
  json_.setListener(this);
}

Parser::~Parser() = default;

void Parser::reset() {
  resetEventState();
  bom_done_ = !cfg_.strip_bom; // if BOM stripping disabled, nothing to wait for
  bom_pending_.clear();
  cr_pending_ = false;
  bytes_ = 0;
  events_ = 0;
  errors_ = 0;
  comments_ = 0;
  json_values_ = 0;
  last_id_.clear();
  last_retry_ms_ = 0;
  finished_ = false;
  phase_ = Phase::LineStart;
}

void Parser::resetEventState() {
  event_type_.clear();
  event_present_ = false;
  event_data_.clear();
  data_len_ = 0;
  id_seen_ = false;
  retry_seen_ = false;
  retry_ms_ = 0;
  data_field_seen_ = false;
  event_tainted_ = false;
  join_pending_ = false;
  skip_at_line_start_ = false;

  name_.clear();
  value_buf_.clear();
  current_field_ = Field::None;
  leading_space_pending_ = false;
  line_len_ = 0;

  json_.reset();
}

void Parser::reportError(ErrorCode code, std::string message) {
  ++errors_;
  if (listener_) {
    listener_->onError(Error{code, std::move(message), bytes_});
  }
}

void Parser::enterSkipEvent(ErrorCode code, std::string message) {
  if (!event_tainted_) reportError(code, std::move(message));
  event_tainted_ = true;
  phase_ = Phase::SkipEvent;
  skip_at_line_start_ = false;
  // The partially fed inner JSON belongs to the discarded event.
  json_.reset();
}

Parser::Field Parser::fieldFromString(std::string_view name) {
  if (name == "event") return Field::Event;
  if (name == "data") return Field::Data;
  if (name == "id") return Field::Id;
  if (name == "retry") return Field::Retry;
  return Field::Unknown;
}

bool Parser::parseRetry(std::string_view value, uint64_t& out) {
  if (value.empty()) return false;
  uint64_t v = 0;
  for (char ch : value) {
    if (ch < '0' || ch > '9') return false;
    uint32_t d = static_cast<uint32_t>(ch - '0');
    if (v > (UINT64_MAX - d) / 10) v = UINT64_MAX; // saturate
    else v = v * 10 + d;
  }
  out = v;
  return true;
}

void Parser::onJsonValue(const json::ValueEvent& value) {
  ++json_values_;
  if (listener_) listener_->onJsonValue(value);
}

void Parser::onJsonError(const json::ErrorInfo& error) {
  ErrorCode code;
  switch (error.code) {
    case json::ErrorCode::InvalidUtf8: code = ErrorCode::InvalidUtf8; break;
    case json::ErrorCode::DepthExceeded: code = ErrorCode::JsonDepthExceeded; break;
    case json::ErrorCode::TokenTooLong: code = ErrorCode::JsonTokenTooLong; break;
    case json::ErrorCode::Truncated: code = ErrorCode::JsonTruncated; break;
    case json::ErrorCode::Syntax:
    default: code = ErrorCode::JsonSyntax; break;
  }
  reportError(code, std::string("inner JSON: ") + error.message);
}

size_t Parser::feed(const void* data, size_t n) {
  if (n == 0) return 0;
  if (data == nullptr) {
    reportError(ErrorCode::NullInput, "null input buffer with nonzero length");
    return n;
  }
  bytes_ += n;
  const size_t input_n = n;
  const uint8_t* p = static_cast<const uint8_t*>(data);

  if (!bom_done_) {
    if (!cfg_.strip_bom) {
      bom_done_ = true;
    } else {
      // Resolve the optional 3-byte UTF-8 BOM, keeping undecided prefixes.
      const size_t need = 3 - bom_pending_.size();
      const size_t take = std::min(need, n);
      bom_pending_.append(reinterpret_cast<const char*>(p), take);
      p += take;
      n -= take;

      if (bom_pending_.size() == 3) {
        const auto* b = reinterpret_cast<const uint8_t*>(bom_pending_.data());
        if (!(b[0] == 0xEF && b[1] == 0xBB && b[2] == 0xBF)) {
          processBytes(b, bom_pending_.size());
        }
        bom_pending_.clear();
        bom_done_ = true;
      } else if (bom_pending_.size() == 1 &&
                 static_cast<uint8_t>(bom_pending_[0]) != 0xEF) {
        processBytes(reinterpret_cast<const uint8_t*>(bom_pending_.data()), 1);
        bom_pending_.clear();
        bom_done_ = true;
      } else if (bom_pending_.size() == 2 &&
                 (static_cast<uint8_t>(bom_pending_[0]) != 0xEF ||
                  static_cast<uint8_t>(bom_pending_[1]) != 0xBB)) {
        processBytes(reinterpret_cast<const uint8_t*>(bom_pending_.data()), 2);
        bom_pending_.clear();
        bom_done_ = true;
      }
      // Otherwise the prefix is still ambiguous (e.g. first byte 0xEF); keep
      // it in bom_pending_ and wait for the next chunk.
      if (n > 0) processBytes(p, n);
      return input_n;
    }
  }

  processBytes(p, n);
  return input_n;
}

// Advance past an EOL byte and arm CRLF coalescing for a CR.
static size_t consumeEolAt(const uint8_t* p, size_t e, bool& crPending) {
  if (p[e] == '\r') crPending = true;
  return e + 1;
}

void Parser::forwardDataRun(const uint8_t* p, size_t len) {
  if (len == 0) return;
  if (data_len_ + len > cfg_.max_event_bytes) {
    enterSkipEvent(ErrorCode::EventTooLarge,
                   "accumulated SSE event data exceeds max_event_bytes");
    return;
  }
  event_data_.append(reinterpret_cast<const char*>(p), len);
  data_len_ += len;
  data_field_seen_ = true;
  // json_ latches itself after an error and drops further bytes.
  if (cfg_.enable_json) json_.feed(reinterpret_cast<const char*>(p), len);
}

void Parser::processBytes(const uint8_t* p, size_t n) {
  size_t i = 0;

  while (i < n) {
    // Coalesce CRLF: a CR ended the previous line; a LF immediately after it
    // belongs to the same line ending. Any other byte starts a new line.
    if (cr_pending_) {
      cr_pending_ = false;
      if (p[i] == '\n') {
        ++i;
        continue;
      }
    }

    switch (phase_) {
      case Phase::LineStart: {
        const uint8_t c = p[i];
        if (c == '\n' || c == '\r') {
          // Blank line: dispatch (or discard) the accumulated event.
          const bool isCr = (c == '\r');
          ++i;
          if (isCr) cr_pending_ = true;
          if (event_tainted_) {
            resetEventState();
            phase_ = Phase::LineStart;
          } else if (data_field_seen_) {
            dispatchEvent(/*eofFlush=*/false);
            // dispatchEvent resets event scratch and leaves phase_ unchanged;
            phase_ = Phase::LineStart;
          } else {
            // No data field: SSE does not dispatch an event (comments and
            // field-only lines only update persistent buffers).
            resetEventState();
            phase_ = Phase::LineStart;
          }
          continue;
        }
        if (c == ':') {
          // Comment / heartbeat line. The colon itself is not part of text.
          value_buf_.clear();
          line_len_ = 1; // counts the ':'
          phase_ = Phase::Comment;
          ++i;
          continue;
        }
        name_.clear();
        name_.push_back(static_cast<char>(c));
        line_len_ = 1;
        current_field_ = Field::None;
        phase_ = Phase::Name;
        ++i;
        continue;
      }

      case Phase::Comment: {
        const size_t e = findEol(p, i, n);
        const size_t runLen = e - i;
        if (line_len_ + runLen > cfg_.max_line_bytes) {
          enterSkipEvent(ErrorCode::LineTooLong,
                         "SSE comment line exceeds max_line_bytes");
          continue; // re-enter SkipEvent at the same index
        }
        value_buf_.append(reinterpret_cast<const char*>(p + i), runLen);
        line_len_ += runLen;
        i = e;
        if (e == n) break; // wait for the line ending in a later chunk

        // EOL reached: deliver the comment text with one optional leading
        // space removed.
        std::string_view text(value_buf_);
        if (!text.empty() && text[0] == ' ') text.remove_prefix(1);
        ++comments_;
        if (listener_) listener_->onComment(text);

        value_buf_.clear();
        name_.clear();
        line_len_ = 0;
        phase_ = Phase::LineStart;
        i = consumeEolAt(p, e, cr_pending_);
        continue;
      }

      case Phase::Name: {
        const void* colonPtr = std::memchr(p + i, ':', n - i);
        const size_t colon = colonPtr ? static_cast<const uint8_t*>(colonPtr) - p : n;
        const size_t eol = findEol(p, i, n);
        const size_t stop = std::min(colon, eol);
        const size_t runLen = stop - i;
        const size_t colonBytes = (colon < n && stop == colon) ? 1 : 0;

        if (line_len_ + runLen + colonBytes > cfg_.max_line_bytes) {
          enterSkipEvent(ErrorCode::LineTooLong,
                         "SSE field line exceeds max_line_bytes");
          continue;
        }
        name_.append(reinterpret_cast<const char*>(p + i), runLen);
        line_len_ += runLen;
        i = stop;

        if (stop == colon && colon < n) {
          line_len_ += 1; // the ':'
          current_field_ = fieldFromString(name_);
          leading_space_pending_ = true;
          phase_ = Phase::ValueLead;
          ++i; // consume ':'
          continue;
        }
        if (stop == eol && eol < n) {
          // Field line without a colon: name is the whole field, value empty.
          finalizeFieldValue(name_, /*value=*/std::string_view{});
          i = finishLineAfterField(p, eol);
          continue;
        }
        // No delimiter in this chunk: keep the name and wait.
        i = n;
        break;
      }

      case Phase::ValueLead: {
        const uint8_t c = p[i];
        if (c == ' ') {
          if (line_len_ + 1 > cfg_.max_line_bytes) {
            enterSkipEvent(ErrorCode::LineTooLong,
                           "SSE field line exceeds max_line_bytes");
            continue;
          }
          ++line_len_;
          ++i; // strip exactly one leading space
        }
        phase_ = (current_field_ == Field::Data) ? Phase::DataValue : Phase::Value;
        if (current_field_ == Field::Data && join_pending_) {
          // The LF joining this data line to the previous one is part of the
          // logical payload and is fed before this line's bytes.
          join_pending_ = false;
          if (cfg_.enable_json) json_.feed("\n", 1);
        }
        // If c was not the space, i still points at it; the Value/DataValue
        // case processes it as the first value byte.
        continue;
      }

      case Phase::Value: {
        const size_t e = findEol(p, i, n);
        const size_t runLen = e - i;
        if (line_len_ + runLen > cfg_.max_line_bytes) {
          enterSkipEvent(ErrorCode::LineTooLong,
                         "SSE field value line exceeds max_line_bytes");
          continue;
        }
        value_buf_.append(reinterpret_cast<const char*>(p + i), runLen);
        line_len_ += runLen;
        i = e;
        if (e == n) break;

        finalizeFieldValue(name_, std::string_view(value_buf_));
        i = finishLineAfterField(p, e);
        continue;
      }

      case Phase::DataValue: {
        const size_t e = findEol(p, i, n);
        const size_t runLen = e - i;
        if (line_len_ + runLen > cfg_.max_line_bytes) {
          enterSkipEvent(ErrorCode::LineTooLong,
                         "SSE data line exceeds max_line_bytes");
          continue;
        }
        line_len_ += runLen;
        forwardDataRun(p + i, runLen);
        if (phase_ == Phase::SkipEvent) continue; // event cap / json reset path
        i = e;
        if (e == n) break; // more data bytes of this line in a later chunk

        // End of one data line: SSE appends a join LF to the accumulated data.
        if (data_len_ + 1 > cfg_.max_event_bytes) {
          enterSkipEvent(ErrorCode::EventTooLarge,
                         "accumulated SSE event data exceeds max_event_bytes");
          continue; // i == e points at the EOL; SkipEvent consumes it
        }
        event_data_.push_back('\n');
        ++data_len_;
        join_pending_ = true;
        data_field_seen_ = true; // also covers an empty `data:` line

        i = finishLineAfterField(p, e);
        continue;
      }

      case Phase::SkipEvent: {
        const size_t e = findEol(p, i, n);
        if (e == n) {
          i = n;
          break; // keep discarding across chunks
        }
        // A blank line (EOL as the first byte of a freshly started line) ends
        // the tainted event and resynchronizes.
        const bool blankLine = skip_at_line_start_ && (e == i);
        i = consumeEolAt(p, e, cr_pending_);

        if (blankLine) {
          resetEventState();
          phase_ = Phase::LineStart;
        } else {
          skip_at_line_start_ = true;
          phase_ = Phase::SkipEvent;
        }
        continue;
      }
    }
  }
}

void Parser::finalizeFieldValue(std::string_view name, std::string_view value) {
  const Field f = fieldFromString(name);
  switch (f) {
    case Field::Event:
      event_type_.assign(value);
      event_present_ = true;
      break;
    case Field::Id:
      // Spec: an id value containing U+0000 is ignored entirely.
      if (value.find('\0') == std::string_view::npos) {
        last_id_.assign(value);
        id_seen_ = true;
      }
      break;
    case Field::Retry: {
      uint64_t ms = 0;
      if (parseRetry(value, ms)) {
        retry_ms_ = ms;
        retry_seen_ = true;
        last_retry_ms_ = ms;
      }
      break;
    }
    case Field::Data:
      // Data values are streamed live; nothing to do at EOL.
      break;
    case Field::Unknown:
    case Field::None:
      break;
  }
}

size_t Parser::finishLineAfterField(const uint8_t* p, size_t e) {
  name_.clear();
  value_buf_.clear();
  current_field_ = Field::None;
  leading_space_pending_ = false;
  line_len_ = 0;
  phase_ = Phase::LineStart;
  if (p[e] == '\r') cr_pending_ = true;
  return e + 1;
}

void Parser::dispatchEvent(bool eofFlush) {
  // Surface truncated / corrupt inner JSON at the event boundary before the
  // outer event is delivered.
  if (cfg_.enable_json && !json_.hasError() && json_.bytesFed() > 0) {
    json_.finish();
  }

  Event ev;
  ev.event = event_present_ ? event_type_ : std::string("message");
  ev.id = last_id_;
  ev.id_present = id_seen_;
  ev.retry_present = retry_seen_;
  ev.retry_ms = retry_ms_;
  ev.data = event_data_;
  // Each data line contributed a trailing join LF; the final one is removed
  // per the SSE dispatch algorithm (inter-line LFs stay).
  if (!ev.data.empty() && ev.data.back() == '\n') ev.data.pop_back();
  ev.eof_flush = eofFlush;

  ++events_;
  if (listener_) listener_->onEvent(ev);

  resetEventState();
}

void Parser::finish() {
  if (finished_) return;
  finished_ = true;

  if (phase_ == Phase::SkipEvent) {
    // Truncated stream while discarding a tainted event: no next boundary.
    resetEventState();
    phase_ = Phase::LineStart;
    return;
  }

  if (phase_ != Phase::LineStart) {
    // The last physical line has no terminating EOL: finalize it as if EOF
    // acted as the line ending.
    switch (phase_) {
      case Phase::Name:
        finalizeFieldValue(name_, std::string_view{});
        break;
      case Phase::ValueLead:
        // Colon seen but no value byte: empty field value.
        finalizeFieldValue(name_, std::string_view{});
        if (current_field_ == Field::Data) data_field_seen_ = true;
        break;
      case Phase::Value:
        finalizeFieldValue(name_, std::string_view(value_buf_));
        break;
      case Phase::Comment: {
        std::string_view text(value_buf_);
        if (!text.empty() && text[0] == ' ') text.remove_prefix(1);
        ++comments_;
        if (listener_) listener_->onComment(text);
        break;
      }
      case Phase::DataValue:
        // Data bytes were streamed already; no trailing join LF for the
        // final line, so the JSON payload is exactly what was received.
        data_field_seen_ = true;
        break;
      case Phase::LineStart:
      case Phase::SkipEvent:
        break;
    }
  }

  // A pending event can also exist when the final data line WAS terminated by
  // an EOL but the stream closed before the blank-line dispatch boundary
  // (common for gateway short reads / connection close). Flush it as an
  // EOF event.
  if (event_tainted_) {
    resetEventState();
  } else if (data_field_seen_) {
    dispatchEvent(/*eofFlush=*/true);
  } else {
    resetEventState();
  }
  phase_ = Phase::LineStart;
}

} // namespace sse
