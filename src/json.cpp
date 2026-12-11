#include "json.hpp"

#include <cmath>
#include <cstdio>
#include <cstdlib>

namespace mini_json {

namespace {

struct Parser {
  const std::string& s;
  std::size_t i = 0;
  explicit Parser(const std::string& text) : s(text) {}

  [[noreturn]] void fail(const std::string& what) const {
    throw std::runtime_error("json parse error at offset " + std::to_string(i) + ": " + what);
  }
  void skipWs() {
    while (i < s.size()) {
      char c = s[i];
      if (c == ' ' || c == '\t' || c == '\n' || c == '\r') ++i;
      else break;
    }
  }
  char peek() {
    skipWs();
    if (i >= s.size()) fail("unexpected end of input");
    return s[i];
  }
  void expect(char c) {
    skipWs();
    if (i >= s.size() || s[i] != c) fail(std::string("expected '") + c + "'");
    ++i;
  }
  bool consume(char c) {
    skipWs();
    if (i < s.size() && s[i] == c) { ++i; return true; }
    return false;
  }
  std::string parseString() {
    expect('"');
    std::string out;
    while (true) {
      if (i >= s.size()) fail("unterminated string");
      char c = s[i++];
      if (c == '"') break;
      if (c == '\\') {
        if (i >= s.size()) fail("bad escape");
        char e = s[i++];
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
            if (i + 4 > s.size()) fail("bad \\u escape");
            unsigned cp = std::strtoul(s.substr(i, 4).c_str(), nullptr, 16);
            i += 4;
            if (cp < 0x80) {
              out.push_back(static_cast<char>(cp));
            } else if (cp < 0x800) {
              out.push_back(static_cast<char>(0xC0 | (cp >> 6)));
              out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
            } else {
              out.push_back(static_cast<char>(0xE0 | (cp >> 12)));
              out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
              out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
            }
            break;
          }
          default: fail("unknown escape");
        }
      } else {
        out.push_back(c);
      }
    }
    return out;
  }
  Value parseValue() {
    char c = peek();
    if (c == '{') {
      ++i;
      Value v = Value::makeObject();
      if (consume('}')) return v;
      while (true) {
        std::string key = parseString();
        expect(':');
        v.set(key, parseValue());
        if (consume(',')) continue;
        expect('}');
        break;
      }
      return v;
    }
    if (c == '[') {
      ++i;
      Value v = Value::makeArray();
      if (consume(']')) return v;
      while (true) {
        v.push(parseValue());
        if (consume(',')) continue;
        expect(']');
        break;
      }
      return v;
    }
    if (c == '"') return Value::makeString(parseString());
    if (c == 't') {
      if (s.compare(i, 4, "true") != 0) fail("bad literal");
      i += 4;
      return Value::makeBool(true);
    }
    if (c == 'f') {
      if (s.compare(i, 5, "false") != 0) fail("bad literal");
      i += 5;
      return Value::makeBool(false);
    }
    if (c == 'n') {
      if (s.compare(i, 4, "null") != 0) fail("bad literal");
      i += 4;
      return Value();
    }
    // number
    std::size_t start = i;
    if (i < s.size() && (s[i] == '-' || s[i] == '+')) ++i;
    while (i < s.size() && ((s[i] >= '0' && s[i] <= '9') || s[i] == '.' || s[i] == 'e' || s[i] == 'E' ||
                            s[i] == '+' || s[i] == '-')) {
      ++i;
    }
    if (start == i) fail("expected value");
    // Keep the token alive while `end` points into it.
    const std::string token = s.substr(start, i - start);
    char* end = nullptr;
    const double d = std::strtod(token.c_str(), &end);
    if (end == nullptr || *end != '\0') fail("bad number");
    return Value::makeNumber(d);
  }
};

void dumpValue(const Value& v, std::string& out, int indent, int depth) {
  auto pad = [&](int d) { out.append(static_cast<std::size_t>(indent * d), ' '); };
  auto newline = [&](int d) {
    if (indent > 0) { out.push_back('\n'); pad(d); }
  };
  switch (v.type) {
    case Value::Type::Null: out += "null"; break;
    case Value::Type::Bool: out += v.b ? "true" : "false"; break;
    case Value::Type::Number: {
      char buf[64];
      std::snprintf(buf, sizeof(buf), "%.17g", v.num);
      out += buf;
      break;
    }
    case Value::Type::String: {
      out.push_back('"');
      for (char c : v.str) {
        switch (c) {
          case '"': out += "\\\""; break;
          case '\\': out += "\\\\"; break;
          case '\n': out += "\\n"; break;
          case '\r': out += "\\r"; break;
          case '\t': out += "\\t"; break;
          default:
            if (static_cast<unsigned char>(c) < 0x20) {
              char buf[8];
              std::snprintf(buf, sizeof(buf), "\\u%04x", static_cast<unsigned>(c));
              out += buf;
            } else {
              out.push_back(c);
            }
        }
      }
      out.push_back('"');
      break;
    }
    case Value::Type::Array: {
      if (v.arr->empty()) { out += "[]"; break; }
      out.push_back('[');
      for (std::size_t k = 0; k < v.arr->size(); ++k) {
        if (k) out.push_back(',');
        newline(depth + 1);
        dumpValue((*v.arr)[k], out, indent, depth + 1);
      }
      newline(depth);
      out.push_back(']');
      break;
    }
    case Value::Type::Object: {
      if (v.obj->empty()) { out += "{}"; break; }
      out.push_back('{');
      for (std::size_t k = 0; k < v.obj->size(); ++k) {
        if (k) out.push_back(',');
        newline(depth + 1);
        dumpValue(Value::makeString((*v.obj)[k].first), out, indent, depth + 1);
        out.push_back(':');
        if (indent > 0) out.push_back(' ');
        dumpValue((*v.obj)[k].second, out, indent, depth + 1);
      }
      newline(depth);
      out.push_back('}');
      break;
    }
  }
}

}  // namespace

Value parse(const std::string& text) {
  Parser p(text);
  Value v = p.parseValue();
  p.skipWs();
  if (p.i != text.size()) p.fail("trailing data");
  return v;
}

std::string dump(const Value& v, int indent) {
  std::string out;
  dumpValue(v, out, indent, 0);
  return out;
}

}  // namespace mini_json
