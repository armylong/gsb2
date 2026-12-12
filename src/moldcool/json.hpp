#pragma once

// Minimal, deterministic JSON parser / writer for moldcool.
// Header-only, C++17. Not a general-purpose JSON library: enough for case
// files and result documents, with clear error messages.

#include <cstdint>
#include <cmath>
#include <fstream>
#include <iomanip>
#include <sstream>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace moldcool {

class Json {
public:
    enum Type { Null, Bool, Number, String, Array, Object };

    Type type = Null;
    bool boolean = false;
    double number = 0.0;
    std::string string;
    std::vector<Json> array;
    std::vector<std::pair<std::string, Json>> object;

    Json() = default;
    Json(std::nullptr_t) {}
    Json(bool v) : type(Bool), boolean(v) {}
    Json(int v) : type(Number), number(static_cast<double>(v)) {}
    Json(long v) : type(Number), number(static_cast<double>(v)) {}
    Json(long long v) : type(Number), number(static_cast<double>(v)) {}
    Json(unsigned long long v) : type(Number), number(static_cast<double>(v)) {}
    Json(double v) : type(Number), number(v) {}
    Json(const char* v) : type(String), string(v ? v : "") {}
    Json(const std::string& v) : type(String), string(v) {}

    static Json makeObject() { Json j; j.type = Object; return j; }
    static Json makeArray() { Json j; j.type = Array; return j; }

    bool isNull() const { return type == Null; }
    bool isBool() const { return type == Bool; }
    bool isNumber() const { return type == Number; }
    bool isString() const { return type == String; }
    bool isArray() const { return type == Array; }
    bool isObject() const { return type == Object; }

    const Json* find(const std::string& key) const {
        if (type != Object) return nullptr;
        for (const auto& kv : object)
            if (kv.first == key) return &kv.second;
        return nullptr;
    }
    Json* findMut(const std::string& key) {
        if (type != Object) return nullptr;
        for (auto& kv : object)
            if (kv.first == key) return &kv.second;
        return nullptr;
    }
    bool has(const std::string& key) const { return find(key) != nullptr; }

    const Json& at(const std::string& key) const {
        const Json* p = find(key);
        if (!p) throw std::runtime_error("JSON: missing required key '" + key + "'");
        return *p;
    }
    const Json& atIndex(size_t i) const {
        if (type != Array || i >= array.size())
            throw std::runtime_error("JSON: array index out of range");
        return array[i];
    }

    double asNumber() const {
        if (type == Number) return number;
        if (type == Bool) return boolean ? 1.0 : 0.0;
        if (type == String) return std::stod(string);
        throw std::runtime_error("JSON: expected number");
    }
    double asNumber(double fallback) const {
        return isNumber() ? number : fallback;
    }
    int asInt() const { return static_cast<int>(asNumber()); }
    int asInt(int fallback) const { return isNumber() ? static_cast<int>(number) : fallback; }
    bool asBool() const {
        if (type == Bool) return boolean;
        if (type == Number) return number != 0.0;
        throw std::runtime_error("JSON: expected bool");
    }
    bool asBool(bool fallback) const { return isBool() ? boolean : (isNumber() ? number != 0 : fallback); }
    const std::string& asString() const {
        if (type == String) return string;
        throw std::runtime_error("JSON: expected string");
    }
    std::string asString(const std::string& fallback) const {
        return isString() ? string : fallback;
    }
    const std::vector<Json>& asArray() const {
        if (type != Array) throw std::runtime_error("JSON: expected array");
        return array;
    }

    Json& push(Json v) {
        if (type != Array) { type = Array; array.clear(); }
        array.push_back(std::move(v));
        return array.back();
    }
    void set(const std::string& key, Json v) {
        if (type != Object) { type = Object; object.clear(); }
        for (auto& kv : object) {
            if (kv.first == key) { kv.second = std::move(v); return; }
        }
        object.emplace_back(key, std::move(v));
    }

    std::string dump(int indent = 2) const {
        std::ostringstream out;
        dumpTo(out, indent, 0);
        out << '\n';
        return out.str();
    }

    static Json parse(const std::string& text) {
        Parser p(text);
        p.skipWs();
        Json j = p.parseValue();
        p.skipWs();
        if (p.pos != text.size())
            throw p.error("trailing characters after JSON value");
        return j;
    }

    static Json parseFile(const std::string& path) {
        std::ifstream f(path, std::ios::binary);
        if (!f) throw std::runtime_error("cannot open JSON file: " + path);
        std::ostringstream ss;
        ss << f.rdbuf();
        return parse(ss.str());
    }

    void writeFile(const std::string& path, int indent = 2) const {
        std::ofstream f(path, std::ios::binary | std::ios::trunc);
        if (!f) throw std::runtime_error("cannot write file: " + path);
        f << dump(indent);
        if (!f) throw std::runtime_error("failed writing file: " + path);
    }

private:
    static void appendEscaped(std::ostringstream& out, const std::string& s) {
        out << '"';
        for (unsigned char c : s) {
            switch (c) {
                case '"': out << "\\\""; break;
                case '\\': out << "\\\\"; break;
                case '\b': out << "\\b"; break;
                case '\f': out << "\\f"; break;
                case '\n': out << "\\n"; break;
                case '\r': out << "\\r"; break;
                case '\t': out << "\\t"; break;
                default:
                    if (c < 0x20) {
                        char buf[8];
                        std::snprintf(buf, sizeof(buf), "\\u%04x", c);
                        out << buf;
                    } else {
                        out << static_cast<char>(c);
                    }
            }
        }
        out << '"';
    }

