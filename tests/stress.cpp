// Stress / memory-bound test for the streaming parser.
//
// 1. Generates a multi-tens-of-MB document and parses it in small chunks
//    while sampling RSS; retained parser memory must stay bounded.
// 2. Streams path extraction over the same document and counts matches.
// 3. Feeds random malformed bytes (with structured fragments mixed in) and
//    checks the parser never crashes and either finishes or reports an error.
//
// SPDX-License-Identifier: MIT
#include "streampull/extractor.hpp"
#include "streampull/parser.hpp"

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <random>
#include <sys/resource.h>

using namespace streampull;

namespace {

long currentRssKb() {
    rusage ru{};
    getrusage(RUSAGE_SELF, &ru);
    return ru.ru_maxrss; // macOS: bytes
}

class CountingHandler : public ParseHandler {
public:
    uint64_t starts = 0, ends = 0, texts = 0, cdata = 0;
    void onStartElement(std::string_view,
                        const std::vector<Attribute>&) override {
        ++starts;
    }
    void onEndElement(std::string_view, bool) override { ++ends; }
    void onText(std::string_view s) override {
        if (!s.empty()) ++texts;
    }
    void onCData(std::string_view s) override {
        if (!s.empty()) ++cdata;
    }
};

std::string makeDoc(size_t targetBytes) {
    std::string doc;
    doc.reserve(targetBytes + 256);
    doc += "<?xml version=\"1.0\"?>\n<catalog>\n";
    int n = 0;
    while (doc.size() < targetBytes) {
        ++n;
        doc += "  <book id=\"" + std::to_string(n) + "\">\n";
        doc += "    <title>Title &amp; " + std::to_string(n) +
               " &#8212; stream</title>\n";
        doc += "    <desc><![CDATA[raw <markup> & entities ]]></desc>\n";
        doc += "    <!-- comment " + std::to_string(n) + " -->\n";
        doc += "    <body>";
        // Large text node: must be streamed, not accumulated.
        doc.append(4096, 'x');
        doc += "</body>\n  </book>\n";
    }
    doc += "</catalog>\n";
    return doc;
}

int testLargeStream(const std::string& doc, size_t chunk) {
    CountingHandler h;
    StreamingParser p(h);
    long rssBefore = currentRssKb();
    auto t0 = std::chrono::steady_clock::now();

    for (size_t i = 0; i < doc.size(); i += chunk) {
        if (!p.feed(doc.data() + i, std::min(chunk, doc.size() - i))) {
            std::printf("FAIL: parse error: %s\n", p.error().message.c_str());
            return 1;
        }
    }
    if (!p.finish()) {
        std::printf("FAIL: finish error: %s\n", p.error().message.c_str());
        return 1;
    }
    auto t1 = std::chrono::steady_clock::now();
    long rssAfter = currentRssKb();
    double secs =
        std::chrono::duration_cast<std::chrono::duration<double>>(t1 - t0)
            .count();
    double mb = static_cast<double>(doc.size()) / (1024.0 * 1024.0);

    std::printf(
        "large stream: %.1f MB, chunk=%zu B, %.2f s (%.1f MB/s), "
        "elements=%llu, rss delta=%ld KB, retained peak=%zu B\n",
        mb, chunk, secs, mb / secs,
        static_cast<unsigned long long>(h.starts),
        (rssAfter - rssBefore) / 1024,
        p.stats().retainedBytesPeak);

    if (p.stats().retainedBytesPeak > 4096) {
        std::printf("FAIL: retained buffer peak too high: %zu\n",
                    p.stats().retainedBytesPeak);
        return 1;
    }
    if (h.starts != h.ends) {
        std::printf("FAIL: unbalanced elements %llu vs %llu\n",
                    static_cast<unsigned long long>(h.starts),
                    static_cast<unsigned long long>(h.ends));
        return 1;
    }
    if (h.cdata == 0 || h.texts == 0) {
        std::printf("FAIL: missing content events\n");
        return 1;
    }
    return 0;
}

int testExtractionStream(const std::string& doc, size_t chunk) {
    PathExtractor ex;
    std::string err;
    if (!ex.addPath("/catalog/book/title", err)) {
        std::printf("FAIL: bad path: %s\n", err.c_str());
        return 1;
    }
    StreamingParser p(ex);
    for (size_t i = 0; i < doc.size(); i += chunk) {
        if (!p.feed(doc.data() + i, std::min(chunk, doc.size() - i))) {
            std::printf("FAIL: extract parse error: %s\n",
                        p.error().message.c_str());
            return 1;
        }
    }
    if (!p.finish()) {
        std::printf("FAIL: extract finish error: %s\n",
                    p.error().message.c_str());
        return 1;
    }
    auto results = ex.takeResults();
    std::printf("extraction: %zu title subtrees, rejected=%llu\n",
                results.size(),
                static_cast<unsigned long long>(ex.subtreeBytesRejected()));
    if (results.empty()) {
        std::printf("FAIL: no matches extracted\n");
        return 1;
    }
    if (results.front()->text.empty() &&
        (results.front()->children.empty() ||
         results.front()->children.front()->text.find("Title") ==
             std::string::npos)) {
        std::printf("FAIL: first match content wrong: %s\n",
                    serialize(*results.front()).c_str());
        return 1;
    }
    return 0;
}

int testMalformedFuzz() {
    std::mt19937 rng(7);
    const char* fragments[] = {
        "<a>", "</a>", "<b x='1'>", "<!-- c -->", "<![CDATA[ d ]]>",
        "<?p q?>", "&amp;", "&#65;", "<c/>", "plain text", "<d a=\"v\">",
        "<![CDATA[", "]]>", "&", "<", "</", "&#x2F;",
    };
    int failures = 0;
    for (int trial = 0; trial < 2000; ++trial) {
        std::string doc;
        for (int part = 0; part < 12; ++part)
            doc += fragments[rng() % (sizeof(fragments) / sizeof(*fragments))];

        // Random chunk boundaries, random mode.
        bool html = (trial & 1);
        CountingHandler h;
        StreamingParser p(h, Limits{}, html);
        size_t i = 0;
        bool ok = true;
        while (i < doc.size()) {
            size_t step = 1 + rng() % 5;
            ok = p.feed(doc.data() + i, std::min(step, doc.size() - i));
            if (!ok) break;
            i += step;
        }
        if (ok) (void)p.finish();
        // Either a clean finish or a structured error - never a crash.
        if (!ok && p.error().code == ParseError::None) {
            std::printf("FAIL: trial %d returned false without error\n",
                        trial);
            ++failures;
        }
    }
    std::printf("malformed fuzz: 2000 trials, %d failures\n", failures);
    return failures ? 1 : 0;
}

int testBillionLaughs() {
    // DTD internal entities are not supported (DOCTYPE body is skipped), so
    // classic billion-laughs cannot expand. Also verify the output cap trips
    // on direct entity repetition.
    std::string doc =
        "<!DOCTYPE lolz [<!ENTITY lol \"lol\">"
        "<!ENTITY lol2 \"&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;\">]>"
        "<lolz>&lol2;</lolz>";
    CountingHandler h;
    StreamingParser p(h);
    bool ok = p.feed(doc);
    if (ok) ok = p.finish();
    // &lol2; is an undeclared entity -> error in XML; either way no expansion.
    if (ok) {
        std::printf("FAIL: undeclared internal entity was accepted\n");
        return 1;
    }
    std::printf("billion laughs: blocked (%s)\n", p.error().message.c_str());

    Limits l;
    l.maxOutputBytes = 1024;
    CountingHandler h2;
    StreamingParser p2(h2, l);
    std::string bomb = "<x>";
    for (int i = 0; i < 5000; ++i) bomb += "&amp;";
    bomb += "</x>";
    bool ok2 = p2.feed(bomb);
    if (ok2) ok2 = p2.finish();
    if (ok2) {
        std::printf("FAIL: output cap not enforced\n");
        return 1;
    }
    std::printf("entity flood: blocked (%s)\n", p2.error().message.c_str());
    return 0;
}

} // namespace

int main(int argc, char** argv) {
    size_t mb = argc > 1 ? std::strtoul(argv[1], nullptr, 10) : 40;
    std::string doc = makeDoc(mb * 1024ull * 1024ull);
    std::printf("generated document: %.1f MB\n",
                static_cast<double>(doc.size()) / (1024.0 * 1024.0));

    int rc = 0;
    rc |= testLargeStream(doc, 1);    // byte-at-a-time, worst case
    rc |= testLargeStream(doc, 4096); // realistic network chunk
    rc |= testExtractionStream(doc, 37);
    rc |= testMalformedFuzz();
    rc |= testBillionLaughs();
    std::printf(rc ? "STRESS: FAIL\n" : "STRESS: PASS\n");
    return rc;
}
