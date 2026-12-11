#include "filtersand/json.hpp"

#include <cerrno>
#include <cstdlib>
#include <fstream>
#include <sstream>

namespace fs {

JsonError::JsonError(const std::string& what, std::size_t offset)
    : std::runtime_error(offset > 0 ? what + " (byte " + std::to_string(offset) + ")" : what),
      offset_(offset) {}

namespace {

[[noreturn]] void fail(const std::string& msg, std::size_t pos) {
    throw JsonError(msg, pos);
}

}  // namespace

class JsonParser {
public:
    explicit JsonParser(const std::string& text) : text_(text) {}

    Json parseDocument() {
        skipSpace();
        Json value = parseValue();
        skipSpace();
        if (pos_ != text_.size()) fail("unexpected trailing content", pos_);
        return value;
    }

private:
    void skipSpace() {
        while (pos_ < text_.size()) {
            const char c = text_[pos_];
            if (c == ' ' || c == '\t' || c == '\n' || c == '\r') {
                ++pos_;
            } else {
                break;
            }
        }
    }

    bool consume(char c) {
        if (pos_ < text_.size() && text_[pos_] == c) {
            ++pos_;
            return true;
        }
        return false;
    }

    Json parseValue() {
        if (pos_ >= text_.size()) fail("unexpected end of input", pos_);
        switch (text_[pos_]) {
            case '{': return parseObject();
            case '[': return parseArray();
            case '"': return parseString();
            case 't': return parseLiteral("true", true);
            case 'f': return parseLiteral("false", false);
            case 'n': return parseNull();
            default:
                if (text_[pos_] == '-' || (text_[pos_] >= '0' && text_[pos_] <= '9')) {
                    return parseNumber();
                }
                fail("unexpected character", pos_);
        }
    }

    Json parseLiteral(const char* literal, bool value) {
        const std::size_t n = std::char_traits<char>::length(literal);
        if (text_.compare(pos_, n, literal) != 0) fail("invalid literal", pos_);
        pos_ += n;
        Json j;
        j.type_ = Json::Type::Bool;
        j.bool_ = value;
        return j;
    }

    Json parseNull() {
        if (text_.compare(pos_, 4, "null") != 0) fail("invalid literal", pos_);
        pos_ += 4;
        return Json{};
    }

    Json parseNumber() {
        const std::size_t start = pos_;
        if (consume('-')) { /* sign */ }
        if (pos_ >= text_.size()) fail("invalid number", start);
        if (text_[pos_] == '0') {
            ++pos_;
        } else if (text_[pos_] >= '1' && text_[pos_] <= '9') {
            while (pos_ < text_.size() && text_[pos_] >= '0' && text_[pos_] <= '9') ++pos_;
        } else {
            fail("invalid number", start);
        }
        if (pos_ < text_.size() && text_[pos_] == '.') {
            ++pos_;
            if (pos_ >= text_.size() || text_[pos_] < '0' || text_[pos_] > '9') {
                fail("invalid number", start);
            }
            while (pos_ < text_.size() && text_[pos_] >= '0' && text_[pos_] <= '9') ++pos_;
        }
        if (pos_ < text_.size() && (text_[pos_] == 'e' || text_[pos_] == 'E')) {
            ++pos_;
            if (pos_ < text_.size() && (text_[pos_] == '+' || text_[pos_] == '-')) ++pos_;
            if (pos_ >= text_.size() || text_[pos_] < '0' || text_[pos_] > '9') {
                fail("invalid number", start);
            }
            while (pos_ < text_.size() && text_[pos_] >= '0' && text_[pos_] <= '9') ++pos_;
        }
        const std::string literal = text_.substr(start, pos_ - start);
        errno = 0;
        char* end = nullptr;
        const double value = std::strtod(literal.c_str(), &end);
        if (end == nullptr || *end != '\0' || errno == ERANGE) fail("invalid number", start);
        Json j;
        j.type_ = Json::Type::Number;
        j.number_ = value;
        return j;
    }

