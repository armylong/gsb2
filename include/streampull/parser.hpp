// Streaming XML/HTML fragment parser with bounded memory.
// SPDX-License-Identifier: MIT
#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <string>
#include <string_view>
#include <vector>

namespace streampull {

// ---------------------------------------------------------------------------
// Data model
// ---------------------------------------------------------------------------

struct Attribute {
    std::string name;
    std::string value; // fully decoded (entities expanded)
};

enum class NodeKind {
    Element,
    Text,
    CData,
    Comment,
    ProcessingInstruction,
    Declaration,
};

enum class ParseError {
    None = 0,
    UnexpectedEof,          // document ended inside a token
    InvalidUtf8,            // malformed byte sequence (XML mode)
    InvalidChar,            // character illegal at this position
    InvalidName,            // malformed element/attribute/PI name
    InvalidEntity,          // unknown or malformed entity reference
    EntityLimit,            // too many entity references
    ExpansionLimit,         // decoded output exceeds cap (entity bomb defence)
    UnquotedAttribute,      // attribute value not quoted where required
    DuplicateAttribute,
    TagMismatch,            // end tag does not match open elements
    DepthExceeded,
    AttributeLimit,
    AttributeValueLimit,
    TokenLimit,             // name / PI / declaration too long
    BufferLimit,            // retained buffer exceeds cap (oversized token)
    OutputLimit,            // total decoded output exceeds cap
    InvalidComment,         // '--' inside a comment (XML mode)
    InvalidCData,
    InvalidPI,
    InvalidDeclaration,
    Aborted,                // handler requested abort
};

struct ParseErrorInfo {
    ParseError code = ParseError::None;
    uint64_t offset = 0; // absolute byte offset from start of stream
    uint32_t line = 0;   // 1-based
    uint32_t column = 0; // 1-based, byte based
    std::string message;

    explicit operator bool() const { return code != ParseError::None; }
};

// All limits are hard caps; hitting one stops the parser with an error.
struct Limits {
    // Max bytes retained while waiting for a token to complete. A single
    // token (tag, entity, ...) larger than this is rejected.
    size_t bufferBytes = 1u << 20; // 1 MiB
    size_t maxDepth = 64;
    size_t maxAttributes = 128;
    size_t maxAttributeValue = 1u << 16; // 64 KiB decoded
    size_t maxToken = 1u << 16;          // names, PI/decl bodies
    size_t maxEntities = 200'000;
    size_t maxOutputBytes = 64ull << 20; // decoded text + attr values
    size_t maxSubtreeBytes = 8ull << 20; // extracted subtree (extractor)
};

struct ParseStats {
    uint64_t bytesIn = 0;
    uint64_t elementsStarted = 0;
    uint64_t elementsEnded = 0;
    uint64_t attributes = 0;
    uint64_t entitiesDecoded = 0;
    uint64_t textBytesEmitted = 0;
    uint64_t comments = 0;
    uint64_t cdataSections = 0;
    uint64_t processingInstructions = 0;
    uint32_t maxElementDepth = 0;
    size_t retainedBytesPeak = 0;
};

// ---------------------------------------------------------------------------
// SAX-style handler.
//
// All string_views reference parser-owned storage and are only valid for the
// duration of the call. A single logical text node / CDATA section / comment
// may be delivered through several calls when it spans input chunks; adjacent
// calls must be concatenated by the handler.
// ---------------------------------------------------------------------------
class ParseHandler {
public:
    virtual ~ParseHandler() = default;

    virtual void onStartElement(std::string_view name,
                                const std::vector<Attribute>& attrs) {
        (void)name; (void)attrs;
    }
    // selfClosing == true for '<x/>'; HTML void elements synthesize an end
    // event with selfClosing == true as well.
    virtual void onEndElement(std::string_view name, bool selfClosing) {
        (void)name; (void)selfClosing;
    }
    virtual void onText(std::string_view text) { (void)text; }
    virtual void onCData(std::string_view raw) { (void)raw; }
    virtual void onComment(std::string_view text) { (void)text; }
    virtual void onProcessingInstruction(std::string_view target,
                                         std::string_view body) {
        (void)target; (void)body;
    }
    virtual void onDeclaration(std::string_view body) { (void)body; }

