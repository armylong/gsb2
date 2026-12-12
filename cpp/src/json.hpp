// json.hpp — minimal strict JSON reader/writer (no external dependencies).
//
// Supported: objects, arrays, strings (with \uXXXX escapes), numbers,
// true/false/null.  The parser rejects trailing garbage and is iterative in
// nesting depth only via recursion; inputs used by this project are shallow.
#pragma once

#include <cctype>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <map>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

namespace json {

class Value;
using Array = std::vector<Value>;
using Object = std::map<std::string, Value>;

enum class Type { Null, Bool, Number, String, Array, Object };

class Value {
 public:
  Value() : type_(Type::Null) {}
  Value(std::nullptr_t) : type_(Type::Null) {}
  Value(bool b) : type_(Type::Bool), bool_(b) {}
  Value(double d) : type_(Type::Number), num_(d) {}
  Value(int i) : type_(Type::Number), num_(static_cast<double>(i)) {}
  Value(const char* s) : type_(Type::String), str_(s) {}
  Value(std::string s) : type_(Type::String), str_(std::move(s)) {}
  Value(Array a) : type_(Type::Array), arr_(std::move(a)) {}
  Value(Object o) : type_(Type::Object), obj_(std::move(o)) {}

  Type type() const { return type_; }
  bool is_null() const { return type_ == Type::Null; }
  bool is_bool() const { return type_ == Type::Bool; }
  bool is_number() const { return type_ == Type::Number; }
  bool is_string() const { return type_ == Type::String; }
  bool is_array() const { return type_ == Type::Array; }
  bool is_object() const { return type_ == Type::Object; }

  bool as_bool() const { require(Type::Bool, "bool"); return bool_; }
  double as_number() const { require(Type::Number, "number"); return num_; }
  const std::string& as_string() const { require(Type::String, "string"); return str_; }
  const Array& as_array() const { require(Type::Array, "array"); return arr_; }
  const Object& as_object() const { require(Type::Object, "object"); return obj_; }
  Array& array() { require(Type::Array, "array"); return arr_; }
  Object& object() { require(Type::Object, "object"); return obj_; }

  bool has(const std::string& k) const { return type_ == Type::Object && obj_.count(k) > 0; }
  const Value& at(const std::string& k) const {
    require(Type::Object, "object");
    auto it = obj_.find(k);
    if (it == obj_.end()) throw std::runtime_error("missing JSON key: " + k);
    return it->second;
  }
  const Value* find(const std::string& k) const {
    if (type_ != Type::Object) return nullptr;
    auto it = obj_.find(k);
    return it == obj_.end() ? nullptr : &it->second;
  }

  // Convenience accessors with defaults.
  double num_or(const std::string& k, double dflt) const {
    const Value* v = find(k);
    return (v && v->is_number()) ? v->as_number() : dflt;
  }
  std::string str_or(const std::string& k, const std::string& dflt) const {
    const Value* v = find(k);
    return (v && v->is_string()) ? v->as_string() : dflt;
  }

  void set(const std::string& k, Value v) {
    if (type_ == Type::Null) type_ = Type::Object;
    require(Type::Object, "object");
    obj_[k] = std::move(v);
  }
  void push(Value v) {
    if (type_ == Type::Null) type_ = Type::Array;
    require(Type::Array, "array");
    arr_.push_back(std::move(v));
  }

  std::string dump(int indent = 0) const {
    std::string out;
    dump_to(out, indent, 0);
    return out;
  }

 private:
  void require(Type t, const char* what) const {
    if (type_ != t) throw std::runtime_error(std::string("JSON value is not a ") + what);
  }

  static void escape(std::string& out, const std::string& s) {
    out += '"';
    for (unsigned char c : s) {
      switch (c) {
        case '"': out += "\\\""; break;
        case '\\': out += "\\\\"; break;
        case '\n': out += "\\n"; break;
        case '\r': out += "\\r"; break;
        case '\t': out += "\\t"; break;
        default:
          if (c < 0x20) {
            char buf[8];
            std::snprintf(buf, sizeof buf, "\\u%04x", c);
            out += buf;
          } else {
            out += static_cast<char>(c);
          }
      }
    }
    out += '"';
  }

  static void number_to(std::string& out, double d) {
    if (!std::isfinite(d)) { out += "null"; return; }
    char buf[40];
    if (d == std::floor(d) && std::fabs(d) < 1e15) {
      std::snprintf(buf, sizeof buf, "%.0f", d);
    } else {
      std::snprintf(buf, sizeof buf, "%.17g", d);
    }
    out += buf;
  }