    static void appendUtf8(std::string& out, unsigned int cp) {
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

    unsigned int parseHex4(std::size_t at) {
        if (at + 4 > text_.size()) fail("truncated unicode escape", at);
        unsigned int value = 0;
        for (std::size_t i = 0; i < 4; ++i) {
            const char c = text_[at + i];
            unsigned int digit = 0;
            if (c >= '0' && c <= '9') {
                digit = static_cast<unsigned int>(c - '0');
            } else if (c >= 'a' && c <= 'f') {
                digit = static_cast<unsigned int>(c - 'a' + 10);
            } else if (c >= 'A' && c <= 'F') {
                digit = static_cast<unsigned int>(c - 'A' + 10);
            } else {
                fail("invalid unicode escape", at);
            }
            value = (value << 4) | digit;
        }
        return value;
    }

    Json parseString() {
        if (!consume('"')) fail("expected string", pos_);
        std::string out;
        while (true) {
            if (pos_ >= text_.size()) fail("unterminated string", pos_);
            const char c = text_[pos_++];
            if (c == '"') break;
            if (static_cast<unsigned char>(c) < 0x20) fail("control character in string", pos_ - 1);
            if (c != '\\') {
                out.push_back(c);
                continue;
            }
            if (pos_ >= text_.size()) fail("unterminated escape", pos_);
            const char esc = text_[pos_++];
            switch (esc) {
                case '"': out.push_back('"'); break;
                case '\\': out.push_back('\\'); break;
                case '/': out.push_back('/'); break;
                case 'b': out.push_back('\b'); break;
                case 'f': out.push_back('\f'); break;
                case 'n': out.push_back('\n'); break;
                case 'r': out.push_back('\r'); break;
                case 't': out.push_back('\t'); break;
                case 'u': {
                    unsigned int cp = parseHex4(pos_);
                    pos_ += 4;
                    if (cp >= 0xD800 && cp <= 0xDBFF) {
                        if (pos_ + 1 >= text_.size() || text_[pos_] != '\\' || text_[pos_ + 1] != 'u') {
                            fail("missing low surrogate", pos_);
                        }
                        pos_ += 2;
                        const unsigned int low = parseHex4(pos_);
                        pos_ += 4;
                        if (low < 0xDC00 || low > 0xDFFF) fail("invalid low surrogate", pos_ - 4);
                        cp = 0x10000 + ((cp - 0xD800) << 10) + (low - 0xDC00);
                    } else if (cp >= 0xDC00 && cp <= 0xDFFF) {
                        fail("unexpected low surrogate", pos_ - 4);
                    }
                    appendUtf8(out, cp);
                    break;
                }
                default:
                    fail("invalid escape", pos_ - 1);
            }
        }
        Json j;
        j.type_ = Json::Type::String;
        j.string_ = std::move(out);
        return j;
    }

    Json parseArray() {
        if (!consume('[')) fail("expected array", pos_);
        Json j;
        j.type_ = Json::Type::Array;
        skipSpace();
        if (consume(']')) return j;
        while (true) {
            skipSpace();
            j.array_.push_back(parseValue());
            skipSpace();
            if (consume(']')) break;
            if (!consume(',')) fail("expected ',' or ']'", pos_);
        }
        return j;
    }

    Json parseObject() {
        if (!consume('{')) fail("expected object", pos_);
        Json j;
        j.type_ = Json::Type::Object;
        skipSpace();
        if (consume('}')) return j;
        while (true) {
            skipSpace();
            if (pos_ >= text_.size() || text_[pos_] != '"') fail("expected object key", pos_);
            Json key = parseString();
            skipSpace();
            if (!consume(':')) fail("expected ':'", pos_);
            skipSpace();
            Json value = parseValue();
            j.object_[key.string_] = std::move(value);
            skipSpace();
            if (consume('}')) break;
            if (!consume(',')) fail("expected ',' or '}'", pos_);
        }
        return j;
    }

    const std::string& text_;
    std::size_t pos_ = 0;
};

namespace {

void requireType(const Json& j, Json::Type expected, const char* name) {
    if (j.type() != expected) throw JsonError(std::string("expected ") + name, 0);
}

}  // namespace

Json Json::parse(const std::string& text) { return JsonParser(text).parseDocument(); }

Json Json::parseFile(const std::string& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) throw JsonError("cannot open '" + path + "'", 0);
    std::ostringstream buffer;
    buffer << in.rdbuf();
    if (!in.good() && !in.eof()) throw JsonError("cannot read '" + path + "'", 0);
    return parse(buffer.str());
}

bool Json::asBool() const {
    requireType(*this, Type::Bool, "boolean");
    return bool_;
}

double Json::asNumber() const {
    requireType(*this, Type::Number, "number");
    return number_;
}

long long Json::asInteger() const {
    const double v = asNumber();
    const long long rounded = static_cast<long long>(v);
    if (static_cast<double>(rounded) != v) throw JsonError("expected integer", 0);
    return rounded;
}

const std::string& Json::asString() const {
    requireType(*this, Type::String, "string");
    return string_;
}

std::size_t Json::size() const {
    if (type_ == Type::Array) return array_.size();
    if (type_ == Type::Object) return object_.size();
    throw JsonError("value has no size", 0);
}

const Json& Json::operator[](std::size_t index) const {
    requireType(*this, Type::Array, "array");
    if (index >= array_.size()) throw JsonError("array index out of range", 0);
    return array_[index];
}

const Json& Json::operator[](const std::string& key) const {
    requireType(*this, Type::Object, "object");
    auto it = object_.find(key);
    if (it == object_.end()) throw JsonError("missing key '" + key + "'", 0);
    return it->second;
}

bool Json::contains(const std::string& key) const {
    requireType(*this, Type::Object, "object");
    return object_.find(key) != object_.end();
}

const Json& Json::require(const std::string& key, const std::string& where) const {
    if (!isObject()) throw JsonError("expected object in " + where, 0);
    auto it = object_.find(key);
    if (it == object_.end()) throw JsonError("missing '" + key + "' in " + where, 0);
    return it->second;
}

double Json::numberOr(const std::string& key, double fallback) const {
    auto it = object_.find(key);
    if (it == object_.end() || it->second.isNull()) return fallback;
    return it->second.asNumber();
}

std::string Json::stringOr(const std::string& key, const std::string& fallback) const {
    auto it = object_.find(key);
    if (it == object_.end() || it->second.isNull()) return fallback;
    return it->second.asString();
}

bool Json::boolOr(const std::string& key, bool fallback) const {
    auto it = object_.find(key);
    if (it == object_.end() || it->second.isNull()) return fallback;
    return it->second.asBool();
}

const std::vector<Json>& Json::array() const {
    requireType(*this, Type::Array, "array");
    return array_;
}

const std::map<std::string, Json>& Json::object() const {
    requireType(*this, Type::Object, "object");
    return object_;
}

}  // namespace fs
