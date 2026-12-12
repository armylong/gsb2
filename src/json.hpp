// Minimal, dependency-free JSON parser / serializer for membrane-solver.
// Supports objects, arrays, strings (with escapes + \u surrogate pairs),
// numbers, true/false/null. Parsing errors carry a line/column location.
#pragma once

#include <cstdint>
#include <cstdio>
#include <cmath>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace mem {

struct Json {
  enum Type { Null, Bool, Number, String, Array, Object } type = Null;

  bool boolean = false;
  double number = 0.0;
  std::string str;
  std::vector<Json> arr;
  // Object members kept in insertion order; find() returns the last duplicate.
  std::vector<std::pair<std::string, Json>> obj;

  Json() = default;
  Json(std::nullptr_t) : type(Null) {}
  Json(bool b) : type(Bool), boolean(b) {}
  Json(int v) : type(Number), number(static_cast<double>(v)) {}
  Json(long long v) : type(Number), number(static_cast<double>(v)) {}
  Json(double v) : type(Number), number(v) {}
  Json(const char* s) : type(String), str(s) {}
  Json(const std::string& s) : type(String), str(s) {}

  static Json makeObject() { Json j; j.type = Object; return j; }
  static Json makeArray() { Json j; j.type = Array; return j; }

  bool is(Type t) const { return type == t; }
  bool has(const std::string& key) const { return find(key) != nullptr; }

  const Json* find(const std::string& key) const {
    if (type != Object) return nullptr;
    const Json* hit = nullptr;
    for (const auto& kv : obj)
      if (kv.first == key) hit = &kv.second;
    return hit;
  }
  Json* find(const std::string& key) {
    if (type != Object) return nullptr;
    Json* hit = nullptr;
    for (auto& kv : obj)
      if (kv.first == key) hit = &kv.second;
    return hit;
  }

  const Json& at(const std::string& key) const {
    const Json* p = find(key);
    if (!p) throw std::runtime_error("JSON: missing key '" + key + "'");
    return *p;
  }

  double num(const std::string& key, double def) const {
    const Json* p = find(key);
    return (p && p->type == Number) ? p->number : def;
  }
  double numOr(const std::string& key) const { return at(key).asNumber(); }
  std::string text(const std::string& key, const std::string& def = "") const {
    const Json* p = find(key);
    return (p && p->type == String) ? p->str : def;
  }
  bool flag(const std::string& key, bool def) const {
    const Json* p = find(key);
    return (p && p->type == Bool) ? p->boolean : def;
  }
  const Json& child(const std::string& key) const { return at(key); }

  double asNumber() const {
    if (type == Number) return number;
    if (type == Bool) return boolean ? 1.0 : 0.0;
    if (type == String) {
      try { return std::stod(str); } catch (...) {
        throw std::runtime_error("JSON: expected number, got string '" + str + "'");
      }
    }
    throw std::runtime_error("JSON: value is not a number");
  }
  const std::string& asString() const {
    if (type != String) throw std::runtime_error("JSON: value is not a string");
    return str;
  }
  bool asBool() const {
    if (type == Bool) return boolean;
    if (type == Number) return number != 0.0;
    throw std::runtime_error("JSON: value is not a boolean");
  }

  void push(Json v) {
    if (type != Array) throw std::runtime_error("JSON: not an array");
    arr.push_back(std::move(v));
  }
  void set(const std::string& key, Json v) {
    if (type != Object) throw std::runtime_error("JSON: not an object");
    for (auto& kv : obj)
      if (kv.first == key) { kv.second = std::move(v); return; }
    obj.emplace_back(key, std::move(v));
  }

  static Json parse(const std::string& text);
  std::string dump(int indent = 2) const;

 private:
  void dumpTo(std::string& out, int depth, int indent) const;
};

class JsonParseError : public std::runtime_error {
 public:
  JsonParseError(const std::string& msg, int line, int col)
      : std::runtime_error(msg + " (line " + std::to_string(line) + ", col " +
                           std::to_string(col) + ")") {}
};

namespace detail {

struct Parser {
  const std::string& s;
  size_t pos = 0;
  int line = 1, col = 1;

  explicit Parser(const std::string& src) : s(src) {}

  [[noreturn]] void fail(const std::string& msg) {
    throw JsonParseError(msg, line, col);
  }

  char peek() const { return pos < s.size() ? s[pos] : '\0'; }
  char get() {
    if (pos >= s.size()) fail("unexpected end of input");
    char c = s[pos++];
    if (c == '\n') { ++line; col = 1; } else { ++col; }
    return c;
  }
  void skipWs() {
    while (pos < s.size()) {
      char c = s[pos];
      if (c == ' ' || c == '\t' || c == '\r' || c == '\n') get();
      else break;
    }
  }
  void expect(char c) {
    skipWs();
    if (peek() != c)
      fail(std::string("expected '") + c + "' but got '" +
           std::string(1, peek()) + "'");
    get();
  }

  Json parseValue() {
    skipWs();
    if (pos >= s.size()) fail("unexpected end of input");
    char c = peek();
    if (c == '{') return parseObject();
    if (c == '[') return parseArray();
    if (c == '"') return Json(parseString());
    if (c == 't' || c == 'f') return parseBool();
    if (c == 'n') return parseNull();
    if (c == '-' || (c >= '0' && c <= '9')) return parseNumber();
    fail(std::string("unexpected character '") + c + "'");
  }

