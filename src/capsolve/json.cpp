#include "capsolve/json.h"

#include <cctype>
#include <cerrno>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <sstream>

namespace capsolve {
namespace json {

ValuePtr Value::make_null() {
    auto v = std::make_shared<Value>();
    v->type = Null;
    return v;
}
ValuePtr Value::make_bool(bool b) {
    auto v = std::make_shared<Value>();
    v->type = Bool;
    v->boolean = b;
    return v;
}
ValuePtr Value::make_number(double d) {
    auto v = std::make_shared<Value>();
    v->type = Number;
    v->number = d;
    return v;
}
ValuePtr Value::make_string(std::string s) {
    auto v = std::make_shared<Value>();
    v->type = String;
    v->string = std::move(s);
    return v;
}
ValuePtr Value::make_array() {
    auto v = std::make_shared<Value>();
    v->type = Array;
    return v;
}
ValuePtr Value::make_object() {
    auto v = std::make_shared<Value>();
    v->type = Object;
    return v;
}

ValuePtr Value::get(const std::string& key) const {
    for (const auto& kv : object) {
        if (kv.first == key) return kv.second;
    }
    return nullptr;
}

bool Value::has(const std::string& key) const { return get(key) != nullptr; }

double Value::num_or(const std::string& key, double def) const {
    auto v = get(key);
    if (!v || !v->is_number()) return def;
    return v->number;
}

double Value::num_req(const std::string& key) const {
    auto v = get(key);
    if (!v || !v->is_number()) {
        throw std::runtime_error("missing numeric field \"" + key + "\"");
    }
    return v->number;
}

std::string Value::str_or(const std::string& key, const std::string& def) const {
    auto v = get(key);
    if (!v || !v->is_string()) return def;
    return v->string;
}

std::string Value::str_req(const std::string& key) const {
    auto v = get(key);
    if (!v || !v->is_string()) {
        throw std::runtime_error("missing string field \"" + key + "\"");
    }
    return v->string;
}

bool Value::bool_or(const std::string& key, bool def) const {
    auto v = get(key);
    if (!v || !v->is_bool()) return def;
    return v->boolean;
}

const ValuePtr& Value::at(size_t i) const { return array.at(i); }

size_t Value::size() const {
    if (is_array()) return array.size();
    if (is_object()) return object.size();
    return 0;
}

void Value::set(const std::string& key, ValuePtr v) {
    for (auto& kv : object) {
        if (kv.first == key) {
            kv.second = std::move(v);
            return;
        }
    }
    object.emplace_back(key, std::move(v));
}

std::string escape(const std::string& s) {
    std::string out;
    out.reserve(s.size() + 8);
    for (char c : s) {
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\b': out += "\\b"; break;
            case '\f': out += "\\f"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (static_cast<unsigned char>(c) < 0x20) {
                    char buf[8];
                    std::snprintf(buf, sizeof(buf), "\\u%04x",
                                  static_cast<unsigned>(c));
                    out += buf;
                } else {
                    out += c;
                }
        }
    }
    return out;
}

static void dump_into(const Value& v, std::ostringstream& os, int indent,
                      int depth) {
    auto pad = [&](int extra) {
        if (indent <= 0) return std::string();
        return std::string(static_cast<size_t>((depth + extra) * indent), ' ');
    };
    switch (v.type) {
        case Value::Null: os << "null"; break;
        case Value::Bool: os << (v.boolean ? "true" : "false"); break;
        case Value::Number: {
            if (!std::isfinite(v.number)) {
                os << "null";
            } else if (v.number == static_cast<double>(static_cast<long long>(v.number)) &&
                       std::fabs(v.number) < 1e15) {
                os << static_cast<long long>(v.number);
            } else {
                char buf[64];
                std::snprintf(buf, sizeof(buf), "%.17g", v.number);
                os << buf;
            }
            break;
        }
        case Value::String: os << '"' << escape(v.string) << '"'; break;
        case Value::Array: {
            if (v.array.empty()) {
                os << "[]";
                break;
            }
            os << '[';
            for (size_t i = 0; i < v.array.size(); ++i) {
                if (i) os << ',';
                if (indent > 0) os << '\n' << pad(1);
                dump_into(*v.array[i], os, indent, depth + 1);
            }
            if (indent > 0) os << '\n' << pad(0);
            os << ']';
            break;
        }
        case Value::Object: {
            if (v.object.empty()) {
                os << "{}";
                break;
            }
            os << '{';
            for (size_t i = 0; i < v.object.size(); ++i) {
                if (i) os << ',';
                if (indent > 0) os << '\n' << pad(1);
                os << '"' << escape(v.object[i].first) << '"' << ':';
                if (indent > 0) os << ' ';
                dump_into(*v.object[i].second, os, indent, depth + 1);
            }
            if (indent > 0) os << '\n' << pad(0);
            os << '}';
            break;
        }
    }
}

std::string Value::dump(int indent) const {
    std::ostringstream os;
    dump_into(*this, os, indent, 0);
    return os.str();
}

namespace {

struct Parser {
    const std::string& s;
    size_t i = 0;
    std::string err;