  void indent_to(std::string& out, int indent, int depth) const {
    if (indent <= 0) return;
    out += '\n';
    out.append(static_cast<size_t>(indent) * depth, ' ');
  }

  void dump_to(std::string& out, int indent, int depth) const {
    switch (type_) {
      case Type::Null: out += "null"; break;
      case Type::Bool: out += bool_ ? "true" : "false"; break;
      case Type::Number: number_to(out, num_); break;
      case Type::String: escape(out, str_); break;
      case Type::Array: {
        out += '[';
        for (size_t i = 0; i < arr_.size(); ++i) {
          if (i) out += ',';
          indent_to(out, indent, depth + 1);
          arr_[i].dump_to(out, indent, depth + 1);
        }
        if (!arr_.empty()) indent_to(out, indent, depth);
        out += ']';
        break;
      }
      case Type::Object: {
        out += '{';
        bool first = true;
        for (const auto& kv : obj_) {
          if (!first) out += ',';
          first = false;
          indent_to(out, indent, depth + 1);
          escape(out, kv.first);
          out += indent > 0 ? ": " : ":";
          kv.second.dump_to(out, indent, depth + 1);
        }
        if (!first) indent_to(out, indent, depth);
        out += '}';
        break;
      }
    }
  }

  Type type_ = Type::Null;
  bool bool_ = false;
  double num_ = 0.0;
  std::string str_;
  Array arr_;
  Object obj_;
};

class Parser {
 public:
  explicit Parser(const std::string& text) : s_(text) {}

  Value parse() {
    skip_ws();
    Value v = parse_value(0);
    skip_ws();
    if (pos_ != s_.size()) fail("trailing characters");
    return v;
  }

 private:
  [[noreturn]] void fail(const std::string& msg) const {
    size_t line = 1, col = 1;
    for (size_t i = 0; i < pos_ && i < s_.size(); ++i) {
      if (s_[i] == '\n') { ++line; col = 1; } else { ++col; }
    }
    throw std::runtime_error("JSON parse error at line " + std::to_string(line) +
                             ", column " + std::to_string(col) + ": " + msg);
  }

  void skip_ws() {
    while (pos_ < s_.size()) {
      char c = s_[pos_];
      if (c == ' ' || c == '\t' || c == '\n' || c == '\r') { ++pos_; continue; }
      // Tolerate // line comments; handy for hand-edited inputs.
      if (c == '/' && pos_ + 1 < s_.size() && s_[pos_ + 1] == '/') {
        while (pos_ < s_.size() && s_[pos_] != '\n') ++pos_;
        continue;
      }
      break;
    }
  }

  char peek() const {
    if (pos_ >= s_.size()) throw std::runtime_error("JSON parse error: unexpected end of input");
    return s_[pos_];
  }

  bool consume(const char* lit) {
    size_t n = std::char_traits<char>::length(lit);
    if (s_.compare(pos_, n, lit) == 0) { pos_ += n; return true; }
    return false;
  }

  Value parse_value(int depth) {
    if (depth > 200) fail("nesting too deep");
    char c = peek();
    switch (c) {
      case '{': return parse_object(depth);
      case '[': return parse_array(depth);
      case '"': return Value(parse_string());
      case 't': if (consume("true")) return Value(true); break;
      case 'f': if (consume("false")) return Value(false); break;
      case 'n': if (consume("null")) return Value(nullptr); break;
      default:
        if (c == '-' || (c >= '0' && c <= '9')) return Value(parse_number());
        break;
    }
    fail(std::string("unexpected character '") + c + "'");
  }

  Value parse_object(int depth) {
    ++pos_;  // '{'
    Object o;
    skip_ws();
    if (peek() == '}') { ++pos_; return Value(std::move(o)); }
    while (true) {
      skip_ws();
      if (peek() != '"') fail("expected object key");
      std::string k = parse_string();
      skip_ws();
      if (peek() != ':') fail("expected ':'");
      ++pos_;
      skip_ws();
      o.emplace(std::move(k), parse_value(depth + 1));
      skip_ws();
      char c = peek();
      if (c == ',') { ++pos_; continue; }
      if (c == '}') { ++pos_; break; }
      fail("expected ',' or '}'");
    }
    return Value(std::move(o));
  }