  Json parseObject() {
    get();  // {
    Json j = Json::makeObject();
    skipWs();
    if (peek() == '}') { get(); return j; }
    while (true) {
      skipWs();
      if (peek() != '"') fail("expected string key");
      std::string key = parseString();
      expect(':');
      Json val = parseValue();
      j.obj.emplace_back(std::move(key), std::move(val));
      skipWs();
      char c = get();
      if (c == '}') break;
      if (c != ',') fail("expected ',' or '}'");
    }
    return j;
  }

  Json parseArray() {
    get();  // [
    Json j = Json::makeArray();
    skipWs();
    if (peek() == ']') { get(); return j; }
    while (true) {
      j.arr.push_back(parseValue());
      skipWs();
      char c = get();
      if (c == ']') break;
      if (c != ',') fail("expected ',' or ']'");
    }
    return j;
  }

  static void encodeUtf8(unsigned cp, std::string& out) {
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

  unsigned parseHex4() {
    unsigned v = 0;
    for (int k = 0; k < 4; ++k) {
      char c = get();
      v <<= 4;
      if (c >= '0' && c <= '9') v += static_cast<unsigned>(c - '0');
      else if (c >= 'a' && c <= 'f') v += static_cast<unsigned>(c - 'a' + 10);
      else if (c >= 'A' && c <= 'F') v += static_cast<unsigned>(c - 'A' + 10);
      else fail("invalid \\u hex escape");
    }
    return v;
  }

  std::string parseString() {
    get();  // opening quote
    std::string out;
    while (true) {
      if (pos >= s.size()) fail("unterminated string");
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
              if (peek() != '\\') fail("expected low surrogate");
              get();
              if (get() != 'u') fail("bad surrogate escape");
              unsigned lo = parseHex4();
              if (lo < 0xDC00 || lo > 0xDFFF) fail("invalid low surrogate");
              cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
            } else if (cp >= 0xDC00 && cp <= 0xDFFF) {
              fail("unexpected low surrogate");
            }
            encodeUtf8(cp, out);
            break;
          }
          default: fail("invalid string escape");
        }
      } else {
        out.push_back(c);
      }
    }
    return out;
  }

  Json parseBool() {
    if (s.compare(pos, 4, "true") == 0) { pos += 4; col += 4; return Json(true); }
    if (s.compare(pos, 5, "false") == 0) { pos += 5; col += 5; return Json(false); }
    fail("invalid literal");
  }
  Json parseNull() {
    if (s.compare(pos, 4, "null") == 0) { pos += 4; col += 4; return Json(); }
    fail("invalid literal");
  }

  Json parseNumber() {
    size_t start = pos;
    if (peek() == '-') get();
    while (pos < s.size()) {
      char c = peek();
      if ((c >= '0' && c <= '9') || c == '.' || c == 'e' || c == 'E' ||
          c == '+' || c == '-')
        get();
      else
        break;
    }
    std::string token = s.substr(start, pos - start);
    try {
      size_t used = 0;
      double v = std::stod(token, &used);
      if (used != token.size()) throw std::runtime_error("trailing chars");
      return Json(v);
    } catch (...) {
      fail("invalid number '" + token + "'");
    }
  }
};

inline void dumpString(const std::string& s, std::string& out) {
  out.push_back('"');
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
  out.push_back('"');
}

inline void dumpNumber(double v, std::string& out) {
  if (!std::isfinite(v)) { out += "null"; return; }
  char buf[32];
  std::snprintf(buf, sizeof(buf), "%.17g", v);
  out += buf;
}

}  // namespace detail

inline Json Json::parse(const std::string& text) {
  detail::Parser p(text);
  Json j = p.parseValue();
  p.skipWs();
  if (p.pos != text.size())
    throw JsonParseError("trailing content after JSON value", p.line, p.col);
  return j;
}

inline void Json::dumpTo(std::string& out, int depth, int indent) const {
  std::string pad(static_cast<size_t>(depth * indent), ' ');
  std::string padIn(static_cast<size_t>((depth + 1) * indent), ' ');
  switch (type) {
    case Null: out += "null"; break;
    case Bool: out += boolean ? "true" : "false"; break;
    case Number: detail::dumpNumber(number, out); break;
    case String: detail::dumpString(str, out); break;
    case Array:
      if (arr.empty()) { out += "[]"; break; }
      out += "[\n";
      for (size_t i = 0; i < arr.size(); ++i) {
        out += padIn;
        arr[i].dumpTo(out, depth + 1, indent);
        if (i + 1 < arr.size()) out.push_back(',');
        out.push_back('\n');
      }
      out += pad; out.push_back(']');
      break;
    case Object:
      if (obj.empty()) { out += "{}"; break; }
      out += "{\n";
      for (size_t i = 0; i < obj.size(); ++i) {
        out += padIn;
        detail::dumpString(obj[i].first, out);
        out += ": ";
        obj[i].second.dumpTo(out, depth + 1, indent);
        if (i + 1 < obj.size()) out.push_back(',');
        out.push_back('\n');
      }
      out += pad; out.push_back('}');
      break;
  }
}

inline std::string Json::dump(int indent) const {
  std::string out;
  dumpTo(out, 0, indent);
  out.push_back('\n');
  return out;
}

}  // namespace mem
