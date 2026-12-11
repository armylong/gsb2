// Minimal JSON reader/writer (no external dependencies).
#pragma once
#include <cstddef>
#include <map>
#include <memory>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace mini_json {

struct Value;
using Array = std::vector<Value>;
using Object = std::vector<std::pair<std::string, Value>>;

struct Value {
  enum class Type { Null, Bool, Number, String, Array, Object };
  Type type = Type::Null;
  bool b = false;
  double num = 0.0;
  std::string str;
  std::shared_ptr<Array> arr;
  std::shared_ptr<Object> obj;

  Value() = default;
  static Value makeBool(bool v) { Value x; x.type = Type::Bool; x.b = v; return x; }
  static Value makeNumber(double v) { Value x; x.type = Type::Number; x.num = v; return x; }
  static Value makeString(std::string v) { Value x; x.type = Type::String; x.str = std::move(v); return x; }
  static Value makeArray() { Value x; x.type = Type::Array; x.arr = std::make_shared<Array>(); return x; }
  static Value makeObject() { Value x; x.type = Type::Object; x.obj = std::make_shared<Object>(); return x; }

  bool isNull() const { return type == Type::Null; }
  bool isBool() const { return type == Type::Bool; }
  bool isNumber() const { return type == Type::Number; }
  bool isString() const { return type == Type::String; }
  bool isArray() const { return type == Type::Array; }
  bool isObject() const { return type == Type::Object; }

  const Value* find(const std::string& key) const {
    if (type != Type::Object) return nullptr;
    for (const auto& kv : *obj) if (kv.first == key) return &kv.second;
    return nullptr;
  }
  Value& set(const std::string& key, Value v) {
    if (type != Type::Object) { type = Type::Object; obj = std::make_shared<Object>(); }
    for (auto& kv : *obj) if (kv.first == key) { kv.second = std::move(v); return kv.second; }
    obj->emplace_back(key, std::move(v));
    return obj->back().second;
  }
  void push(Value v) {
    if (type != Type::Array) { type = Type::Array; arr = std::make_shared<Array>(); }
    arr->push_back(std::move(v));
  }
  void push(double v) { push(makeNumber(v)); }
  void push(const std::string& v) { push(makeString(v)); }
  std::size_t size() const {
    if (type == Type::Array) return arr->size();
    if (type == Type::Object) return obj->size();
    return 0;
  }
  const Value& at(std::size_t i) const {
    if (type != Type::Array || i >= arr->size()) throw std::out_of_range("json array index");
    return (*arr)[i];
  }
};

std::string dump(const Value& v, int indent = 2);
Value parse(const std::string& text);

}  // namespace mini_json