    static std::string formatNumber(double v) {
        if (std::isnan(v)) return "null";
        if (std::isinf(v)) return v < 0 ? "-1e9999" : "1e9999";
        std::ostringstream s;
        s << std::setprecision(17) << v;
        return s.str();
    }

    void dumpTo(std::ostringstream& out, int indent, int depth) const {
        std::string pad(depth * indent, ' ');
        std::string pad1((depth + 1) * indent, ' ');
        switch (type) {
            case Null: out << "null"; break;
            case Bool: out << (boolean ? "true" : "false"); break;
            case Number: out << formatNumber(number); break;
            case String: appendEscaped(out, string); break;
            case Array: {
                if (array.empty()) { out << "[]"; break; }
                out << '[';
                for (size_t i = 0; i < array.size(); ++i) {
                    if (i) out << ',';
                    out << '\n' << pad1;
                    array[i].dumpTo(out, indent, depth + 1);
                }
                out << '\n' << pad << ']';
                break;
            }
            case Object: {
                if (object.empty()) { out << "{}"; break; }
                out << '{';
                for (size_t i = 0; i < object.size(); ++i) {
                    if (i) out << ',';
                    out << '\n' << pad1;
                    appendEscaped(out, object[i].first);
                    out << ": ";
                    object[i].second.dumpTo(out, indent, depth + 1);
                }
                out << '\n' << pad << '}';
                break;
            }
        }
    }

    struct Parser {
        const std::string& s;
        size_t pos = 0;
        explicit Parser(const std::string& text) : s(text) {}

        std::runtime_error error(const std::string& msg) const {
            size_t line = 1, col = 1;
            for (size_t i = 0; i < pos && i < s.size(); ++i) {
                if (s[i] == '\n') { ++line; col = 1; } else { ++col; }
            }
            return std::runtime_error("JSON parse error at line " + std::to_string(line) +
                                      ", col " + std::to_string(col) + ": " + msg);
        }
        char peek() const { if (pos >= s.size()) throw error("unexpected end of input"); return s[pos]; }
        char get() { char c = peek(); ++pos; return c; }
        void skipWs() {
            while (pos < s.size()) {
                char c = s[pos];
                if (c == ' ' || c == '\t' || c == '\n' || c == '\r') ++pos;
                else break;
            }
        }
        bool consumeLiteral(const char* lit) {
            size_t n = std::string(lit).size();
            if (s.compare(pos, n, lit) == 0) { pos += n; return true; }
            return false;
        }
        Json parseValue() {
            skipWs();
            if (pos >= s.size()) throw error("expected value");
            char c = s[pos];
            if (c == '{') return parseObject();
            if (c == '[') return parseArray();
            if (c == '"') return Json(parseString());
            if (c == 't') { if (consumeLiteral("true")) return Json(true); throw error("bad literal"); }
            if (c == 'f') { if (consumeLiteral("false")) return Json(false); throw error("bad literal"); }
            if (c == 'n') { if (consumeLiteral("null")) return Json(nullptr); throw error("bad literal"); }
            return parseNumber();
        }
        Json parseObject() {
            get(); // {
            Json j = Json::makeObject();
            skipWs();
            if (peek() == '}') { get(); return j; }
            while (true) {
                skipWs();
                if (peek() != '"') throw error("expected string key");
                std::string key = parseString();
                skipWs();
                if (get() != ':') throw error("expected ':'");
                Json val = parseValue();
                j.object.emplace_back(std::move(key), std::move(val));
                skipWs();
                char c = get();
                if (c == ',') continue;
                if (c == '}') break;
                throw error("expected ',' or '}'");
            }
            return j;
        }
        Json parseArray() {
            get(); // [
            Json j = Json::makeArray();
            skipWs();
            if (peek() == ']') { get(); return j; }
            while (true) {
                j.push(parseValue());
                skipWs();
                char c = get();
                if (c == ',') continue;
                if (c == ']') break;
                throw error("expected ',' or ']'");
            }
            return j;
        }
        std::string parseString() {
            get(); // opening quote
            std::string out;
            while (true) {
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
                            unsigned cp = parseHex4();
                            if (cp >= 0xD800 && cp <= 0xDBFF) {
                                if (get() != '\\' || get() != 'u') throw error("bad surrogate escape");
                                unsigned lo = parseHex4();
                                if (lo < 0xDC00 || lo > 0xDFFF) throw error("bad low surrogate");
                                cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
                            }
                            appendUtf8(out, cp);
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
        unsigned parseHex4() {
            unsigned v = 0;
            for (int i = 0; i < 4; ++i) {
                char c = get();
                v <<= 4;
                if (c >= '0' && c <= '9') v |= static_cast<unsigned>(c - '0');
                else if (c >= 'a' && c <= 'f') v |= static_cast<unsigned>(c - 'a' + 10);
                else if (c >= 'A' && c <= 'F') v |= static_cast<unsigned>(c - 'A' + 10);
                else throw error("bad hex digit");
            }
            return v;
        }
        static void appendUtf8(std::string& out, unsigned cp) {
            if (cp < 0x80) out.push_back(static_cast<char>(cp));
            else if (cp < 0x800) {
                out.push_back(static_cast<char>(0xC0 | (cp >> 6)));
                out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
            } else if (cp < 0x10000) {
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
        Json parseNumber() {
            size_t start = pos;
            if (peek() == '-') ++pos;
            while (pos < s.size()) {
                char c = s[pos];
                if ((c >= '0' && c <= '9') || c == '.' || c == 'e' || c == 'E' || c == '+' || c == '-')
                    ++pos;
                else break;
            }
            std::string tok = s.substr(start, pos - start);
            try {
                return Json(std::stod(tok));
            } catch (...) {
                throw error("invalid number '" + tok + "'");
            }
        }
    };
};

} // namespace moldcool
