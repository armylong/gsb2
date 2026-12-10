// 极简递归下降 JSON 解析器(仅用于 rpack 清单)，无外部依赖。
#pragma once

#include <cctype>
#include <cstdint>
#include <stdexcept>
#include <string>
#include <vector>
#include <map>
#include <memory>

namespace rpack::json {

class Value {
 public:
  enum class Type { Null, Bool, Number, String, Array, Object };

  Value() : type_(Type::Null) {}
  explicit Value(bool b) : type_(Type::Bool), bool_(b) {}
  explicit Value(double n) : type_(Type::Number), number_(n) {}
  explicit Value(std::string s) : type_(Type::String), str_(std::move(s)) {}
  explicit Value(std::vector<Value> a) : type_(Type::Array), arr_(std::move(a)) {}
  explicit Value(std::map<std::string, Value> o)
      : type_(Type::Object), obj_(std::move(o)) {}

  Type type() const { return type_; }
  bool isNull() const { return type_ == Type::Null; }
  bool isBool() const { return type_ == Type::Bool; }
  bool isNumber() const { return type_ == Type::Number; }
  bool isString() const { return type_ == Type::String; }
  bool isArray() const { return type_ == Type::Array; }
  bool isObject() const { return type_ == Type::Object; }

  bool asBool(bool def = false) const {
    return type_ == Type::Bool ? bool_ : def;
  }
  double asNumber(double def = 0) const {
    return type_ == Type::Number ? number_ : def;
  }
  int64_t asInt(int64_t def = 0) const {
    return type_ == Type::Number ? static_cast<int64_t>(number_) : def;
  }
  const std::string& asString() const {
    if (type_ != Type::String) throw std::runtime_error("JSON 值不是字符串");
    return str_;
  }
  const std::vector<Value>& asArray() const {
    if (type_ != Type::Array) throw std::runtime_error("JSON 值不是数组");
    return arr_;
  }
  const std::map<std::string, Value>& asObject() const {
    if (type_ != Type::Object) throw std::runtime_error("JSON 值不是对象");
    return obj_;
  }
  bool has(const std::string& key) const {
    return type_ == Type::Object && obj_.find(key) != obj_.end();
  }
  const Value& at(const std::string& key) const {
    if (type_ != Type::Object) throw std::runtime_error("JSON 值不是对象");
    auto it = obj_.find(key);
    if (it == obj_.end()) throw std::runtime_error("JSON 缺少字段: " + key);
    return it->second;
  }
  const Value& getOr(const std::string& key, const Value& def) const {
    if (!has(key)) return def;
    return at(key);
  }

 private:
  Type type_;
  bool bool_ = false;
  double number_ = 0.0;
  std::string str_;
  std::vector<Value> arr_;
  std::map<std::string, Value> obj_;
};

class Parser {
 public:
  explicit Parser(std::string text) : text_(std::move(text)) {}

  Value parse() {
    skipWs();
    Value v = parseValue();
    skipWs();
    if (pos_ != text_.size()) {
      fail("根值之后有多余字符");
    }
    return v;
  }

 private:
  [[noreturn]] void fail(const std::string& msg) {
    size_t line = 1, col = 1;
    for (size_t i = 0; i < pos_ && i < text_.size(); ++i) {
      if (text_[i] == '\n') { ++line; col = 1; } else { ++col; }
    }
    throw std::runtime_error("JSON 解析失败(第 " + std::to_string(line) + " 行第 " +
                             std::to_string(col) + " 列): " + msg);
  }

  char peek() {
    if (pos_ >= text_.size()) fail("意外的文件结尾");
    return text_[pos_];
  }
  char take() {
    if (pos_ >= text_.size()) fail("意外的文件结尾");
    return text_[pos_++];
  }
  void skipWs() {
    while (pos_ < text_.size()) {
      char c = text_[pos_];
      if (c == ' ' || c == '\t' || c == '\n' || c == '\r') ++pos_;
      else break;
    }
  }
  void expect(char c) {
    skipWs();
    if (pos_ >= text_.size() || text_[pos_] != c) {
      fail(std::string("期望字符 '") + c + "'");
    }
    ++pos_;
  }

