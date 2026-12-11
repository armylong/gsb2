// Minimal, strict JSON value/parser used for column configuration files.
// Supports objects, arrays, strings, numbers, booleans and null.  The parser
// rejects trailing garbage and reports the byte offset of the first error.
#pragma once

#include <cstddef>
#include <map>
#include <stdexcept>
#include <string>
#include <vector>

namespace fs {

class JsonError : public std::runtime_error {
public:
    JsonError(const std::string& what, std::size_t offset);
    std::size_t offset() const noexcept { return offset_; }

private:
    std::size_t offset_;
};

class JsonParser;

class Json {
public:
    enum class Type { Null, Bool, Number, String, Array, Object };

    Json() = default;
    static Json parse(const std::string& text);
    static Json parseFile(const std::string& path);

    Type type() const noexcept { return type_; }
    bool isNull() const noexcept { return type_ == Type::Null; }
    bool isBool() const noexcept { return type_ == Type::Bool; }
    bool isNumber() const noexcept { return type_ == Type::Number; }
    bool isString() const noexcept { return type_ == Type::String; }
    bool isArray() const noexcept { return type_ == Type::Array; }
    bool isObject() const noexcept { return type_ == Type::Object; }

    bool asBool() const;
    double asNumber() const;
    long long asInteger() const;
    const std::string& asString() const;

    std::size_t size() const;
    const Json& operator[](std::size_t index) const;
    const Json& operator[](const std::string& key) const;
    bool contains(const std::string& key) const;

    // Convenience accessors that produce a descriptive path in the error.
    const Json& require(const std::string& key, const std::string& where) const;
    double numberOr(const std::string& key, double fallback) const;
    std::string stringOr(const std::string& key, const std::string& fallback) const;
    bool boolOr(const std::string& key, bool fallback) const;

    const std::vector<Json>& array() const;
    const std::map<std::string, Json>& object() const;

private:
    friend class JsonParser;
    Type type_ = Type::Null;
    bool bool_ = false;
    double number_ = 0.0;
    std::string string_;
    std::vector<Json> array_;
    std::map<std::string, Json> object_;
};

}  // namespace fs
