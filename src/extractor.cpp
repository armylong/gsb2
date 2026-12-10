// Path-driven subtree extraction.
// SPDX-License-Identifier: MIT
#include "streampull/extractor.hpp"

#include <iomanip>
#include <sstream>

namespace streampull {

namespace {

bool pathNameChar(char c) {
    auto u = static_cast<unsigned char>(c);
    return (u >= 'a' && u <= 'z') || (u >= 'A' && u <= 'Z') ||
           (u >= '0' && u <= '9') || c == '_' || c == ':' || c == '-' ||
           c == '.' || u >= 0x80;
}

} // namespace

bool parsePath(std::string_view spec, ElementPath& out, std::string& err) {
    out.segments.clear();
    size_t i = 0;
    if (i < spec.size() && spec[i] == '/') ++i;
    if (i == spec.size()) {
        err = "empty path";
        return false;
    }
    while (i < spec.size()) {
        size_t j = spec.find('/', i);
        if (j == std::string_view::npos) j = spec.size();
        std::string_view seg = spec.substr(i, j - i);
        if (seg.empty()) {
            err = "empty path segment";
            return false;
        }
        for (char c : seg) {
            if (c == '*') continue;
            if (!pathNameChar(c)) {
                err = "illegal character in path segment";
                return false;
            }
        }
        out.segments.emplace_back(seg);
        i = j + 1;
        if (j == spec.size()) break;
    }
    return true;
}

namespace {

void appendEscaped(std::string& out, std::string_view s) {
    for (char c : s) {
        switch (c) {
            case '&': out += "&amp;"; break;
            case '<': out += "&lt;"; break;
            case '>': out += "&gt;"; break;
            case '"': out += "&quot;"; break;
            default: out.push_back(c); break;
        }
    }
}

void writeNode(const XmlNode& n, std::string& out) {
    switch (n.kind) {
        case NodeKind::Element: {
            out.push_back('<');
            out += n.name;
            for (const auto& a : n.attributes) {
                out.push_back(' ');
                out += a.name;
                out += "=\"";
                appendEscaped(out, a.value);
                out.push_back('"');
            }
            if (n.children.empty()) {
                out += "/>";
            } else {
                out.push_back('>');
                for (const auto& c : n.children) writeNode(*c, out);
                out += "</";
                out += n.name;
                out.push_back('>');
            }
            break;
        }
        case NodeKind::Text: appendEscaped(out, n.text); break;
        case NodeKind::CData:
            out += "<![CDATA[";
            out += n.text;
            out += "]]>";
            break;
        case NodeKind::Comment:
            out += "<!--";
            out += n.text;
            out += "-->";
            break;
        case NodeKind::ProcessingInstruction:
            out += "<?";
            out += n.name;
            if (!n.text.empty()) {
                out.push_back(' ');
                out += n.text;
            }
            out += "?>";
            break;
        case NodeKind::Declaration:
            out += "<!";
            out += n.text;
            out += ">";
            break;
    }
}

} // namespace

std::string serialize(const XmlNode& node) {
    std::string out;
    writeNode(node, out);
    return out;
}

// ---------------------------------------------------------------------------

bool PathExtractor::addPath(const ElementPath& path) {
    if (path.segments.empty()) return false;
    paths_.push_back(path);
    return true;
}

bool PathExtractor::addPath(std::string_view spec, std::string& err) {
    ElementPath p;
    if (!parsePath(spec, p, err)) return false;
    return addPath(p);
}

bool PathExtractor::charge(Frame& f, size_t n) {
    // f.bytes is this frame's subtree size; captureBytes_ tracks the total
    // live captured memory (frames still on the stack).
    captureBytes_ += n;
    f.bytes += n;
    if (f.bytes > limits_.maxSubtreeBytes) {
        if (!subError_) {
            subError_.code = ParseError::OutputLimit;
            subError_.message =
                "extracted subtree exceeds maxSubtreeBytes limit";
            aborted = true;
            abortReason = subError_.message;
        }
        ++rejected_;
        return false;
    }
    return true;
}

void PathExtractor::deliver(std::unique_ptr<XmlNode> root) {
    ++extracted_;
    if (onMatch) {
        onMatch(std::move(root));
    } else {
        results_.push_back(std::move(root));
    }
}

void PathExtractor::onStartElement(std::string_view name,
                                   const std::vector<Attribute>& attrs) {
    const size_t depth = frames_.size(); // 0-based depth of the new element

    // A path "matches here" when every segment up to `depth` fits AND the
    // current segment fits. fullMatch additionally requires the path to end
    // at this element.
    bool onPath = false;
    bool fullMatch = false;
    for (const auto& path : paths_) {
        if (depth >= path.size()) continue;
        bool prefixOk = true;
        for (size_t i = 0; i < depth; ++i) {
            if (path.segments[i] != "*" &&
                path.segments[i] != frames_[i].name) {
                prefixOk = false;
                break;
            }
        }
        if (!prefixOk) continue;
        if (path.segments[depth] != "*" && path.segments[depth] != name)
            continue;
        onPath = true;
        if (depth + 1 == path.size()) fullMatch = true;
    }

    bool parentCaptures = !frames_.empty() && frames_.back().capture;
    // Capture the whole subtree only once a path is fully matched; mere
    // prefix matches keep tracking but allocate nothing.
    bool captures = parentCaptures || fullMatch;

    Frame f;
    f.name = name;
    f.onPath = onPath;
    f.fullMatch = fullMatch;
    f.capture = captures;

    if (!captures) {
        frames_.push_back(std::move(f));
        return;
    }

    auto node = std::make_unique<XmlNode>();
    node->kind = NodeKind::Element;
    node->name = name;
    node->attributes = attrs;

    size_t overhead = name.size();
    for (const auto& a : attrs) overhead += a.name.size() + a.value.size();

    if (parentCaptures) {
        XmlNode* raw = node.get();
        frames_.back().node->children.push_back(std::move(node));
        f.node = raw;
    } else {
        f.rootSlot = std::move(node);
        f.node = f.rootSlot.get();
    }

    if (!charge(f, overhead)) {
        frames_.push_back(std::move(f));
        return;
    }
    frames_.push_back(std::move(f));
}

void PathExtractor::appendContent(NodeKind kind, std::string_view s) {
    if (frames_.empty() || !frames_.back().capture || s.empty()) return;
    Frame& f = frames_.back();
    if (!charge(f, s.size())) return;

    auto& kids = f.node->children;
    // Coalesce adjacent text-like nodes (parser may split across chunks).
    if (!kids.empty() && kids.back()->kind == kind &&
        (kind == NodeKind::Text || kind == NodeKind::CData ||
         kind == NodeKind::Comment)) {
        kids.back()->text.append(s.data(), s.size());
    } else {
        auto n = std::make_unique<XmlNode>();
        n->kind = kind;
        n->text.assign(s.data(), s.size());
        kids.push_back(std::move(n));
    }
}

void PathExtractor::onText(std::string_view text) {
    appendContent(NodeKind::Text, text);
}
void PathExtractor::onCData(std::string_view raw) {
    appendContent(NodeKind::CData, raw);
}
void PathExtractor::onComment(std::string_view text) {
    appendContent(NodeKind::Comment, text);
}

void PathExtractor::onProcessingInstruction(std::string_view target,
                                            std::string_view body) {
    if (frames_.empty() || !frames_.back().capture) return;
    Frame& f = frames_.back();
    auto n = std::make_unique<XmlNode>();
    n->kind = NodeKind::ProcessingInstruction;
    n->name = target;
    n->text = body;
    if (!charge(f, target.size() + body.size())) return;
    f.node->children.push_back(std::move(n));
}

void PathExtractor::onEndElement(std::string_view name, bool selfClosing) {
    (void)name;
    if (frames_.empty()) return; // parser already reported the imbalance
    Frame f = std::move(frames_.back());
    frames_.pop_back();
    if (f.capture) {
        // Release this subtree's live-memory accounting (its bytes either
        // move into a parent frame's ownership or get delivered below).
        captureBytes_ -= std::min<uint64_t>(captureBytes_, f.bytes);
        if (f.rootSlot) deliver(std::move(f.rootSlot));
    }
    (void)selfClosing;
}

} // namespace streampull
