// Minimal JSON DOM: parser + serializer, no external dependencies.
#pragma once

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace pcal {

struct Json {
    enum Type { Null, Bool, Number, String, Array, Object } type = Null;

    bool boolean = false;
    double number = 0.0;
    std::string string;
    std::vector<Json> array;
    std::vector<std::pair<std::string, Json>> object;

    Json() = default;
    Json(std::nullptr_t) : type(Null) {}
    Json(bool v) : type(Bool), boolean(v) {}
    Json(int v) : type(Number), number(static_cast<double>(v)) {}
    Json(long long v) : type(Number), number(static_cast<double>(v)) {}
    Json(double v) : type(Number), number(v) {}
    Json(const char* v) : type(String), string(v) {}
    Json(const std::string& v) : type(String), string(v) {}

    static Json makeObject() { Json j; j.type = Object; return j; }
    static Json makeArray() { Json j; j.type = Array; return j; }

    bool is(const char* t) const {
        if (!t) return false;
        std::string s(t);
        if (s == "null") return type == Null;
        if (s == "bool") return type == Bool;
        if (s == "number") return type == Number;
        if (s == "string") return type == String;
        if (s == "array") return type == Array;
        if (s == "object") return type == Object;
        return false;
    }

    const Json* find(const std::string& key) const {
        if (type != Object) return nullptr;
        for (const auto& kv : object)
            if (kv.first == key) return &kv.second;
        return nullptr;
    }
    Json* find(const std::string& key) {
        if (type != Object) return nullptr;
        for (auto& kv : object)
            if (kv.first == key) return &kv.second;
        return nullptr;
    }
    bool has(const std::string& key) const { return find(key) != nullptr; }

    const Json& at(const std::string& key) const {
        const Json* j = find(key);
        if (!j) throw std::runtime_error("JSON missing key: " + key);
        return *j;
    }

    void set(const std::string& key, Json value) {
        if (type != Object) { type = Object; object.clear(); }
        for (auto& kv : object) {
            if (kv.first == key) { kv.second = std::move(value); return; }
        }
        object.emplace_back(key, std::move(value));
    }
    void push(Json value) {
        if (type != Array) { type = Array; array.clear(); }
        array.push_back(std::move(value));
    }

    double asNumber(double fallback = 0.0) const {
        if (type == Number) return number;
        if (type == Bool) return boolean ? 1.0 : 0.0;
        if (type == String) {
            try { return std::stod(string); } catch (...) { return fallback; }
        }
        return fallback;
    }
    int asInt(int fallback = 0) const { return static_cast<int>(std::lround(asNumber(fallback))); }
    bool asBool(bool fallback = false) const {
        if (type == Bool) return boolean;
        if (type == Number) return number != 0.0;
        if (type == String) return string == "true" || string == "1";
        return fallback;
    }
    std::string asString(const std::string& fallback = "") const {
        if (type == String) return string;
        if (type == Number) {
            char buf[32];
            std::snprintf(buf, sizeof(buf), "%.17g", number);
            return buf;
        }
        if (type == Bool) return boolean ? "true" : "false";
        return fallback;
    }

    // ---- serialization ----
    static void appendEscaped(std::string& out, const std::string& s) {
        for (unsigned char c : s) {
            switch (c) {
                case '"': out += "\\\""; break;
                case '\\': out += "\\\\"; break;
                case '\b': out += "\\b"; break;
                case '\f': out += "\\f"; break;
                case '\n': out += "\\n"; break;
                case '\r': out += "\\r"; break;
                case '\t': out += "\\t"; break;
                default:
                    if (c < 0x20) {
                        char buf[8];
                        std::snprintf(buf, sizeof(buf), "\\u%04x", c);
                        out += buf;
                    } else {
                        out.push_back(static_cast<char>(c));
                    }
            }
        }
    }

    void dumpTo(std::string& out, int indent, int depth) const {
        auto pad = [&](int d) { out.append(static_cast<size_t>(indent * d), ' '); };
        switch (type) {
            case Null: out += "null"; break;
            case Bool: out += boolean ? "true" : "false"; break;
            case Number: {
                if (!std::isfinite(number)) { out += "null"; break; }
                char buf[32];
                std::snprintf(buf, sizeof(buf), "%.17g", number);
                out += buf;
                break;
            }
            case String:
                out += '"'; appendEscaped(out, string); out += '"'; break;
            case Array:
                if (array.empty()) { out += "[]"; break; }
                out += '[';
                if (indent > 0) out += '\n';
                for (size_t i = 0; i < array.size(); ++i) {
                    if (indent > 0) { pad(depth + 1); }
                    array[i].dumpTo(out, indent, depth + 1);
                    if (i + 1 != array.size()) out += ',';
                    if (indent > 0) out += '\n';
                }
                if (indent > 0) pad(depth);
                out += ']';
                break;
            case Object:
                if (object.empty()) { out += "{}"; break; }
                out += '{';
                if (indent > 0) out += '\n';
                for (size_t i = 0; i < object.size(); ++i) {
                    if (indent > 0) { pad(depth + 1); }
                    out += '"'; appendEscaped(out, object[i].first); out += "\": ";
                    object[i].second.dumpTo(out, indent, depth + 1);
                    if (i + 1 != object.size()) out += ',';
                    if (indent > 0) out += '\n';
                }
                if (indent > 0) pad(depth);
                out += '}';
                break;
        }
    }

    std::string dump(int indent = 2) const {
        std::string out;
        dumpTo(out, indent, 0);
        out.push_back('\n');
        return out;
    }

    // ---- parsing ----
    class Parser {
    public:
        explicit Parser(const std::string& text) : s_(text) {}
        Json parse() {
            skipWs();
            Json j = parseValue();
            skipWs();
            if (pos_ != s_.size()) throw error("trailing characters");
            return j;
        }

    private:
        const std::string& s_;
        size_t pos_ = 0;

        std::runtime_error error(const std::string& what) const {
            return std::runtime_error("JSON parse error at offset " +
                                      std::to_string(pos_) + ": " + what);
        }
        char peek() const { return pos_ < s_.size() ? s_[pos_] : '\0'; }
        char get() { return pos_ < s_.size() ? s_[pos_++] : '\0'; }
        void skipWs() {
            while (pos_ < s_.size()) {
                char c = s_[pos_];
                if (c == ' ' || c == '\t' || c == '\n' || c == '\r') ++pos_;
                else break;
            }
        }
        void expect(char c) {
            skipWs();
            if (peek() != c) throw error(std::string("expected '") + c + "'");
            ++pos_;
        }

        Json parseValue() {
            skipWs();
            char c = peek();
            if (c == '{') return parseObject();
            if (c == '[') return parseArray();
            if (c == '"') return Json(parseString());
            if (c == 't') { parseLit("true"); return Json(true); }
            if (c == 'f') { parseLit("false"); return Json(false); }
            if (c == 'n') { parseLit("null"); return Json(nullptr); }
            return parseNumber();
        }

        void parseLit(const char* lit) {
            for (const char* p = lit; *p; ++p) {
                if (pos_ >= s_.size() || s_[pos_] != *p) throw error("bad literal");
                ++pos_;
            }
        }

        std::string parseString() {
            if (get() != '"') throw error("expected string");
            std::string out;
            while (true) {
                if (pos_ >= s_.size()) throw error("unterminated string");
                char c = get();
                if (c == '"') break;
                if (c == '\\') {
                    char e = get();
                    switch (e) {
                        case '"': out.push_back('"'); break;
                        case '\\': out.push_back('\\'); break;
                        case '/': out.push_back('/'); break;
                        case 'b': out.push_back('\b'); break;
                        case 'f': out.push_back('\f'); break;
                        case 'n': out.push_back('\n'); break;
                        case 'r': out.push_back('\r'); break;
                        case 't': out.push_back('\t'); break;
                        case 'u': {
                            unsigned code = 0;
                            for (int i = 0; i < 4; ++i) {
                                char h = get();
                                code <<= 4;
                                if (h >= '0' && h <= '9') code |= static_cast<unsigned>(h - '0');
                                else if (h >= 'a' && h <= 'f') code |= static_cast<unsigned>(h - 'a' + 10);
                                else if (h >= 'A' && h <= 'F') code |= static_cast<unsigned>(h - 'A' + 10);
                                else throw error("bad unicode escape");
                            }
                            if (code < 0x80) out.push_back(static_cast<char>(code));
                            else if (code < 0x800) {
                                out.push_back(static_cast<char>(0xC0 | (code >> 6)));
                                out.push_back(static_cast<char>(0x80 | (code & 0x3F)));
                            } else {
                                out.push_back(static_cast<char>(0xE0 | (code >> 12)));
                                out.push_back(static_cast<char>(0x80 | ((code >> 6) & 0x3F)));
                                out.push_back(static_cast<char>(0x80 | (code & 0x3F)));
                            }
                            break;
                        }
                        default: throw error("bad escape");
                    }
                } else {
                    out.push_back(c);
                }
            }
            return out;
        }

        Json parseNumber() {
            size_t start = pos_;
            if (peek() == '-' || peek() == '+') ++pos_;
            while (pos_ < s_.size()) {
                char c = s_[pos_];
                if ((c >= '0' && c <= '9') || c == '.' || c == 'e' || c == 'E' ||
                    c == '+' || c == '-') {
                    ++pos_;
                } else break;
            }
            if (pos_ == start) throw error("expected number");
            std::string token = s_.substr(start, pos_ - start);
            char* end = nullptr;
            double v = std::strtod(token.c_str(), &end);
            if (end == token.c_str()) throw error("bad number");
            return Json(v);
        }

        Json parseArray() {
            expect('[');
            Json j = Json::makeArray();
            skipWs();
            if (peek() == ']') { ++pos_; return j; }
            while (true) {
                j.push(parseValue());
                skipWs();
                char c = get();
                if (c == ']') break;
                if (c != ',') throw error("expected ',' or ']'");
            }
            return j;
        }

        Json parseObject() {
            expect('{');
            Json j = Json::makeObject();
            skipWs();
            if (peek() == '}') { ++pos_; return j; }
            while (true) {
                skipWs();
                if (peek() != '"') throw error("expected string key");
                std::string key = parseString();
                expect(':');
                Json val = parseValue();
                j.object.emplace_back(std::move(key), std::move(val));
                skipWs();
                char c = get();
                if (c == '}') break;
                if (c != ',') throw error("expected ',' or '}'");
            }
            return j;
        }
    };

    static Json parse(const std::string& text) { return Parser(text).parse(); }
};

}  // namespace pcal
