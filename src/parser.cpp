// Streaming XML/HTML parser: hand-rolled incremental state machine.
// SPDX-License-Identifier: MIT
#include "streampull/parser.hpp"

#include "streampull/entities.hpp"

#include <algorithm>
#include <array>
#include <cstring>
#include <sstream>

namespace streampull {
namespace {

constexpr size_t kNoMark = static_cast<size_t>(-1);

bool isSpace(char c) {
    return c == ' ' || c == '\t' || c == '\n' || c == '\r';
}

bool isNameStart(char c) {
    auto u = static_cast<unsigned char>(c);
    return (u >= 'a' && u <= 'z') || (u >= 'A' && u <= 'Z') || c == '_' ||
           c == ':' || u >= 0x80;
}

bool isNameChar(char c) {
    auto u = static_cast<unsigned char>(c);
    return isNameStart(c) || (u >= '0' && u <= '9') || c == '-' || c == '.';
}

void asciiLower(std::string& s) {
    for (char& c : s) {
        if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
    }
}

bool iequals(std::string_view a, std::string_view b) {
    if (a.size() != b.size()) return false;
    for (size_t i = 0; i < a.size(); ++i) {
        char x = a[i], y = b[i];
        if (x >= 'A' && x <= 'Z') x = static_cast<char>(x - 'A' + 'a');
        if (y >= 'A' && y <= 'Z') y = static_cast<char>(y - 'A' + 'a');
        if (x != y) return false;
    }
    return true;
}

// HTML void elements (never have children / end tags).
bool isHtmlVoid(std::string_view name) {
    static constexpr std::array<std::string_view, 16> kVoid = {
        "area", "base", "br", "col", "embed", "hr", "img", "input",
        "link", "meta", "param", "source", "track", "wbr", "keygen", "menuitem",
    };
    for (auto v : kVoid) {
        if (iequals(name, v)) return true;
    }
    return false;
}

const char* errorName(ParseError e) {
    switch (e) {
        case ParseError::None: return "none";
        case ParseError::UnexpectedEof: return "unexpected end of input";
        case ParseError::InvalidUtf8: return "invalid UTF-8 sequence";
        case ParseError::InvalidChar: return "illegal character";
        case ParseError::InvalidName: return "invalid name";
        case ParseError::InvalidEntity: return "invalid entity reference";
        case ParseError::EntityLimit: return "entity reference limit exceeded";
        case ParseError::ExpansionLimit: return "entity expansion limit exceeded";
        case ParseError::UnquotedAttribute: return "attribute value must be quoted";
        case ParseError::DuplicateAttribute: return "duplicate attribute";
        case ParseError::TagMismatch: return "mismatched end tag";
        case ParseError::DepthExceeded: return "element nesting depth exceeded";
        case ParseError::AttributeLimit: return "attribute count exceeded";
        case ParseError::AttributeValueLimit:
            return "attribute value length exceeded";
        case ParseError::TokenLimit: return "token length exceeded";
        case ParseError::BufferLimit: return "retained buffer limit exceeded";
        case ParseError::OutputLimit: return "decoded output limit exceeded";
        case ParseError::InvalidComment: return "invalid comment";
        case ParseError::InvalidCData: return "invalid CDATA section";
        case ParseError::InvalidPI: return "invalid processing instruction";
        case ParseError::InvalidDeclaration: return "invalid declaration";
        case ParseError::Aborted: return "aborted by handler";
    }
    return "parse error";
}

// Validate one UTF-8 char at p. Returns byte length, 0 for malformed,
// -1 when the sequence is truncated by the buffer end.
int utf8LenAt(const char* p, size_t avail) {
    auto u = static_cast<unsigned char>(p[0]);
    if (u < 0x80) return 1;
    int n;
    unsigned int minCp;
    if ((u & 0xE0) == 0xC0) { n = 2; minCp = 0x80; }
    else if ((u & 0xF0) == 0xE0) { n = 3; minCp = 0x800; }
    else if ((u & 0xF8) == 0xF0) { n = 4; minCp = 0x10000; }
    else return 0;
    if (avail < static_cast<size_t>(n)) return -1;
    unsigned int cp = u & (n == 2 ? 0x1Fu : n == 3 ? 0x0Fu : 0x07u);
    for (int i = 1; i < n; ++i) {
        auto c = static_cast<unsigned char>(p[i]);
        if ((c & 0xC0) != 0x80) return 0;
        cp = (cp << 6) | (c & 0x3Fu);
    }
    if (cp < minCp || cp > 0x10FFFFu || (cp >= 0xD800u && cp <= 0xDFFFu))
        return 0;
    return n;
}

// Legal XML 1.0 char (minus most control chars).
bool xmlCharAllowed(uint32_t cp) {
    return cp == 0x9 || cp == 0xA || cp == 0xD || cp >= 0x20;
}

// Walk [start,end): validate UTF-8 and XML char range. Returns the number of
// bytes that are safely consumable; a truncated tail is left for next chunk.
// Sets *ok=false on a hard malformation.
size_t validateTextRun(const char* start, size_t len, bool html, bool& ok) {
    ok = true;
    size_t i = 0;
    while (i < len) {
        int n = utf8LenAt(start + i, len - i);
        if (n < 0) break; // truncated multi-byte tail: retain
        if (n == 0) { ok = false; return i; }
        if (!html) {
            uint32_t cp = 0;
            auto u = static_cast<unsigned char>(start[i]);
            if (n == 1) cp = u;
            else if (n == 2)
                cp = ((u & 0x1Fu) << 6) |
                     (static_cast<unsigned char>(start[i + 1]) & 0x3Fu);
            else if (n == 3)
                cp = ((u & 0x0Fu) << 12) |
                     ((static_cast<unsigned char>(start[i + 1]) & 0x3Fu) << 6) |
                     (static_cast<unsigned char>(start[i + 2]) & 0x3Fu);
            else
                cp = ((u & 0x07u) << 18) |
                     ((static_cast<unsigned char>(start[i + 1]) & 0x3Fu) << 12) |
                     ((static_cast<unsigned char>(start[i + 2]) & 0x3Fu) << 6) |
                     (static_cast<unsigned char>(start[i + 3]) & 0x3Fu);
            if (!xmlCharAllowed(cp)) { ok = false; return i; }
        }
        i += static_cast<size_t>(n);
    }
    return i;
}

bool validateNameBytes(std::string_view s) {
    size_t i = 0;
    while (i < s.size()) {
        int n = utf8LenAt(s.data() + i, s.size() - i);
        if (n <= 0) return false;
        i += static_cast<size_t>(n);
    }
    return true;
}

} // namespace

// ---------------------------------------------------------------------------

StreamingParser::StreamingParser(ParseHandler& handler, Limits limits,
                                 bool htmlMode)
    : handler_(handler), limits_(limits), html_(htmlMode) {}

void StreamingParser::reset() {
    buf_.clear();
    pos_ = 0;
    incomplete_ = false;
    state_ = State::Bom;
    mark_ = kNoMark;
    baseOffset_ = 0;
    line_ = 1;
    col_ = 1;
    stack_.clear();
    depth_ = 0;
    tagName_.clear();
    attrs_.clear();
    attrName_.clear();
    attrValue_.clear();
    quote_ = 0;
    piTarget_.clear();
    tokenBody_.clear();
    piTargetDone_ = false;
    bracketDepth_ = 0;
    entityCount_ = 0;
    outputBytes_ = 0;
    stats_ = ParseStats{};
    err_ = ParseErrorInfo{};
}

bool StreamingParser::feed(const char* data, size_t len) {
    if (err_) return false;
    if (len == 0) return true;

    const size_t retained = buf_.size() - pos_;
    if (retained + len > limits_.bufferBytes) {
        return fail(ParseError::BufferLimit, pos_,
                    "input chunk would exceed retained buffer limit");
    }

    // Relocate the still-retained suffix to the front only when the incoming
    // chunk would not fit in the current capacity. Delaying this memmove is
    // what keeps byte-sized chunking amortized O(n): the suffix is tiny and is
    // moved at most once per buffer-full instead of once per feed.
    if (pos_ > 0 && buf_.capacity() < buf_.size() + len) {
        // Earliest byte that must survive: an unfinished token starts at
        // mark_, otherwise everything before pos_ is fully consumed.
        size_t keep = pos_;
        if (incomplete_ && mark_ != kNoMark && mark_ < keep) keep = mark_;

        baseOffset_ += keep;
        size_t live = buf_.size() - keep;
        if (live > 0)
            std::memmove(buf_.data(), buf_.data() + keep, live);
        buf_.resize(live);
        pos_ -= keep;
        if (mark_ != kNoMark) {
            mark_ = mark_ >= keep ? mark_ - keep : kNoMark;
        }
    }

    if (buf_.size() + len > buf_.capacity())
        buf_.reserve(std::min(limits_.bufferBytes,
                              std::max(buf_.size() + len,
                                       buf_.capacity() * 2)));
    buf_.append(data, len);
    stats_.bytesIn += len;
    pump();
    // Record the high-water mark of bytes still held after this pass.
    size_t cut = pos_;
    if (incomplete_ && mark_ != kNoMark && mark_ < cut) cut = mark_;
    stats_.retainedBytesPeak =
        std::max(stats_.retainedBytesPeak, buf_.size() - cut);
    return !err_;
}

bool StreamingParser::finish() {
    if (err_) return false;
    if (state_ != State::Content && state_ != State::Bom) {
        size_t idx = mark_ == kNoMark ? pos_ : mark_;
        return fail(ParseError::UnexpectedEof, idx,
                    "stream ended while a markup token was unterminated");
    }
    if (pos_ < buf_.size()) {
        // Pure-text tail (possibly a lone '&' kept back).
        stContent();
        if (err_) return false;
    }
    if (!stack_.empty()) {
        return fail(ParseError::UnexpectedEof, pos_,
                    "stream ended with " + std::to_string(stack_.size()) +
                        " unclosed element(s)");
    }
    compact();
    return true;
}

void StreamingParser::compact() {
    // Physical compaction happens lazily in feed() right before appending.
    // Here we only record the high-water mark of retained memory.
    size_t cut = pos_;
    if (incomplete_ && mark_ != kNoMark && mark_ < cut) cut = mark_;
    stats_.retainedBytesPeak =
        std::max(stats_.retainedBytesPeak, buf_.size() - cut);
}

void StreamingParser::advance(size_t n) {
    for (size_t i = 0; i < n; ++i) {
        if (pos_ + i < buf_.size() && buf_[pos_ + i] == '\n') {
            ++line_;
            col_ = 1;
        } else {
            ++col_;
        }
    }
    pos_ += n;
}

bool StreamingParser::fail(ParseError code, size_t idx, std::string msg) {
    err_.code = code;
    err_.offset = baseOffset_ + std::min(idx, buf_.size());
    err_.line = line_;
    err_.column = col_;
    // Advance the line/col to the exact failing byte for a precise report.
    for (size_t i = pos_; i < std::min(idx, buf_.size()); ++i) {
        if (buf_[i] == '\n') { ++line_; col_ = 1; } else { ++col_; }
    }
    err_.line = line_;
    err_.column = col_;
    std::ostringstream os;
    os << errorName(code) << " at line " << err_.line << " column "
       << err_.column << " (byte " << err_.offset << "): " << msg;
    err_.message = os.str();
    return false;
}

bool StreamingParser::checkCapacity(size_t need) const {
    return buf_.size() + need <= limits_.bufferBytes;
}

void StreamingParser::emitText(std::string_view s) {
    if (s.empty()) return;
    outputBytes_ += s.size();
    stats_.textBytesEmitted += s.size();
    handler_.onText(s);
}

// ---------------------------------------------------------------------------
// Entity decoding. On entry pos_ points at '&'. Complete references are
// consumed and decoded; an incomplete one sets mark_ and incomplete_.
// ---------------------------------------------------------------------------
void StreamingParser::decodeEntityAt(size_t amp, bool inAttribute) {
    auto needMore = [&] {
        mark_ = amp;
        incomplete_ = true;
    };
    if (pos_ + 1 >= buf_.size()) return needMore();

    const size_t semi = buf_.find(';', pos_ + 1);
    if (semi == std::string::npos) return needMore();

    const char after = buf_[pos_ + 1];
    std::string decoded;

    if (after == '#') {
        if (semi - pos_ < 3) {
            fail(ParseError::InvalidEntity, pos_, "empty numeric entity");
            return;
        }
        bool hex = false;
        size_t dstart = pos_ + 2;
        if (dstart < buf_.size() &&
            (buf_[dstart] == 'x' || buf_[dstart] == 'X')) {
            hex = true;
            ++dstart;
        }
        if (dstart >= semi) {
            fail(ParseError::InvalidEntity, pos_, "empty numeric entity");
            return;
        }
        uint64_t cp = 0;
        for (size_t i = dstart; i < semi; ++i) {
            char c = buf_[i];
            int d;
            if (c >= '0' && c <= '9') d = c - '0';
            else if (hex && c >= 'a' && c <= 'f') d = c - 'a' + 10;
            else if (hex && c >= 'A' && c <= 'F') d = c - 'A' + 10;
            else {
                fail(ParseError::InvalidEntity, i,
                     "bad digit in numeric entity");
                return;
            }
            cp = cp * (hex ? 16 : 10) + static_cast<uint64_t>(d);
            if (cp > 0x10FFFFull) {
                fail(ParseError::InvalidEntity, i,
                     "numeric entity out of Unicode range");
                return;
            }
        }
        appendUtf8(static_cast<uint32_t>(cp), decoded);
    } else if (isNameStart(after)) {
        std::string_view name(buf_.data() + pos_ + 1, semi - pos_ - 1);
        uint32_t cp = 0;
        if (!lookupNamedEntity(name, cp)) {
            if (html_) {
                // Lenient: treat the ampersand as a literal character and
                // resume scanning right after it.
                if (inAttribute) attrValue_.push_back('&');
                else emitText(std::string_view("&", 1));
                advance(1);
                return;
            }
            fail(ParseError::InvalidEntity, pos_,
                 "unknown named entity &" + std::string(name) + ";");
            return;
        }
        appendUtf8(cp, decoded);
    } else {
        // '&' not starting an entity: literal in HTML, hard error in XML.
        if (html_) {
            if (inAttribute) attrValue_.push_back('&');
            else emitText(std::string_view("&", 1));
            advance(1);
            return;
        }
        fail(ParseError::InvalidEntity, pos_,
             "ampersand does not start an entity reference");
        return;
    }

    if (++entityCount_ > limits_.maxEntities) {
        fail(ParseError::EntityLimit, pos_, "too many entity references");
        return;
    }
    outputBytes_ += decoded.size();
    if (outputBytes_ > limits_.maxOutputBytes) {
        fail(ParseError::ExpansionLimit, pos_,
             "decoded output exceeds limit (entity expansion attack?)");
        return;
    }
    ++stats_.entitiesDecoded;
    advance(semi - pos_ + 1);
    if (inAttribute) {
        if (attrValue_.size() + decoded.size() > limits_.maxAttributeValue) {
            fail(ParseError::AttributeValueLimit, amp,
                 "attribute value exceeds length cap");
            return;
        }
        attrValue_ += decoded;
    } else {
        handler_.onText(decoded);
    }
}

// ---------------------------------------------------------------------------
// State machine
// ---------------------------------------------------------------------------
void StreamingParser::pump() {
    incomplete_ = false;
    while (!err_ && !incomplete_ && pos_ < buf_.size()) {
        switch (state_) {
            case State::Bom: if (!stBom()) return; break;
            case State::Content: if (!stContent()) return; break;
            case State::TagStart: if (!stTagStart()) return; break;
            case State::StartTagName: if (!stStartTagName()) return; break;
            case State::StartTagBody: if (!stStartTagBody()) return; break;
            case State::AttrName: if (!stAttrName()) return; break;
            case State::AfterAttrName: if (!stAfterAttrName()) return; break;
            case State::AttrEquals: if (!stAttrEquals()) return; break;
            case State::AttrQuoted: if (!stAttrQuoted()) return; break;
            case State::AttrUnquoted: if (!stAttrUnquoted()) return; break;
            case State::EndTagName: if (!stEndTagName()) return; break;
            case State::EndTagBody: if (!stEndTagBody()) return; break;
            case State::Comment: if (!stComment()) return; break;
            case State::CData: if (!stCData()) return; break;
            case State::PI: if (!stPI()) return; break;
            case State::Declaration: if (!stDeclaration()) return; break;
        }
        if (handler_.aborted) {
            fail(ParseError::Aborted, pos_,
                 handler_.abortReason.empty() ? "handler abort"
                                              : handler_.abortReason);
            return;
        }
    }
}

bool StreamingParser::stBom() {
    static constexpr unsigned char kBom[] = {0xEF, 0xBB, 0xBF};
    if (buf_.size() < 3) {
        mark_ = 0;
        incomplete_ = true;
        return true;
    }
    if (std::memcmp(buf_.data(), kBom, 3) == 0) advance(3);
    state_ = State::Content;
    return true;
}

bool StreamingParser::stContent() {
    size_t p = buf_.find_first_of("<&", pos_);
    if (p == std::string::npos) p = buf_.size();

    // Plain run [pos_, p): validate UTF-8, hold back a truncated tail.
    size_t runLen = p - pos_;
    if (runLen > 0) {
        bool ok = true;
        size_t good =
            validateTextRun(buf_.data() + pos_, runLen, html_, ok);
        if (!ok)
            return fail(ParseError::InvalidUtf8, pos_ + good,
                        "malformed UTF-8 or illegal control character");
        if (good > 0) emitText(std::string_view(buf_.data() + pos_, good));
        advance(good);
        if (good < runLen) {
            mark_ = pos_; // incomplete multi-byte char
            incomplete_ = true;
            return true;
        }
    }
    if (pos_ >= buf_.size()) return true;

    if (buf_[pos_] == '<') {
        state_ = State::TagStart;
        return true;
    }
    // '&'
    if (pos_ + 1 >= buf_.size()) {
        // Ampersand is the last retained byte: wait for the next chunk.
        mark_ = pos_;
        incomplete_ = true;
        return true;
    }
    if (isNameStart(buf_[pos_ + 1]) || buf_[pos_ + 1] == '#') {
        decodeEntityAt(pos_, false);
        return !err_;
    }
    if (html_) {
        emitText(std::string_view("&", 1));
        advance(1);
        return true;
    }
    return fail(ParseError::InvalidEntity, pos_,
                 "ampersand does not start an entity reference");
}

bool StreamingParser::stTagStart() {
    if (pos_ + 1 >= buf_.size()) {
        mark_ = pos_;
        incomplete_ = true;
        return true;
    }
    char c = buf_[pos_ + 1];
    if (c == '/') {
        if (pos_ + 2 >= buf_.size()) {
            mark_ = pos_;
            incomplete_ = true;
            return true;
        }
        if (!isNameStart(buf_[pos_ + 2])) {
            if (html_) {
                // Stray "</": emit the '<' as text and re-scan from '/'.
                emitText(std::string_view("<", 1));
                advance(1);
                state_ = State::Content;
                return true;
            }
            return fail(ParseError::InvalidName, pos_ + 2,
                         "expected element name after '</'");
        }
        advance(2);
        mark_ = pos_;
        state_ = State::EndTagName;
        return true;
    }
    if (c == '!') {
        if (pos_ + 2 >= buf_.size()) {
            mark_ = pos_;
            incomplete_ = true;
            return true;
        }
        char d = buf_[pos_ + 2];
        if (d == '-') {
            // Comment opens with "<!--"; a lone trailing '-' must be held.
            if (pos_ + 3 >= buf_.size()) {
                mark_ = pos_;
                incomplete_ = true;
                return true;
            }
            if (buf_[pos_ + 3] != '-') {
                if (html_) {
                    // Malformed comment opener: treat '<' as literal text.
                    emitText(std::string_view("<", 1));
                    advance(1);
                    state_ = State::Content;
                    return true;
                }
                return fail(ParseError::InvalidChar, pos_ + 3,
                             "malformed comment opener");
            }
            advance(4); // consume "<!--"
            mark_ = pos_;
            state_ = State::Comment;
            return true;
        }
        // Distinguish "<![CDATA[" from a declaration without misclassifying
        // a truncated prefix: compare against the available bytes only.
        constexpr std::string_view kCdata = "[CDATA[";
        size_t avail = buf_.size() - (pos_ + 2);
        size_t cmpLen = std::min(avail, kCdata.size());
        if (buf_.compare(pos_ + 2, cmpLen, kCdata.data(), cmpLen) == 0) {
            if (avail < kCdata.size()) {
                mark_ = pos_;
                incomplete_ = true;
                return true;
            }
            advance(9); // consume "<![CDATA["
            mark_ = pos_;
            state_ = State::CData;
            return true;
        }
        advance(2); // consume "<!"
        mark_ = pos_;
        tokenBody_.clear();
        bracketDepth_ = 0;
        state_ = State::Declaration;
        return true;
    }
    if (c == '?') {
        advance(2); // consume "<?"
        mark_ = pos_;
        piTarget_.clear();
        tokenBody_.clear();
        piTargetDone_ = false;
        state_ = State::PI;
        return true;
    }
    if (isNameStart(c)) {
        advance(1); // consume '<'
        mark_ = pos_;
        state_ = State::StartTagName;
        return true;
    }
    if (html_) {
        // Stray '<' with no recognizable markup following: literal text.
        emitText(std::string_view("<", 1));
        advance(1);
        state_ = State::Content;
        return true;
    }
    return fail(ParseError::InvalidChar, pos_ + 1,
                 "unexpected character after '<'");
}

bool StreamingParser::stStartTagName() {
    size_t p = pos_;
    while (p < buf_.size() && isNameChar(buf_[p])) ++p;
    if (p == buf_.size()) {
        if (p - mark_ > limits_.maxToken)
            return fail(ParseError::TokenLimit, mark_, "element name too long");
        incomplete_ = true;
        return true;
    }
    char c = buf_[p];
    if (!isSpace(c) && c != '>' && c != '/') {
        return fail(ParseError::InvalidName, p,
                     std::string("illegal character '") + c +
                         "' in element name");
    }
    tagName_.assign(buf_, mark_, p - mark_);
    if (tagName_.size() > limits_.maxToken)
        return fail(ParseError::TokenLimit, mark_, "element name too long");
    if (!validateNameBytes(tagName_))
        return fail(ParseError::InvalidUtf8, mark_,
                     "malformed UTF-8 in element name");
    advance(p - pos_);
    attrs_.clear();
    attrName_.clear();
    attrValue_.clear();
    state_ = State::StartTagBody;
    return true;
}

bool StreamingParser::stStartTagBody() {
    while (pos_ < buf_.size() && isSpace(buf_[pos_])) advance(1);
    if (pos_ >= buf_.size()) {
        mark_ = pos_;
        incomplete_ = true;
        return true;
    }
    if (buf_[pos_] == '>') {
        advance(1);
        completeStartTag(false);
        return !err_;
    }
    if (buf_[pos_] == '/' && pos_ + 1 < buf_.size() &&
        buf_[pos_ + 1] == '>') {
        advance(2);
        completeStartTag(true);
        return !err_;
    }
    if (buf_[pos_] == '/') {
        mark_ = pos_;
        incomplete_ = true; // waiting for '>'
        return true;
    }
    if (!isNameStart(buf_[pos_])) {
        return fail(ParseError::InvalidChar, pos_,
                     std::string("expected attribute or '>', got '") +
                         buf_[pos_] + "'");
    }
    mark_ = pos_;
    attrName_.clear();
    attrValue_.clear();
    quote_ = 0;
    state_ = State::AttrName;
    return true;
}

bool StreamingParser::stAttrName() {
    size_t p = pos_;
    while (p < buf_.size() && isNameChar(buf_[p])) ++p;
    if (p == buf_.size()) {
        if (p - mark_ > limits_.maxToken)
            return fail(ParseError::TokenLimit, mark_,
                        "attribute name too long");
        incomplete_ = true;
        return true;
    }
    char c = buf_[p];
    if (!isSpace(c) && c != '=' && c != '>' && c != '/') {
        if (html_ && (c == '"' || c == '\'')) {
            return fail(ParseError::InvalidName, p,
                         "quote cannot start an attribute name");
        }
        return fail(ParseError::InvalidName, p,
                     std::string("illegal character '") + c +
                         "' in attribute name");
    }
    attrName_.assign(buf_, mark_, p - mark_);
    if (attrName_.size() > limits_.maxToken)
        return fail(ParseError::TokenLimit, mark_, "attribute name too long");
    if (!validateNameBytes(attrName_))
        return fail(ParseError::InvalidUtf8, mark_,
                     "malformed UTF-8 in attribute name");
    advance(p - pos_);
    state_ = State::AfterAttrName;
    return true;
}

bool StreamingParser::stAfterAttrName() {
    while (pos_ < buf_.size() && isSpace(buf_[pos_])) advance(1);
    if (pos_ >= buf_.size()) {
        mark_ = pos_;
        incomplete_ = true;
        return true;
    }
    char c = buf_[pos_];
    if (c == '=') {
        advance(1);
        state_ = State::AttrEquals;
        return true;
    }
    if (c == '>') {
        // HTML-style minimized attribute: name implies value=name.
        if (attrs_.size() >= limits_.maxAttributes)
            return fail(ParseError::AttributeLimit, mark_,
                        "too many attributes on element");
        for (auto& a : attrs_)
            if (a.name == attrName_)
                return fail(ParseError::DuplicateAttribute, mark_,
                            "duplicate attribute '" + attrName_ + "'");
        attrs_.push_back({attrName_, html_ ? attrName_ : std::string{}});
        ++stats_.attributes;
        state_ = State::StartTagBody;
        return true;
    }
    if (c == '/') {
        mark_ = pos_;
        incomplete_ = true;
        return true;
    }
    if (html_ && isNameStart(c)) {
        // New attribute without '=': finalize the minimized one first.
        if (attrs_.size() >= limits_.maxAttributes)
            return fail(ParseError::AttributeLimit, mark_,
                        "too many attributes on element");
        for (auto& a : attrs_)
            if (a.name == attrName_)
                return fail(ParseError::DuplicateAttribute, mark_,
                            "duplicate attribute '" + attrName_ + "'");
        attrs_.push_back({attrName_, attrName_});
        ++stats_.attributes;
        state_ = State::StartTagBody;
        return true;
    }
    return fail(ParseError::InvalidChar, pos_,
                 std::string("expected '=' after attribute '") + attrName_ +
                     "', got '" + c + "'");
}

bool StreamingParser::stAttrEquals() {
    while (pos_ < buf_.size() && isSpace(buf_[pos_])) advance(1);
    if (pos_ >= buf_.size()) {
        mark_ = pos_;
        incomplete_ = true;
        return true;
    }
    char c = buf_[pos_];
    if (c == '"' || c == '\'') {
        quote_ = c;
        advance(1);
        mark_ = pos_;
        state_ = State::AttrQuoted;
        return true;
    }
    if (html_) {
        mark_ = pos_;
        state_ = State::AttrUnquoted;
        return true;
    }
    return fail(ParseError::UnquotedAttribute, pos_,
                 "XML attribute values must be quoted");
}

bool StreamingParser::stAttrQuoted() {
    while (pos_ < buf_.size()) {
        char c = buf_[pos_];
        if (c == quote_) {
            if (attrs_.size() >= limits_.maxAttributes)
                return fail(ParseError::AttributeLimit, mark_,
                            "too many attributes on element");
            for (auto& a : attrs_)
                if (a.name == attrName_)
                    return fail(ParseError::DuplicateAttribute, mark_,
                                "duplicate attribute '" + attrName_ + "'");
            attrs_.push_back({attrName_, attrValue_});
            ++stats_.attributes;
            advance(1); // closing quote
            attrName_.clear();
            attrValue_.clear();
            state_ = State::StartTagBody;
            return true;
        }
        if (c == '&') {
            decodeEntityAt(pos_, true);
            if (err_) return false;
            if (incomplete_) return true; // wait for rest of the entity
            continue;
        }
        if (c == '<') {
            return fail(ParseError::InvalidChar, pos_,
                         "'<' is not allowed inside an attribute value");
        }
        if (!html_ && c == '\r' && pos_ + 1 < buf_.size() &&
            buf_[pos_ + 1] == '\n') {
            // fall through: XML normalizes CRLF but we keep raw bytes; the
            // parser still must accept the sequence.
        }
        size_t stop = buf_.find_first_of(std::string{'&', quote_, '<'}, pos_);
        if (stop == std::string::npos) stop = buf_.size();
        size_t run = stop - pos_;
        bool ok = true;
        size_t good =
            validateTextRun(buf_.data() + pos_, run, html_, ok);
        if (!ok)
            return fail(ParseError::InvalidUtf8, pos_ + good,
                        "malformed UTF-8 in attribute value");
        if (attrValue_.size() + good > limits_.maxAttributeValue)
            return fail(ParseError::AttributeValueLimit, pos_,
                        "attribute value exceeds length cap");
        attrValue_.append(buf_, pos_, good);
        outputBytes_ += good;
        if (outputBytes_ > limits_.maxOutputBytes)
            return fail(ParseError::OutputLimit, pos_,
                        "decoded output exceeds limit");
        advance(good);
        if (good < run) {
            mark_ = pos_;
            incomplete_ = true;
            return true;
        }
    }
    mark_ = pos_;
    incomplete_ = true; // waiting for closing quote
    return true;
}

bool StreamingParser::stAttrUnquoted() {
    while (pos_ < buf_.size()) {
        char c = buf_[pos_];
        if (isSpace(c) || c == '>') break;
        if (c == '&') {
            decodeEntityAt(pos_, true);
            if (err_) return false;
            if (incomplete_) return true; // wait for rest of the entity
            continue;
        }
        if (c == '<' || c == '"' || c == '\'') {
            return fail(ParseError::InvalidChar, pos_,
                        "illegal character in unquoted attribute value");
        }
        if (attrValue_.size() + 1 > limits_.maxAttributeValue)
            return fail(ParseError::AttributeValueLimit, pos_,
                        "attribute value exceeds length cap");
        attrValue_.push_back(c);
        ++outputBytes_;
        advance(1);
    }
    if (pos_ >= buf_.size()) {
        mark_ = pos_;
        incomplete_ = true;
        return true;
    }
    if (attrs_.size() >= limits_.maxAttributes)
        return fail(ParseError::AttributeLimit, mark_,
                    "too many attributes on element");
    for (auto& a : attrs_)
        if (a.name == attrName_)
            return fail(ParseError::DuplicateAttribute, mark_,
                        "duplicate attribute '" + attrName_ + "'");
    attrs_.push_back({attrName_, attrValue_});
    ++stats_.attributes;
    attrName_.clear();
    attrValue_.clear();
    state_ = State::StartTagBody;
    return true;
}

bool StreamingParser::stEndTagName() {
    size_t p = pos_;
    while (p < buf_.size() && isNameChar(buf_[p])) ++p;
    if (p == buf_.size()) {
        if (p - mark_ > limits_.maxToken)
            return fail(ParseError::TokenLimit, mark_, "end tag name too long");
        incomplete_ = true;
        return true;
    }
    tagName_.assign(buf_, mark_, p - mark_);
    if (!validateNameBytes(tagName_))
        return fail(ParseError::InvalidUtf8, mark_,
                     "malformed UTF-8 in end tag name");
    advance(p - pos_);
    state_ = State::EndTagBody;
    return true;
}

bool StreamingParser::stEndTagBody() {
    while (pos_ < buf_.size() && isSpace(buf_[pos_])) advance(1);
    if (pos_ >= buf_.size()) {
        mark_ = pos_;
        incomplete_ = true;
        return true;
    }
    if (buf_[pos_] != '>')
        return fail(ParseError::InvalidChar, pos_,
                     "expected '>' to close end tag, got '" +
                         std::string(1, buf_[pos_]) + "'");
    advance(1);
    closeElement(tagName_, pos_);
    tagName_.clear();
    state_ = State::Content;
    return !err_;
}

bool StreamingParser::stComment() {
    size_t p = pos_;
    while (p < buf_.size()) {
        if (p + 2 < buf_.size() && buf_[p] == '-' && buf_[p + 1] == '-') {
            if (buf_[p + 2] == '>') {
                if (p > pos_) {
                    bool ok = true;
                    size_t good = validateTextRun(
                        buf_.data() + pos_, p - pos_, html_, ok);
                    if (!ok)
                        return fail(ParseError::InvalidUtf8, pos_ + good,
                                    "malformed UTF-8 in comment");
                    if (good > 0)
                        handler_.onComment(
                            std::string_view(buf_.data() + pos_, good));
                    advance(good);
                    if (good < p - pos_) {
                        mark_ = pos_;
                        incomplete_ = true;
                        return true;
                    }
                }
                advance(3);
                ++stats_.comments;
                state_ = State::Content;
                return true;
            }
            // '--' not followed by '>'
            if (p + 3 < buf_.size() && buf_[p + 2] == '!' &&
                buf_[p + 3] == '>') {
                return fail(ParseError::InvalidComment, p,
                            "'--!>' is not a legal comment close");
            }
            if (!html_)
                return fail(ParseError::InvalidComment, p,
                            "'--' is not allowed inside XML comments");
            ++p; // HTML: tolerate and keep scanning
            continue;
        }
        ++p;
    }
    // Stream everything except a possible trailing '-' / "--" / "--!" tail.
    size_t hold = 0;
    if (!buf_.empty() && buf_[buf_.size() - 1] == '-') hold = 1;
    if (buf_.size() >= 2 && buf_[buf_.size() - 2] == '-' &&
        buf_[buf_.size() - 1] == '-')
        hold = 2;
    size_t end = buf_.size() - hold;
    if (end > pos_) {
        bool ok = true;
        size_t good =
            validateTextRun(buf_.data() + pos_, end - pos_, html_, ok);
        if (!ok)
            return fail(ParseError::InvalidUtf8, pos_ + good,
                        "malformed UTF-8 in comment");
        if (good > 0)
            handler_.onComment(std::string_view(buf_.data() + pos_, good));
        advance(good);
        if (good < end - pos_) {
            mark_ = pos_;
            incomplete_ = true;
            return true;
        }
    }
    mark_ = pos_;
    incomplete_ = true;
    return true;
}

bool StreamingParser::stCData() {
    size_t close = buf_.find("]]>", pos_);
    if (close == std::string::npos) {
        // Emit all but a possible ']' / ']]' tail.
        size_t hold = 0;
        if (!buf_.empty() && buf_[buf_.size() - 1] == ']') hold = 1;
        if (buf_.size() >= 2 && buf_[buf_.size() - 2] == ']' &&
            buf_[buf_.size() - 1] == ']')
            hold = 2;
        size_t end = buf_.size() - hold;
        if (end > pos_) {
            bool ok = true;
            size_t good =
                validateTextRun(buf_.data() + pos_, end - pos_, html_, ok);
            if (!ok)
                return fail(ParseError::InvalidUtf8, pos_ + good,
                            "malformed UTF-8 in CDATA section");
            if (good > 0)
                handler_.onCData(std::string_view(buf_.data() + pos_, good));
            advance(good);
            if (good < end - pos_) {
                mark_ = pos_;
                incomplete_ = true;
                return true;
            }
        }
        mark_ = pos_;
        incomplete_ = true;
        return true;
    }
    bool ok = true;
    size_t good =
        validateTextRun(buf_.data() + pos_, close - pos_, html_, ok);
    if (!ok)
        return fail(ParseError::InvalidUtf8, pos_ + good,
                    "malformed UTF-8 in CDATA section");
    if (good > 0)
        handler_.onCData(std::string_view(buf_.data() + pos_, good));
    if (good < close - pos_) {
        mark_ = pos_ + good;
        incomplete_ = true;
        return true;
    }
    advance(close - pos_);
    advance(3); // skip "]]>"
    ++stats_.cdataSections;
    state_ = State::Content;
    return true;
}

bool StreamingParser::stPI() {
    // Phase 1: read the target name into piTarget_ (possibly across chunks).
    if (!piTargetDone_) {
        size_t p = pos_;
        while (p < buf_.size() && isNameChar(buf_[p])) ++p;
        if (p == buf_.size()) {
            // Whole retained run is name bytes: accumulate and wait.
            piTarget_.append(buf_, pos_, p - pos_);
            if (piTarget_.size() > limits_.maxToken)
                return fail(ParseError::TokenLimit, mark_,
                            "PI target too long");
            advance(p - pos_);
            mark_ = pos_;
            incomplete_ = true;
            return true;
        }
        if (!isSpace(buf_[p]) &&
            !(buf_[p] == '?' && p + 1 < buf_.size() &&
              buf_[p + 1] == '>')) {
            return fail(ParseError::InvalidPI, p,
                        "illegal character in PI target");
        }
        piTarget_.append(buf_, pos_, p - pos_);
        if (piTarget_.size() > limits_.maxToken)
            return fail(ParseError::TokenLimit, mark_, "PI target too long");
        if (!validateNameBytes(piTarget_))
            return fail(ParseError::InvalidUtf8, mark_,
                        "malformed UTF-8 in PI target");
        advance(p - pos_);
        piTargetDone_ = true;
    }

    // Phase 2: accumulate the body until "?>". A trailing '?' (or the whole
    // missing close) is held back so a "?>" split across chunks still closes.
    size_t close = buf_.find("?>", pos_);
    if (close == std::string::npos) {
        size_t end = buf_.size();
        size_t hold = (end > pos_ && buf_[end - 1] == '?') ? 1 : 0;
        size_t safeEnd = end - hold;
        if (tokenBody_.size() + (safeEnd - pos_) > limits_.maxToken)
            return fail(ParseError::TokenLimit, mark_, "PI body too long");
        tokenBody_.append(buf_, pos_, safeEnd - pos_);
        advance(safeEnd - pos_);
        mark_ = pos_;
        incomplete_ = true;
        return true;
    }
    tokenBody_.append(buf_, pos_, close - pos_);
    advance(close - pos_);
    advance(2); // "?>"
    // Trim leading/trailing spaces of the body for a clean event.
    size_t b = 0, e = tokenBody_.size();
    while (b < e && isSpace(tokenBody_[b])) ++b;
    while (e > b && isSpace(tokenBody_[e - 1])) --e;
    handler_.onProcessingInstruction(
        piTarget_, std::string_view(tokenBody_.data() + b, e - b));
    ++stats_.processingInstructions;
    piTarget_.clear();
    tokenBody_.clear();
    piTargetDone_ = false;
    state_ = State::Content;
    return true;
}

bool StreamingParser::stDeclaration() {
    // Bracket-aware scan so a '>' inside a DOCTYPE internal subset is ignored.
    size_t p = pos_;
    int depth = bracketDepth_;
    while (p < buf_.size()) {
        char c = buf_[p];
        if (c == '[') ++depth;
        else if (c == ']') depth = std::max(0, depth - 1);
        else if (c == '>' && depth == 0) break;
        ++p;
    }
    bracketDepth_ = depth;
    if (p == buf_.size()) {
        if (tokenBody_.size() + (buf_.size() - pos_) > limits_.maxToken)
            return fail(ParseError::TokenLimit, mark_,
                        "declaration body too long");
        tokenBody_.append(buf_, pos_, buf_.size() - pos_);
        advance(buf_.size() - pos_);
        mark_ = pos_;
        incomplete_ = true;
        return true;
    }    tokenBody_.append(buf_, pos_, p - pos_);
    advance(p - pos_);
    advance(1); // '>'
    handler_.onDeclaration(tokenBody_);
    tokenBody_.clear();
    bracketDepth_ = 0;
    state_ = State::Content;
    return true;
}

// ---------------------------------------------------------------------------
// Element stack management
// ---------------------------------------------------------------------------
void StreamingParser::completeStartTag(bool selfClosing) {
    if (depth_ >= limits_.maxDepth) {
        fail(ParseError::DepthExceeded, mark_ == kNoMark ? pos_ : mark_,
             "nesting depth limit of " +
                 std::to_string(limits_.maxDepth) + " exceeded");
        return;
    }
    std::string emittedName = tagName_;
    if (html_) asciiLower(emittedName);

    handler_.onStartElement(emittedName, attrs_);
    ++stats_.elementsStarted;
    ++depth_;
    stats_.maxElementDepth = std::max(stats_.maxElementDepth, depth_);

    bool voidLike = selfClosing || (html_ && isHtmlVoid(emittedName));
    if (!voidLike) {
        stack_.push_back(emittedName);
    } else {
        handler_.onEndElement(emittedName, true);
        ++stats_.elementsEnded;
    }
    tagName_.clear();
    attrs_.clear();
    state_ = State::Content;
}

void StreamingParser::closeElement(std::string_view name, size_t idx) {
    std::string wanted(name);
    if (html_) asciiLower(wanted);

    if (stack_.empty()) {
        if (html_) return; // stray end tag: ignore leniently
        fail(ParseError::TagMismatch, idx,
             "end tag </" + wanted + "> has no matching start tag");
        return;
    }
    if (stack_.back() == wanted) {
        handler_.onEndElement(stack_.back(), false);
        ++stats_.elementsEnded;
        stack_.pop_back();
        --depth_;
        return;
    }
    if (html_) {
        // Best effort: find a matching open element and auto-close in between.
        for (size_t i = stack_.size(); i-- > 0;) {
            if (stack_[i] == wanted) {
                while (stack_.size() > i) {
                    handler_.onEndElement(stack_.back(), false);
                    ++stats_.elementsEnded;
                    stack_.pop_back();
                    --depth_;
                }
                return;
            }
        }
        return; // no match: ignore stray end tag
    }
    fail(ParseError::TagMismatch, idx,
         "expected </" + stack_.back() + ">, got </" + wanted + ">");
}

} // namespace streampull