  Value parse_array(int depth) {
    ++pos_;  // '['
    Array a;
    skip_ws();
    if (peek() == ']') { ++pos_; return Value(std::move(a)); }
    while (true) {
      skip_ws();
      a.push_back(parse_value(depth + 1));
      skip_ws();
      char c = peek();
      if (c == ',') { ++pos_; continue; }
      if (c == ']') { ++pos_; break; }
      fail("expected ',' or ']'");
    }
    return Value(std::move(a));
  }

  static void append_utf8(std::string& out, uint32_t cp) {
    if (cp <= 0x7F) {
      out += static_cast<char>(cp);
    } else if (cp <= 0x7FF) {
      out += static_cast<char>(0xC0 | (cp >> 6));
      out += static_cast<char>(0x80 | (cp & 0x3F));
    } else if (cp <= 0xFFFF) {
      out += static_cast<char>(0xE0 | (cp >> 12));
      out += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
      out += static_cast<char>(0x80 | (cp & 0x3F));
    } else {
      out += static_cast<char>(0xF0 | (cp >> 18));
      out += static_cast<char>(0x80 | ((cp >> 12) & 0x3F));
      out += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
      out += static_cast<char>(0x80 | (cp & 0x3F));
    }
  }

  uint32_t parse_hex4() {
    uint32_t v = 0;
    for (int i = 0; i < 4; ++i) {
      if (pos_ >= s_.size()) fail("truncated \\u escape");
      char c = s_[pos_++];
      v <<= 4;
      if (c >= '0' && c <= '9') v |= static_cast<uint32_t>(c - '0');
      else if (c >= 'a' && c <= 'f') v |= static_cast<uint32_t>(c - 'a' + 10);
      else if (c >= 'A' && c <= 'F') v |= static_cast<uint32_t>(c - 'A' + 10);
      else fail("bad hex digit");
    }
    return v;
  }

  std::string parse_string() {
    ++pos_;  // '"'
    std::string out;
    while (true) {
      if (pos_ >= s_.size()) fail("unterminated string");
      unsigned char c = static_cast<unsigned char>(s_[pos_++]);
      if (c == '"') break;
      if (c != '\\') { out += static_cast<char>(c); continue; }
      if (pos_ >= s_.size()) fail("unterminated escape");
      char e = s_[pos_++];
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
          uint32_t cp = parse_hex4();
          if (cp >= 0xD800 && cp <= 0xDBFF && pos_ + 1 < s_.size() &&
              s_[pos_] == '\\' && s_[pos_ + 1] == 'u') {
            pos_ += 2;
            uint32_t lo = parse_hex4();
            cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
          }
          append_utf8(out, cp);
          break;
        }
        default: fail("bad escape");
      }
    }
    return out;
  }

  double parse_number() {
    size_t start = pos_;
    if (s_[pos_] == '-') ++pos_;
    while (pos_ < s_.size() && std::isdigit(static_cast<unsigned char>(s_[pos_]))) ++pos_;
    if (pos_ < s_.size() && s_[pos_] == '.') {
      ++pos_;
      while (pos_ < s_.size() && std::isdigit(static_cast<unsigned char>(s_[pos_]))) ++pos_;
    }
    if (pos_ < s_.size() && (s_[pos_] == 'e' || s_[pos_] == 'E')) {
      ++pos_;
      if (pos_ < s_.size() && (s_[pos_] == '+' || s_[pos_] == '-')) ++pos_;
      while (pos_ < s_.size() && std::isdigit(static_cast<unsigned char>(s_[pos_]))) ++pos_;
    }
    std::string tok = s_.substr(start, pos_ - start);
    if (tok.empty()) fail("expected number");
    char* end = nullptr;
    double v = std::strtod(tok.c_str(), &end);
    if (end != tok.c_str() + tok.size()) fail("malformed number");
    return v;
  }

  const std::string& s_;
  size_t pos_ = 0;
};

inline Value parse(const std::string& text) { return Parser(text).parse(); }

inline Value parse_file(const std::string& path) {
  std::ifstream f(path, std::ios::binary);
  if (!f) throw std::runtime_error("cannot open JSON file: " + path);
  std::ostringstream ss;
  ss << f.rdbuf();
  return parse(ss.str());
}

inline void write_file(const std::string& path, const std::string& text) {
  std::ofstream f(path, std::ios::binary);
  if (!f) throw std::runtime_error("cannot write file: " + path);
  f << text;
  if (!f) throw std::runtime_error("write failed: " + path);
}

}  // namespace json

