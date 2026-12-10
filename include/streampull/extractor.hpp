// Path-driven subtree extraction on top of StreamingParser.
// SPDX-License-Identifier: MIT
#pragma once

#include "streampull/parser.hpp"

#include <memory>
#include <vector>

namespace streampull {

struct XmlNode {
    NodeKind kind = NodeKind::Element;
    std::string name;                    // element name / PI target
    std::string text;                    // decoded text, raw CDATA, comment/decl body
    std::vector<Attribute> attributes;   // elements only
    std::vector<std::unique_ptr<XmlNode>> children;
};

// Simple element path: "/a/b/c" relative to the document root.
// A segment of "*" matches any element name. No predicates/axes.
struct ElementPath {
    std::vector<std::string> segments;
    bool wildcard(size_t i) const { return segments[i] == "*"; }
    size_t size() const { return segments.size(); }
};

// Parses "/a/b" or "a/b" (leading slash optional). Returns false on bad input.
bool parsePath(std::string_view spec, ElementPath& out, std::string& err);

// Serialize a node (and descendants) as XML.
std::string serialize(const XmlNode& node);

// ---------------------------------------------------------------------------
// PathExtractor
//
// Implements ParseHandler. Only elements on the requested path, and their
// complete subtrees once the path is matched, allocate XmlNodes. Regions that
// cannot possibly match cost one integer comparison per event.
//
// Multiple paths can be added; every fully extracted matching subtree is
// delivered to onMatch (default: pushed onto results()).
// ---------------------------------------------------------------------------
class PathExtractor : public ParseHandler {
public:
    PathExtractor() = default;
    explicit PathExtractor(Limits limits) : limits_(limits) {}

    bool addPath(const ElementPath& path);
    bool addPath(std::string_view spec, std::string& err);

    const std::vector<std::unique_ptr<XmlNode>>& results() const {
        return results_;
    }
    std::vector<std::unique_ptr<XmlNode>> takeResults() {
        return std::move(results_);
    }

    // Override to stream matches instead of retaining them.
    std::function<void(std::unique_ptr<XmlNode>)> onMatch;

    const ParseErrorInfo& error() const { return subError_; }
    uint64_t subtreesExtracted() const { return extracted_; }
    uint64_t subtreeBytesRejected() const { return rejected_; }

    void onStartElement(std::string_view name,
                        const std::vector<Attribute>& attrs) override;
    void onEndElement(std::string_view name, bool selfClosing) override;
    void onText(std::string_view text) override;
    void onCData(std::string_view raw) override;
    void onComment(std::string_view text) override;
    void onProcessingInstruction(std::string_view target,
                                 std::string_view body) override;

private:
    struct Frame {
        std::string name;
        bool onPath = false;       // a registered path still matches here
        bool fullMatch = false;    // this element is exactly a path target
        bool capture = false;      // subtree nodes are being built
        XmlNode* node = nullptr;   // owned by parent node's children (or root slot)
        std::unique_ptr<XmlNode> rootSlot; // set on frame that owns a match root
        size_t bytes = 0;
    };

    void appendContent(NodeKind kind, std::string_view s);
    bool charge(Frame& f, size_t n);
    void deliver(std::unique_ptr<XmlNode> root);

    std::vector<ElementPath> paths_;
    std::vector<Frame> frames_;
    std::vector<std::unique_ptr<XmlNode>> results_;
    Limits limits_;
    ParseErrorInfo subError_;
    uint64_t extracted_ = 0;
    uint64_t rejected_ = 0;
    uint64_t captureBytes_ = 0;
};

} // namespace streampull