    explicit Parser(const std::string& text) : s(text) {}

    void skip() {
        while (i < s.size()) {
            char c = s[i];
            if (c == ' ' || c == '\t' || c == '\n' || c == '\r') {
                ++i;
            } else if (c == '/' && i + 1 < s.size() && s[i + 1] == '/') {
                i += 2;
                while (i < s.size() && s[i] != '\n') ++i;
            } else {
                break;
            }
        }
    }

    bool fail(const std::string& m) {
        if (err.empty()) {
            size_t line = 1, col = 1;
            for (size_t k = 0; k < i && k < s.size(); ++k) {
                if (s[k] == '\n') {
                    ++line;
                    col = 1;
                } else {
                    ++col;
                }
            }
            char buf[128];
            std::snprintf(buf, sizeof(buf), " at line %zu col %zu", line, col);
            err = m + buf;
        }
        return false;
    }

    ValuePtr value() {
        skip();
        if (i >= s.size()) {
            fail("unexpected end of input");
            return nullptr;
        }
        char c = s[i];
        if (c == '{') return object();
        if (c == '[') return array();
        if (c == '"') {
            std::string str;
            if (!string(str)) return nullptr;
            return Value::make_string(std::move(str));
        }
        if (c == 't') {
            if (s.compare(i, 4, "true") == 0) {
                i += 4;
                return Value::make_bool(true);
            }
            fail("invalid token");
            return nullptr;
        }
        if (c == 'f') {
            if (s.compare(i, 5, "false") == 0) {
                i += 5;
                return Value::make_bool(false);
            }
            fail("invalid token");
            return nullptr;
        }
        if (c == 'n') {
            if (s.compare(i, 4, "null") == 0) {
                i += 4;
                return Value::make_null();
            }
            fail("invalid token");
            return nullptr;
        }
        if (c == '-' || std::isdigit(static_cast<unsigned char>(c))) {
            return number();
        }
        fail("unexpected character");
        return nullptr;
    }

    ValuePtr number() {
        size_t start = i;
        if (i < s.size() && s[i] == '-') ++i;
        while (i < s.size() &&
               (std::isdigit(static_cast<unsigned char>(s[i])) || s[i] == '.' ||
                s[i] == 'e' || s[i] == 'E' || s[i] == '+' || s[i] == '-')) {
            ++i;
        }
        std::string tok = s.substr(start, i - start);
        errno = 0;
        char* end = nullptr;
        double d = std::strtod(tok.c_str(), &end);
        if (errno != 0 || !end || *end != '\0' || tok.empty()) {
            fail("invalid number");
            return nullptr;
        }
        return Value::make_number(d);
    }

