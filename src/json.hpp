// Minimal JSON parser (objects, arrays, strings, numbers, bool, null).
// Sufficient for muffler config files. Not a general-purpose JSON library.
#pragma once
#include <string>
#include <vector>
#include <map>
#include <memory>
#include <cstdint>
#include <stdexcept>
#include <sstream>
#include <cmath>

namespace mjson {

struct Value;
using ValuePtr = std::shared_ptr<Value>;

struct Value {
    enum Type { NUL, BOOL, NUM, STR, ARR, OBJ } type = NUL;
    bool b = false;
    double num = 0.0;
    std::string str;
    std::vector<ValuePtr> arr;
    std::map<std::string, ValuePtr> obj;

    bool is(Type t) const { return type == t; }
    double asNum() const {
        if (type != NUM) throw std::runtime_error("JSON: expected number");
        return num;
    }
    const std::string& asStr() const {
        if (type != STR) throw std::runtime_error("JSON: expected string");
        return str;
    }
    bool asBool() const {
        if (type != BOOL) throw std::runtime_error("JSON: expected bool");
        return b;
    }
    const std::vector<ValuePtr>& asArr() const {
        if (type != ARR) throw std::runtime_error("JSON: expected array");
        return arr;
    }
    ValuePtr at(const std::string& k) const {
        if (type != OBJ) throw std::runtime_error("JSON: expected object");
        auto it = obj.find(k);
        if (it == obj.end()) throw std::runtime_error("JSON: missing key: " + k);
        return it->second;
    }
    bool has(const std::string& k) const {
        return type == OBJ && obj.count(k) > 0;
    }
};

class Parser {
public:
    explicit Parser(const std::string& s) : s_(s) {}

    ValuePtr parse() {
        skipWs();
        ValuePtr v = parseValue();
        skipWs();
        if (pos_ != s_.size()) throw std::runtime_error("JSON: trailing characters");
        return v;
    }

private:
    const std::string& s_;
    size_t pos_ = 0;

    void skipWs() {
        while (pos_ < s_.size()) {
            char c = s_[pos_];
            if (c == ' ' || c == '\t' || c == '\n' || c == '\r') ++pos_;
            else break;
        }
    }

    char peek() {
        if (pos_ >= s_.size()) throw std::runtime_error("JSON: unexpected end");
        return s_[pos_];
    }

    ValuePtr parseValue() {
        skipWs();
        char c = peek();
        if (c == '{') return parseObj();
        if (c == '[') return parseArr();
        if (c == '"') {
            auto v = std::make_shared<Value>();
            v->type = Value::STR;
            v->str = parseStr();
            return v;
        }
        if (c == 't' || c == 'f') return parseBool();
        if (c == 'n') return parseNull();
        return parseNum();
    }

    ValuePtr parseObj() {
        auto v = std::make_shared<Value>();
        v->type = Value::OBJ;
        ++pos_; // {
        skipWs();
        if (peek() == '}') { ++pos_; return v; }
        while (true) {
            skipWs();
            std::string key = parseStr();
            skipWs();
            if (peek() != ':') throw std::runtime_error("JSON: expected ':'");
            ++pos_;
            ValuePtr val = parseValue();
            v->obj[key] = val;
            skipWs();
            char c = peek();
            if (c == ',') { ++pos_; continue; }
            if (c == '}') { ++pos_; break; }
            throw std::runtime_error("JSON: expected ',' or '}'");
        }
        return v;
    }

    ValuePtr parseArr() {
        auto v = std::make_shared<Value>();
        v->type = Value::ARR;
        ++pos_; // [
        skipWs();
        if (peek() == ']') { ++pos_; return v; }
        while (true) {
            ValuePtr val = parseValue();
            v->arr.push_back(val);
            skipWs();
            char c = peek();
            if (c == ',') { ++pos_; continue; }
            if (c == ']') { ++pos_; break; }
            throw std::runtime_error("JSON: expected ',' or ']'");
        }
        return v;
    }

    std::string parseStr() {
        if (peek() != '"') throw std::runtime_error("JSON: expected string");
        ++pos_;
        std::string out;
        while (true) {
            if (pos_ >= s_.size()) throw std::runtime_error("JSON: unterminated string");
            char c = s_[pos_++];
            if (c == '"') break;
            if (c == '\\') {
                if (pos_ >= s_.size()) throw std::runtime_error("JSON: bad escape");
                char e = s_[pos_++];
                switch (e) {
                    case '"': out.push_back('"'); break;
                    case '\\': out.push_back('\\'); break;
                    case '/': out.push_back('/'); break;
                    case 'b': out.push_back('\b'); break;
                    case 'f': out.push_back('\f'); break;
                    case 'n': out.push_back('\n'); break;
                    case 'r': out.push_back('\r'); break;
                    case 't': out.push_back('\t'); break;
                    default: throw std::runtime_error("JSON: unsupported escape");
                }
            } else {
                out.push_back(c);
            }
        }
        return out;
    }

    ValuePtr parseBool() {
        if (s_.compare(pos_, 4, "true") == 0) {
            pos_ += 4;
            auto v = std::make_shared<Value>();
            v->type = Value::BOOL; v->b = true;
            return v;
        }
        if (s_.compare(pos_, 5, "false") == 0) {
            pos_ += 5;
            auto v = std::make_shared<Value>();
            v->type = Value::BOOL; v->b = false;
            return v;
        }
        throw std::runtime_error("JSON: bad literal");
    }

    ValuePtr parseNull() {
        if (s_.compare(pos_, 4, "null") == 0) {
            pos_ += 4;
            return std::make_shared<Value>();
        }
        throw std::runtime_error("JSON: bad literal");
    }

    ValuePtr parseNum() {
        size_t start = pos_;
        if (peek() == '-' || peek() == '+') ++pos_;
        while (pos_ < s_.size()) {
            char c = s_[pos_];
            if ((c >= '0' && c <= '9') || c == '.' || c == 'e' || c == 'E' ||
                c == '+' || c == '-') ++pos_;
            else break;
        }
        auto v = std::make_shared<Value>();
        v->type = Value::NUM;
        try {
            v->num = std::stod(s_.substr(start, pos_ - start));
        } catch (...) {
            throw std::runtime_error("JSON: bad number");
        }
        return v;
    }
};

inline ValuePtr parse(const std::string& s) {
    Parser p(s);
    return p.parse();
}

} // namespace mjson