    // A handler may set this to make the parser stop; reason() is surfaced.
    bool aborted = false;
    std::string abortReason;
};

// ---------------------------------------------------------------------------
// StreamingParser
//
// Feed arbitrary byte chunks; every feed() parses everything that can be
// parsed and retains only an incomplete tail. Splitting the input at ANY
// position (mid tag-name, mid entity, mid closing delimiter, ...) yields the
// same event stream as feeding it whole.
// ---------------------------------------------------------------------------
class StreamingParser {
public:
    StreamingParser(ParseHandler& handler, Limits limits = {},
                    bool htmlMode = false);

    bool feed(const char* data, size_t len);
    bool feed(std::string_view chunk) { return feed(chunk.data(), chunk.size()); }

    // Call after the final chunk. Reports UnexpectedEof when a token is
    // unterminated, or any pending parser error.
    bool finish();

    const ParseErrorInfo& error() const { return err_; }
    const ParseStats& stats() const { return stats_; }
    bool htmlMode() const { return html_; }
    const Limits& limits() const { return limits_; }

    // Reuse the instance for a new stream.
    void reset();

private:
    enum class State {
        Bom,
        Content,
        TagStart,
        StartTagName,
        StartTagBody,
        AttrName,
        AfterAttrName,
        AttrEquals,
        AttrQuoted,
        AttrUnquoted,
        EndTagName,
        EndTagBody,
        Comment,
        CData,
        PI,
        Declaration,
    };

    // Pump everything parseable out of buf_.
    void pump();
    void compact(); // drop consumed prefix, adjust markers
    void advance(size_t n);
    bool fail(ParseError code, size_t idx, std::string msg);
    bool checkCapacity(size_t need) const; // retained buffer cap
    void emitText(std::string_view s);
    void decodeEntityAt(size_t amp, bool inAttribute);

    // State handlers: return false on error, set incomplete_ when the token
    // needs more bytes (caller must stop and retain).
    bool stBom();
    bool stContent();
    bool stTagStart();
    bool stStartTagName();
    bool stStartTagBody();
    bool stAttrName();
    bool stAfterAttrName();
    bool stAttrEquals();
    bool stAttrQuoted();
    bool stAttrUnquoted();
    bool stEndTagName();
    bool stEndTagBody();
    bool stComment();
    bool stCData();
    bool stPI();
    bool stDeclaration();

    void completeStartTag(bool selfClosing);
    void closeElement(std::string_view name, size_t idx);

    ParseHandler& handler_;
    Limits limits_;
    bool html_;

    std::string buf_;
    size_t pos_ = 0;
    bool incomplete_ = false;

    State state_ = State::Bom;
    size_t mark_ = static_cast<size_t>(-1); // buf index of token start

    // stream position of buf_[0]
    uint64_t baseOffset_ = 0;
    uint32_t line_ = 1, col_ = 1;

    std::vector<std::string> stack_;
    uint32_t depth_ = 0;

    // start-tag / attribute accumulation
    std::string tagName_;
    std::vector<Attribute> attrs_;
    std::string attrName_;
    std::string attrValue_;
    char quote_ = 0;

    // PI / declaration accumulation (small, capped tokens)
    std::string piTarget_;
    std::string tokenBody_;
    bool piTargetDone_ = false; // PI target name fully read; body follows
    int bracketDepth_ = 0;      // DOCTYPE internal subset

    // entity / output accounting
    uint64_t entityCount_ = 0;
    uint64_t outputBytes_ = 0;

    ParseStats stats_;
    ParseErrorInfo err_;
};

} // namespace streampull