  Value parseValue() {
    skipWs();
    if (pos_ >= text_.size()) fail("空值");
    char c = text_[pos_];
    if (c == '{') return parseObject();
    if (c == '[') return parseArray();
    if (c == '"') return Value(parseString());
    if (c == 't' || c == 'f') return parseBool();
    if (c == 'n') return parseNull();
    return parseNumber();
  }

  Value parseObject() {
    expect('{');
    std::map<std::string, Value> obj;
    skipWs();
    if (peek() == '}') { ++pos_; return Value(std::move(obj)); }
    while (true) {
      skipWs();
      if (peek() != '"') fail("对象键必须是字符串");
      std::string key = parseString();
      expect(':');
      Value val = parseValue();
      obj.emplace(std::move(key), std::move(val));
      skipWs();
      char c = take();
      if (c == '}') break;
      if (c != ',') fail("对象成员之间需要逗号");
    }
    return Value(std::move(obj));
  }

  Value parseArray() {
    expect('[');
    std::vector<Value> arr;
    skipWs();
    if (peek() == ']') { ++pos_; return Value(std::move(arr)); }
    while (true) {
      arr.push_back(parseValue());
      skipWs();
      char c = take();
      if (c == ']') break;
      if (c != ',') fail("数组元素之间需要逗号");
    }
    return Value(std::move(arr));
  }

  std::string parseString() {
    if (take() != '"') fail("期望字符串");
    std::string out;
    while (true) {
      if (pos_ >= text_.size()) fail("字符串未闭合");
      char c = text_[pos_++];
      if (c == '"') break;
      if (c == '\\') {
        if (pos_ >= text_.size()) fail("转义未闭合");
        char e = text_[pos_++];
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
            if (pos_ + 4 > text_.size()) fail("\\u 转义不完整");
            unsigned code = 0;
            for (int i = 0; i < 4; ++i) {
              char h = text_[pos_++];
              code <<= 4;
              if (h >= '0' && h <= '9') code |= unsigned(h - '0');
              else if (h >= 'a' && h <= 'f') code |= unsigned(h - 'a' + 10);
              else if (h >= 'A' && h <= 'F') code |= unsigned(h - 'A' + 10);
              else fail("非法十六进制转义");
            }
            // 仅处理 BMP; 代理对合并为 UTF-8。
            if (code >= 0xD800 && code <= 0xDBFF && pos_ + 6 <= text_.size() &&
                text_[pos_] == '\\' && text_[pos_ + 1] == 'u') {
              pos_ += 2;
              unsigned lo = 0;
              for (int i = 0; i < 4; ++i) {
                char h = text_[pos_++];
                lo <<= 4;
                if (h >= '0' && h <= '9') lo |= unsigned(h - '0');
                else if (h >= 'a' && h <= 'f') lo |= unsigned(h - 'a' + 10);
                else if (h >= 'A' && h <= 'F') lo |= unsigned(h - 'A' + 10);
                else fail("非法低代理转义");
              }
              code = 0x10000 + ((code - 0xD800) << 10) + (lo - 0xDC00);
            }
            appendUtf8(out, code);
            break;
          }
          default: fail("非法转义字符");
        }
      } else {
        out.push_back(c);
      }
    }
    return out;
  }

  Value parseBool() {
    if (text_.compare(pos_, 4, "true") == 0) { pos_ += 4; return Value(true); }
    if (text_.compare(pos_, 5, "false") == 0) { pos_ += 5; return Value(false); }
    fail("非法布尔值");
  }
  Value parseNull() {
    if (text_.compare(pos_, 4, "null") == 0) { pos_ += 4; return Value(); }
    fail("非法 null");
  }
  Value parseNumber() {
    size_t start = pos_;
    if (peek() == '-') ++pos_;
    while (pos_ < text_.size()) {
      char c = text_[pos_];
      if ((c >= '0' && c <= '9') || c == '.' || c == 'e' || c == 'E' ||
          c == '+' || c == '-') {
        ++pos_;
      } else break;
    }
    std::string num = text_.substr(start, pos_ - start);
    try {
      return Value(std::stod(num));
    } catch (...) {
      fail("非法数字: " + num);
    }
  }

  static void appendUtf8(std::string& out, unsigned cp) {
    if (cp < 0x80) {
      out.push_back(static_cast<char>(cp));
    } else if (cp < 0x800) {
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

  std::string text_;
  size_t pos_ = 0;
};

inline Value parseJson(const std::string& text) { return Parser(text).parse(); }

}  // namespace rpack::json
