// Unit tests for the streaming parser and path extractor.
// SPDX-License-Identifier: MIT
#include "streampull/extractor.hpp"
#include "streampull/parser.hpp"

#include <cassert>
#include <cstdio>
#include <random>
#include <sstream>

using namespace streampull;

namespace {

int g_failures = 0;
int g_checks = 0;

#define CHECK(cond)                                                          \
    do {                                                                     \
        ++g_checks;                                                          \
        if (!(cond)) {                                                       \
            ++g_failures;                                                    \
            std::printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond);      \
        }                                                                    \
    } while (0)

#define CHECK_EQ(a, b)                                                       \
    do {                                                                     \
        ++g_checks;                                                          \
        if (!((a) == (b))) {                                                 \
            ++g_failures;                                                    \
            std::printf("FAIL %s:%d  %s == %s\n", __FILE__, __LINE__, #a,   \
                        #b);                                                 \
        }                                                                    \
    } while (0)

// ---------------------------------------------------------------------------
// Trace collector: records every event as a deterministic string. Adjacent
// text/cdata/comment events are coalesced so chunk boundaries cannot affect
// the trace (the parser is allowed to split one node into several calls).
// ---------------------------------------------------------------------------
class Tracer : public ParseHandler {
public:
    void onStartElement(std::string_view name,
                        const std::vector<Attribute>& attrs) override {
        flushPending();
        std::string ev = "S:" + std::string(name);
        for (const auto& a : attrs)
            ev += " [" + a.name + "=" + a.value + "]";
        trace.push_back(ev);
    }
    void onEndElement(std::string_view name, bool selfClosing) override {
        flushPending();
        trace.push_back(std::string("E:") + std::string(name) +
                        (selfClosing ? "(self)" : ""));
    }
    void onText(std::string_view text) override {
        if (pendingKind != 'T') flushPending();
        pendingKind = 'T';
        pending += text;
    }
    void onCData(std::string_view raw) override {
        if (pendingKind != 'C') flushPending();
        pendingKind = 'C';
        pending += raw;
    }
    void onComment(std::string_view text) override {
        if (pendingKind != 'M') flushPending();
        pendingKind = 'M';
        pending += text;
    }
    void onProcessingInstruction(std::string_view target,
                                 std::string_view body) override {
        flushPending();
        trace.push_back("PI:" + std::string(target) + ":" +
                        std::string(body));
    }
    void onDeclaration(std::string_view body) override {
        flushPending();
        trace.push_back("D:" + std::string(body));
    }

    std::vector<std::string> trace;

private:
    void flushPending() {
        if (pendingKind) {
            trace.push_back(std::string(1, pendingKind) + ":" + pending);
            pending.clear();
            pendingKind = 0;
        }
    }
    std::string pending;
    char pendingKind = 0;

public:
    void finish() { flushPending(); }
};

std::string runWhole(std::string_view xml, bool html = false,
                     Limits limits = {}) {
    Tracer t;
    StreamingParser p(t, limits, html);
    bool ok = p.feed(xml) && p.finish();
    t.finish();
    std::ostringstream os;
    os << (ok ? "OK" : ("ERR:" + p.error().message)) << "\n";
    for (auto& e : t.trace) os << e << "\n";
    return os.str();
}

// Feed every possible 1..k chunk size; traces must all match the whole-feed.
// For documents that are supposed to fail, compare the error code/position
// instead, since events emitted before the failure are allowed to differ.
void checkAllSplits(std::string_view xml, bool html = false,
                    size_t maxChunk = 8) {
    Tracer t0;
    StreamingParser p0(t0, {}, html);
    bool refOk = p0.feed(xml) && p0.finish();
    t0.finish();
    std::string ref;
    if (refOk) {
        ref = "OK\n";
        for (auto& e : t0.trace) ref += e + "\n";
    } else {
        ref = "ERR:" + std::to_string(static_cast<int>(p0.error().code)) +
              "@" + std::to_string(p0.error().offset) + ":" +
              std::to_string(p0.error().line) + "," +
              std::to_string(p0.error().column);
    }
    for (size_t k = 1; k <= maxChunk; ++k) {
        Tracer t;
        StreamingParser p(t, {}, html);
        bool ok = true;
        for (size_t i = 0; i < xml.size() && ok; i += k)
            ok = p.feed(xml.substr(i, k));
        if (ok) ok = p.finish();
        t.finish();
        std::string got;
        if (ok) {
            got = "OK\n";
            for (auto& e : t.trace) got += e + "\n";
        } else {
            got = "ERR:" + std::to_string(static_cast<int>(p.error().code)) +
                  "@" + std::to_string(p.error().offset) + ":" +
                  std::to_string(p.error().line) + "," +
                  std::to_string(p.error().column);
        }
        ++g_checks;
        if (got != ref) {
            ++g_failures;
            std::printf("FAIL split k=%zu\nref=%s\ngot=%s\n", k, ref.c_str(),
                        got.c_str());
        }
    }
}

// ---------------------------------------------------------------------------
void testBasicElements() {
    Tracer t;
    StreamingParser p(t);
    CHECK(p.feed(R"(<root><a x="1">hello</a><b/></root>)"));
    CHECK(p.finish());
    t.finish();
    CHECK_EQ(t.trace.size(), 7u);
    CHECK_EQ(t.trace[0], "S:root");
    CHECK_EQ(t.trace[1], "S:a [x=1]");
    CHECK_EQ(t.trace[2], "T:hello");
    CHECK_EQ(t.trace[3], "E:a");
    CHECK_EQ(t.trace[4], "S:b");
    CHECK_EQ(t.trace[5], "E:b(self)");
    CHECK_EQ(t.trace[6], "E:root");
}

void testEntities() {
    checkAllSplits(R"(<x>a &amp; b &#65; &#x42; &lt;&gt;&quot;&apos;&copy;</x>)");
    Tracer t;
    StreamingParser p(t);
    CHECK(p.feed("<x>a &amp; b &#65; &#x42; &lt;&gt;&quot;&apos;</x>"));
    CHECK(p.finish());
    t.finish();
    CHECK_EQ(t.trace[1], "T:a & b A B <>\"'");

    // Numeric entity split mid-sequence across many chunks.
    checkAllSplits("<x>&#x20AC;&#8364;&#128512;</x>");
    {
        Tracer t2;
        StreamingParser p2(t2);
        CHECK(p2.feed("<x>&#128512;</x>"));
        CHECK(p2.finish());
        t2.finish();
        CHECK_EQ(t2.trace[1], std::string("T:") + "\xF0\x9F\x98\x80");
    }

    // Unknown entity: error in XML, literal in HTML.
    {
        Tracer t3;
        StreamingParser p3(t3);
        CHECK(!p3.feed("<x>&bogus;</x>"));
        CHECK(p3.error().code == ParseError::InvalidEntity);
    }
    {
        Tracer t4;
        StreamingParser p4(t4, {}, true);
        CHECK(p4.feed("<x>&bogus; a & b</x>"));
        CHECK(p4.finish());
        t4.finish();
        CHECK_EQ(t4.trace[1], "T:&bogus; a & b");
    }

    // Numeric out of range / malformed.
    {
        Tracer t5;
        StreamingParser p5(t5);
        CHECK(!p5.feed("<x>&#xFFFFFFFF;</x>"));
        CHECK(p5.error().code == ParseError::InvalidEntity);
    }
    {
        Tracer t6;
        StreamingParser p6(t6);
        CHECK(!p6.feed("<x>&#12z;</x>"));
        CHECK(p6.error().code == ParseError::InvalidEntity);
    }
}

void testCData() {
    // CDATA containing markup, entities and a ']' / ']]' sequence that is
    // NOT a close (no '>' immediately after).
    std::string doc =
        "<root><![CDATA[raw <text> &amp; ]] > still ]] end]]>"
        "<![CDATA[x]]></root>";
    checkAllSplits(doc);
    Tracer t;
    StreamingParser p(t);
    CHECK(p.feed(doc));
    CHECK(p.finish());
    t.finish();
    bool foundRaw = false;
    for (auto& e : t.trace)
        if (e.rfind("C:", 0) == 0) {
            if (e.find("&amp;") != std::string::npos) foundRaw = true;
        }
    CHECK(foundRaw);

    // CDATA split exactly through the closing ]]> at every offset.
    checkAllSplits("<r><![CDATA[abc]]></r>");
    checkAllSplits("<r><![CDATA[]]></r>"); // empty cdata
    checkAllSplits("<r><![CDATA[]]&gt;]]></r>");
    checkAllSplits("<r>a<![CDATA[b]]>c</r>");
    checkAllSplits("<r><![CDATA[one]]><![CDATA[two]]></r>");
}

void testComments() {
    checkAllSplits("<r><!-- a -- b --><!--cdata-like <x> &amp;--></r>");
    Tracer t;
    StreamingParser p(t, {}, true); // HTML tolerates '--' inside
    CHECK(p.feed("<!-- a -- b -->"));
    CHECK(p.finish());
    t.finish();
    CHECK_EQ(t.trace[0], "M: a -- b ");

    Tracer t2;
    StreamingParser p2(t2); // XML rejects '--' inside
    CHECK(!p2.feed("<!-- a -- b -->"));
    CHECK(p2.error().code == ParseError::InvalidComment);
}

void testPIAndDeclaration() {
    checkAllSplits(R"(<?xml version="1.0"?><r><?app do="it" ?><!DOCTYPE x [<!ELEMENT y EMPTY>]></r>)");
    Tracer t;
    StreamingParser p(t);
    CHECK(p.feed(R"(<?xml version="1.0"?><r><?app do="it"?></r>)"));
    CHECK(p.finish());
    t.finish();
    CHECK_EQ(t.trace[0], R"(PI:xml:version="1.0")");
    CHECK_EQ(t.trace[2], R"(PI:app:do="it")");

    Tracer t2;
    StreamingParser p2(t2);
    CHECK(p2.feed("<!DOCTYPE root [<!ENTITY x 'y'>]><root/>"));
    CHECK(p2.finish());
    t2.finish();
    CHECK_EQ(t2.trace[0], "D:DOCTYPE root [<!ENTITY x 'y'>]");
}

void testAttributes() {
    // Nested quotes and entities inside values.
    checkAllSplits(R"(<x a="he said &quot;hi&apos;" b='single "q"' c=""/>)");
    Tracer t;
    StreamingParser p(t);
    CHECK(p.feed(R"(<x a="he said &quot;hi&apos;" b='single "q"' c=""/>)"));
    CHECK(p.finish());
    t.finish();
    CHECK_EQ(t.trace[0], R"(S:x [a=he said "hi'] [b=single "q"] [c=])");

    // Duplicate attribute.
    Tracer t2;
    StreamingParser p2(t2);
    CHECK(!p2.feed("<x a='1' a='2'/>"));
    CHECK(p2.error().code == ParseError::DuplicateAttribute);

    // HTML unquoted and minimized attributes.
    Tracer t3;
    StreamingParser p3(t3, {}, true);
    CHECK(p3.feed("<input disabled value=hello>"));
    CHECK(p3.finish());
    t3.finish();
    CHECK_EQ(t3.trace[0], "S:input [disabled=disabled] [value=hello]");
    CHECK_EQ(t3.trace[1], "E:input(self)");

    // XML requires quotes.
    Tracer t4;
    StreamingParser p4(t4);
    CHECK(!p4.feed("<x a=1/>"));
    CHECK(p4.error().code == ParseError::UnquotedAttribute);

    // '<' inside a quoted value is illegal.
    Tracer t5;
    StreamingParser p5(t5);
    CHECK(!p5.feed(R"(<x a="a<b"/>)"));
    CHECK(p5.error().code == ParseError::InvalidChar);
}

void testSplitFuzz() {
    // Random splits: event trace must be identical regardless of chunking.
    const std::string docs[] = {
        "<root><a>text &amp; text</a><b x='1' y=\"2\">hi</b></root>",
        "<r><!-- c --><![CDATA[d & d]]><?p b?><n/></r>",
        "<a><b><c><d>&#65;&#66;&#67;</d></c></b></a>",
        "<r t=\"a&quot;b\" u='x&amp;y'/>",
        "<r>mix<![CDATA[ ]] ]]>end</r>",
        "<r>\n  <a>  whitespace  </a>\n</r>",
    };
    std::mt19937 rng(42);
    for (const auto& doc : docs) {
        std::string ref = runWhole(doc);
        for (int trial = 0; trial < 200; ++trial) {
            Tracer t;
            StreamingParser p(t);
            size_t i = 0;
            bool ok = true;
            while (i < doc.size() && ok) {
                size_t step = 1 + rng() % 7;
                ok = p.feed(doc.data() + i, std::min(step, doc.size() - i));
                i += step;
            }
            if (ok) ok = p.finish();
            t.finish();
            std::ostringstream os;
            os << (ok ? "OK" : ("ERR:" + p.error().message)) << "\n";
            for (auto& e : t.trace) os << e << "\n";
            ++g_checks;
            if (os.str() != ref) {
                ++g_failures;
                std::printf("FAIL fuzz trial=%d\n%s", trial, os.str().c_str());
                break;
            }
        }
    }
}

void testLimits() {
    Limits l;
    l.maxDepth = 4;
    {
        Tracer t;
        StreamingParser p(t, l);
        CHECK(!p.feed("<a><b><c><d><e/></e></d></c></b></a>"));
        CHECK(p.error().code == ParseError::DepthExceeded);
    }
    l = Limits{};
    l.maxAttributes = 2;
    {
        Tracer t;
        StreamingParser p(t, l);
        CHECK(!p.feed("<x a='1' b='2' c='3'/>"));
        CHECK(p.error().code == ParseError::AttributeLimit);
    }
    l = Limits{};
    l.maxAttributeValue = 5;
    {
        Tracer t;
        StreamingParser p(t, l);
        CHECK(!p.feed("<x a='123456'/>"));
        CHECK(p.error().code == ParseError::AttributeValueLimit);
    }
    l = Limits{};
    l.bufferBytes = 16;
    {
        Tracer t;
        StreamingParser p(t, l);
        // A single token larger than the retained buffer.
        CHECK(!p.feed("<abcdefghijklmnopqrstuvwxyz/>"));
        CHECK(p.error().code == ParseError::BufferLimit);
    }
    l = Limits{};
    l.maxEntities = 3;
    {
        Tracer t;
        StreamingParser p(t, l);
        CHECK(!p.feed("<x>&amp;&amp;&amp;&amp;</x>"));
        CHECK(p.error().code == ParseError::EntityLimit);
    }
    l = Limits{};
    l.maxOutputBytes = 6;
    {
        Tracer t;
        StreamingParser p(t, l);
        CHECK(!p.feed("<x>&amp;&amp;&amp;&amp;&amp;&amp;&amp;</x>"));
        CHECK(p.error().code == ParseError::ExpansionLimit ||
              p.error().code == ParseError::OutputLimit);
    }
}

void testErrorsAndPositions() {
    {
        Tracer t;
        StreamingParser p(t);
        CHECK(p.feed("<root>\n  <a>ok</a>\n  <b>"));
        CHECK(!p.finish());
        CHECK(p.error().code == ParseError::UnexpectedEof);
        CHECK_EQ(p.error().line, 3u);
    }
    {
        Tracer t;
        StreamingParser p(t);
        CHECK(!p.feed("<root><a></b></root>"));
        CHECK(p.error().code == ParseError::TagMismatch);
        CHECK(p.error().offset > 0);
        CHECK(p.error().line >= 1 && p.error().column >= 1);
    }
    {
        // Same error reached through 1-byte chunks: position must be identical.
        Tracer t1, t2;
        StreamingParser p1(t1), p2(t2);
        std::string doc = "<root>\n<a></b></root>";
        p1.feed(doc);
        for (char c : doc) p2.feed(&c, 1);
        CHECK_EQ(p1.error().offset, p2.error().offset);
        CHECK_EQ(p1.error().line, p2.error().line);
        CHECK_EQ(p1.error().column, p2.error().column);
    }
    {
        Tracer t;
        StreamingParser p(t);
        CHECK(!p.feed("<root><a></root>"));
        CHECK(p.error().code == ParseError::TagMismatch);
    }
    {
        // Invalid UTF-8.
        Tracer t;
        StreamingParser p(t);
        CHECK(!p.feed(std::string("<x>\xFF\xFE</x>")));
        CHECK(p.error().code == ParseError::InvalidUtf8);
    }
    {
        // HTML auto-closes on mismatched end tag instead of failing.
        Tracer t;
        StreamingParser p(t, {}, true);
        CHECK(p.feed("<div><span>x</div>"));
        CHECK(p.finish());
        t.finish();
        bool sawSpanEnd = false;
        for (auto& e : t.trace)
            if (e == "E:span") sawSpanEnd = true;
        CHECK(sawSpanEnd);
    }
    {
        // Stray end tag is an error in XML, ignored in HTML.
        Tracer t1;
        StreamingParser p1(t1);
        CHECK(!p1.feed("</nope>"));
        Tracer t2;
        StreamingParser p2(t2, {}, true);
        CHECK(p2.feed("</nope>"));
        CHECK(p2.finish());
    }
}

void testPathExtraction() {
    std::string doc =
        "<catalog>"
        "<book id='1'><title>A &amp; B</title><meta><k>v</k></meta></book>"
        "<book id='2'><title>C</title></book>"
        "<other><book id='3'><title>D</title></book></other>"
        "</catalog>";

    PathExtractor ex;
    std::string err;
    CHECK(ex.addPath("/catalog/book", err));
    StreamingParser p(ex);
    CHECK(p.feed(doc));
    CHECK(p.finish());
    auto results = ex.takeResults();
    CHECK_EQ(results.size(), 2u); // deep /catalog/book only, not /catalog/other/book
    CHECK_EQ(results[0]->name, "book");
    CHECK_EQ(results[0]->attributes[0].value, "1");
    CHECK_EQ(results[0]->children.size(), 2u);
    CHECK_EQ(results[0]->children[0]->name, "title");
    CHECK_EQ(results[0]->children[0]->children[0]->text, "A & B");
    // meta subtree retained whole
    CHECK_EQ(results[0]->children[1]->name, "meta");
    CHECK_EQ(results[0]->children[1]->children[0]->name, "k");
    CHECK_EQ(results[1]->attributes[0].value, "2");

    // Wildcard path.
    {
        PathExtractor e2;
        CHECK(e2.addPath("/catalog/*/title", err));
        StreamingParser p2(e2);
        CHECK(p2.feed(doc));
        CHECK(p2.finish());
        auto r = e2.takeResults();
        CHECK_EQ(r.size(), 2u);
        CHECK_EQ(r[0]->children[0]->text, "A & B");
        CHECK_EQ(r[1]->children[0]->text, "C");
    }

    // Serialization round trip of a subtree.
    {
        PathExtractor e3;
        CHECK(e3.addPath("/catalog/book", err));
        StreamingParser p3(e3);
        CHECK(p3.feed(doc));
        CHECK(p3.finish());
        auto r = e3.takeResults();
        std::string s = serialize(*r[0]);
        CHECK(s.find("<title>A &amp; B</title>") != std::string::npos);
        CHECK(s.find("<meta>") != std::string::npos);
        CHECK(s.find("</book>") != std::string::npos);
    }

    // Extraction under arbitrary chunking gives identical serializations.
    {
        std::string ref;
        {
            PathExtractor e;
            e.addPath("/catalog/book", err);
            StreamingParser pp(e);
            pp.feed(doc);
            pp.finish();
            for (auto& n : e.results()) ref += serialize(*n) + "\n";
        }
        for (size_t k = 1; k <= 9; ++k) {
            PathExtractor e;
            e.addPath("/catalog/book", err);
            StreamingParser pp(e);
            for (size_t i = 0; i < doc.size(); i += k)
                CHECK(pp.feed(doc.substr(i, k)));
            CHECK(pp.finish());
            std::string got;
            for (auto& n : e.results()) got += serialize(*n) + "\n";
            CHECK_EQ(got, ref);
        }
    }

    // CDATA and comments inside a matched subtree are preserved raw.
    {
        PathExtractor e;
        e.addPath("/r/x", err);
        StreamingParser pp(e);
        CHECK(pp.feed("<r><x><!-- c --><![CDATA[a &amp; b]]>t</x></r>"));
        CHECK(pp.finish());
        auto r = e.takeResults();
        CHECK_EQ(r.size(), 1u);
        CHECK_EQ(r[0]->children.size(), 3u);
        CHECK(r[0]->children[0]->kind == NodeKind::Comment);
        CHECK(r[0]->children[1]->kind == NodeKind::CData);
        CHECK_EQ(r[0]->children[1]->text, "a &amp; b");
        CHECK_EQ(serialize(*r[0]),
                 "<x><!-- c --><![CDATA[a &amp; b]]>t</x>");
    }

    // Streaming callback instead of retained results.
    {
        PathExtractor e;
        e.addPath("/r/x", err);
        int count = 0;
        e.onMatch = [&](std::unique_ptr<XmlNode> n) {
            CHECK_EQ(n->name, "x");
            ++count;
        };
        StreamingParser pp(e);
        CHECK(pp.feed("<r><x>1</x><x>2</x></r>"));
        CHECK(pp.finish());
        CHECK_EQ(count, 2);
        CHECK(e.results().empty());
    }
}

void testSubtreeCap() {
    Limits l;
    l.maxSubtreeBytes = 64;
    PathExtractor e(l);
    std::string err;
    CHECK(e.addPath("/r/x", err));
    StreamingParser p(e);
    bool ok = p.feed(
        "<r><x>" + std::string(100, 'z') + "</x></r>");
    CHECK(!ok);
    CHECK(p.error().code == ParseError::Aborted);
    CHECK(e.subtreeBytesRejected() >= 1);
}

void testResetAndReuse() {
    Tracer t;
    StreamingParser p(t);
    for (int round = 0; round < 3; ++round) {
        p.reset();
        CHECK(p.feed("<a><b/></a>"));
        CHECK(p.finish());
    }
    t.finish();
    // 3 rounds x 4 events
    CHECK_EQ(t.trace.size(), 12u);
    CHECK_EQ(p.stats().elementsStarted, 2u);
}

void testBomAndWhitespace() {
    Tracer t;
    StreamingParser p(t);
    std::string doc = "\xEF\xBB\xBF<r>  x  </r>";
    checkAllSplits(doc);
    CHECK(p.feed(doc));
    CHECK(p.finish());
    t.finish();
    CHECK_EQ(t.trace[0], "S:r");
    CHECK_EQ(t.trace[1], "T:  x  ");
}

void testHtmlMode() {
    // Implicit void elements, case-insensitive tags, lenient recovery.
    std::string doc =
        "<HTML><BODY><BR><IMG src=a.png><P>hi<P>two</BODY></HTML>";
    checkAllSplits(doc, true, 6);
    Tracer t;
    StreamingParser p(t, {}, true);
    CHECK(p.feed(doc));
    CHECK(p.finish());
    t.finish();
    bool lowerName = false, brSelf = false;
    for (auto& ev : t.trace) {
        if (ev.rfind("S:html", 0) == 0) lowerName = true;
        if (ev == "E:br(self)") brSelf = true;
    }
    CHECK(lowerName);
    CHECK(brSelf);

    // Stray '<', '</' and '&' must be treated as literal text without an
    // infinite loop, including when fed one byte at a time.
    std::string stray = "<p>a < b && c </ 5</p>";
    checkAllSplits(stray, true, 4);
    {
        Tracer t2;
        StreamingParser p2(t2, {}, true);
        for (char c : stray) CHECK(p2.feed(&c, 1));
        CHECK(p2.finish());
        t2.finish();
        std::string joined;
        for (auto& ev : t2.trace)
            if (ev.rfind("T:", 0) == 0) joined += ev.substr(2);
        CHECK(joined.find("a < b && c </ 5") != std::string::npos);
    }

    // Closing delimiters split at every possible offset.
    checkAllSplits("<r><!--x--></r>", true, 4);
    checkAllSplits("<r><![CDATA[y]]></r>", true, 4);
    checkAllSplits("<r><?pi z?></r>", true, 4);
}

void testTokenAndBufferCaps() {
    // A single name longer than maxToken is rejected (not silently truncated).
    Limits l;
    l.maxToken = 8;
    {
        Tracer t;
        StreamingParser p(t, l);
        CHECK(!p.feed("<abcdefghi/>"));
        CHECK(p.error().code == ParseError::TokenLimit);
    }
    // Retained-buffer cap: feed a token across tiny chunks beyond the cap.
    Limits l2;
    l2.bufferBytes = 16;
    {
        Tracer t;
        StreamingParser p(t, l2);
        std::string big = "<" + std::string(40, 'a') + "/>";
        bool ok = true;
        for (char c : big) ok = p.feed(&c, 1);
        CHECK(!ok);
        CHECK(p.error().code == ParseError::BufferLimit);
    }
    // Stats expose a bounded retained peak.
    {
        Tracer t;
        StreamingParser p(t);
        std::string doc = "<r>" + std::string(10000, 'x') + "&amp;</r>";
        for (char c : doc) CHECK(p.feed(&c, 1));
        CHECK(p.finish());
        CHECK(p.stats().retainedBytesPeak <= 16);
        CHECK(p.stats().retainedBytesPeak > 0);
    }
}

} // namespace

int main() {
    testBasicElements();
    testEntities();
    testCData();
    testComments();
    testPIAndDeclaration();
    testAttributes();
    testSplitFuzz();
    testLimits();
    testErrorsAndPositions();
    testPathExtraction();
    testSubtreeCap();
    testResetAndReuse();
    testBomAndWhitespace();
    testHtmlMode();
    testTokenAndBufferCaps();

    std::printf("%d checks, %d failures\n", g_checks, g_failures);
    return g_failures ? 1 : 0;
}