    bool string(std::string& out) {
        if (s[i] != '"') return fail("expected string"), false;
        ++i;
        out.clear();
        while (i < s.size()) {
            char c = s[i];
            if (c == '"') {
                ++i;
                return true;
            }
            if (c == '\\') {
                ++i;
                if (i >= s.size()) return fail("bad escape"), false;
                char e = s[i++];
                switch (e) {
                    case '"': out += '"'; break;
                    case '\\': out += '\\'; break;
                    case '/': out += '/'; break;
                    case 'b': out += '\b'; break;
                    case 'f': out += '\f'; break;
                    case 'n': out += '\n'; break;
                    case 'r': out += '\r'; break;
                    case 't': out += '\t'; break;
                    case 'u': {
                        if (i + 4 > s.size()) return fail("bad unicode"), false;
                        unsigned code = 0;
                        for (int k = 0; k < 4; ++k) {
                            char h = s[i + k];
                            code <<= 4;
                            if (h >= '0' && h <= '9')
                                code |= static_cast<unsigned>(h - '0');
                            else if (h >= 'a' && h <= 'f')
                                code |= static_cast<unsigned>(h - 'a' + 10);
                            else if (h >= 'A' && h <= 'F')
                                code |= static_cast<unsigned>(h - 'A' + 10);
                            else
                                return fail("bad unicode"), false;
                        }
                        i += 4;
                        // Encode as UTF-8; surrogate pairs are not merged.
                        if (code < 0x80) {
                            out += static_cast<char>(code);
                        } else if (code < 0x800) {
                            out += static_cast<char>(0xC0 | (code >> 6));
                            out += static_cast<char>(0x80 | (code & 0x3F));
                        } else {
                            out += static_cast<char>(0xE0 | (code >> 12));
                            out += static_cast<char>(0x80 | ((code >> 6) & 0x3F));
                            out += static_cast<char>(0x80 | (code & 0x3F));
                        }
                        break;
                    }
                    default: return fail("bad escape"), false;
                }
                continue;
            }
            if (static_cast<unsigned char>(c) < 0x20) {
                return fail("control character in string"), false;
            }
            out += c;
            ++i;
        }
        return fail("unterminated string"), false;
    }

    ValuePtr array() {
        ++i;  // '['
        auto v = Value::make_array();
        skip();
        if (i < s.size() && s[i] == ']') {
            ++i;
            return v;
        }
        while (true) {
            auto item = value();
            if (!item) return nullptr;
            v->array.push_back(item);
            skip();
            if (i >= s.size()) {
                fail("unterminated array");
                return nullptr;
            }
            if (s[i] == ',') {
                ++i;
                skip();
                continue;
            }
            if (s[i] == ']') {
                ++i;
                return v;
            }
            fail("expected ',' or ']'");
            return nullptr;
        }
    }

    ValuePtr object() {
        ++i;  // '{'
        auto v = Value::make_object();
        skip();
        if (i < s.size() && s[i] == '}') {
            ++i;
            return v;
        }
        while (true) {
            skip();
            std::string key;
            if (!string(key)) return nullptr;
            skip();
            if (i >= s.size() || s[i] != ':') {
                fail("expected ':'");
                return nullptr;
            }
            ++i;
            auto item = value();
            if (!item) return nullptr;
            v->object.emplace_back(std::move(key), item);
            skip();
            if (i >= s.size()) {
                fail("unterminated object");
                return nullptr;
            }
            if (s[i] == ',') {
                ++i;
                continue;
            }
            if (s[i] == '}') {
                ++i;
                return v;
            }
            fail("expected ',' or '}'");
            return nullptr;
        }
    }
};

}  // namespace

ValuePtr parse(const std::string& text, std::string* error) {
    Parser p(text);
    auto v = p.value();
    if (!v) {
        if (error) *error = p.err.empty() ? "parse error" : p.err;
        return nullptr;
    }
    p.skip();
    if (p.i != text.size()) {
        if (error) *error = "trailing characters after JSON value";
        return nullptr;
    }
    return v;
}

ValuePtr parse_file(const std::string& path, std::string* error) {
    std::ifstream in(path, std::ios::binary);
    if (!in) {
        if (error) *error = "cannot open '" + path + "'";
        return nullptr;
    }
    std::ostringstream buf;
    buf << in.rdbuf();
    return parse(buf.str(), error);
}

}  // namespace json
}  // namespace capsolve
