// Minimal JSON reader/writer (no external deps).
#pragma once

#include <cstddef>
#include <map>
#include <memory>
#include <string>
#include <vector>

namespace capsolve {
namespace json {

struct Value;
using ValuePtr = std::shared_ptr<Value>;

struct Value {
    enum Type { Null, Bool, Number, String, Array, Object } type = Null;

    bool boolean = false;
    double number = 0.0;
    std::string string;
    std::vector<ValuePtr> array;
    // Object keeps insertion order so that output is stable and readable.
    std::vector<std::pair<std::string, ValuePtr>> object;

    static ValuePtr make_null();
    static ValuePtr make_bool(bool v);
    static ValuePtr make_number(double v);
    static ValuePtr make_string(std::string v);
    static ValuePtr make_array();
    static ValuePtr make_object();

    bool is_null() const { return type == Null; }
    bool is_bool() const { return type == Bool; }
    bool is_number() const { return type == Number; }
    bool is_string() const { return type == String; }
    bool is_array() const { return type == Array; }
    bool is_object() const { return type == Object; }

    // Numeric access that also accepts integral JSON booleans? No: strict.
    // Returns default when the key is missing or has a different type.
    double num_or(const std::string& key, double def) const;
    double num_req(const std::string& key) const;
    std::string str_or(const std::string& key, const std::string& def) const;
    std::string str_req(const std::string& key) const;
    bool bool_or(const std::string& key, bool def) const;
    bool has(const std::string& key) const;
    ValuePtr get(const std::string& key) const;
    const ValuePtr& at(size_t i) const;
    size_t size() const;

    void set(const std::string& key, ValuePtr v);

    std::string dump(int indent = 0) const;
};

// Parses text. On failure returns nullptr and fills `error`.
ValuePtr parse(const std::string& text, std::string* error);
ValuePtr parse_file(const std::string& path, std::string* error);

// Escapes a string for JSON output.
std::string escape(const std::string& s);

}  // namespace json
}  // namespace capsolve
