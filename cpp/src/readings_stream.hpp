// readings_stream.hpp — low-memory reader for the "readings" array.
//
// The array holds a few hundred thousand flat objects.  Building a DOM or even
// a single big text buffer for them costs hundreds of megabytes, so this reader
// streams the file in fixed-size chunks, tracks brace depth, and hands back one
// raw element text at a time.  Field extraction then runs on that small
// buffer.  Peak memory is O(chunk) rather than O(file).
#pragma once

#include <cctype>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace json {

class ReadingsStream {
 public:
  // Open `path`, find the top-level key `key`, and position just inside its
  // array.  Throws when the key or the array is missing.
  ReadingsStream(const std::string& path, const std::string& key)
      : file_(path, std::ios::binary) {
    if (!file_) throw std::runtime_error("cannot open JSON file: " + path);
    buf_.resize(kChunk);
    // Locate the exact top-level key: scan string tokens at object-key
    // positions (depth 1) and compare them against the requested name.
    int depth = 0;
    bool in_string = false;
    bool escape = false;
    bool expect_key = false;
    std::string token;
    int i;
    while ((i = getc()) != -1) {
      char c = static_cast<char>(i);
      if (in_string) {
        if (escape) { escape = false; token.push_back(c); continue; }
        if (c == '\\') { escape = true; continue; }
        if (c == '"') {
          in_string = false;
          if (expect_key && token == key) {
            // Consume up to and including the opening bracket.
            bool ok = false;
            while ((i = getc()) != -1) {
              char d = static_cast<char>(i);
              if (d == ':') continue;
              if (std::isspace(static_cast<unsigned char>(d))) continue;
              if (d == '[') { ok = true; }
              break;
            }
            if (!ok) throw std::runtime_error("value of '" + key + "' is not an array");
            found_ = true;
            break;
          }
          if (expect_key) expect_key = false;
          continue;
        }
        token.push_back(c);
        continue;
      }
      if (c == '"') {
        in_string = true;
        escape = false;
        token.clear();
        // A string is a key only when it opens an object member at depth 1.
        expect_key = (depth == 1);
        continue;
      }
      if (c == '{' || c == '[') { ++depth; continue; }
      if (c == '}' || c == ']') { --depth; continue; }
    }
    if (!found_) throw std::runtime_error("missing array key in input: " + key);
    depth_ = 0;
    in_string_ = false;
    escape_ = false;
    elem_.clear();
    started_ = false;
  }

  // Read the next element as the raw text between its braces.  Returns false at
  // the closing bracket of the array.
  bool next(std::string& element) {
    element.clear();
    int i;
    while ((i = getc()) != -1) {
      char c = static_cast<char>(i);
      if (!started_) {
        if (std::isspace(static_cast<unsigned char>(c)) || c == ',') continue;
        if (c == ']') return false;
        if (c != '{') throw std::runtime_error("readings element is not an object");
        started_ = true;
        depth_ = 1;
        in_string_ = false;
        escape_ = false;
        element.push_back(c);
        continue;
      }
      element.push_back(c);
      if (in_string_) {
        if (escape_) {
          escape_ = false;
        } else if (c == '\\') {
          escape_ = true;
        } else if (c == '"') {
          in_string_ = false;
        }
      } else {
        if (c == '"') {
          in_string_ = true;
        } else if (c == '{') {
          ++depth_;
        } else if (c == '}') {
          --depth_;
          if (depth_ == 0) {
            started_ = false;
            return true;
          }
        }
      }
    }
    return false;
  }

 private:
  static constexpr std::size_t kChunk = 1 << 16;

  int getc() {
    if (pos_ >= len_) {
      if (eof_) return -1;
      file_.read(buf_.data(), static_cast<std::streamsize>(buf_.size()));
      len_ = static_cast<std::size_t>(file_.gcount());
      pos_ = 0;
      if (len_ == 0) { eof_ = true; return -1; }
    }
    return static_cast<unsigned char>(buf_[pos_++]);
  }

  std::ifstream file_;
  std::vector<char> buf_;
  std::size_t pos_ = 0;
  std::size_t len_ = 0;
  bool eof_ = false;
  int depth_ = 0;
  bool in_string_ = false;
  bool escape_ = false;
  bool started_ = false;
  bool found_ = false;
  std::string elem_;
};

// Read the leading part of the file (through the opening bracket of the
// "readings" array) by scanning on disk.  Parsing only this head as a DOM keeps
// the metadata small even when the readings array is enormous.
inline std::string read_head_before_array(const std::string& path,
                                          const std::string& key) {
  std::ifstream file(path, std::ios::binary);
  if (!file) throw std::runtime_error("cannot open JSON file: " + path);
  std::string head;
  head.reserve(1 << 16);
  int depth = 0;
  bool in_string = false, escape = false, expect_key = false, done = false;
  std::string token;
  char c;
  while (file.get(c) && !done) {
    head.push_back(c);
    if (in_string) {
      if (escape) { escape = false; continue; }
      if (c == '\\') { escape = true; continue; }
      if (c == '"') {
        in_string = false;
        if (expect_key && token == key) {
          // Copy through ':' and up to the opening '['.
          char d;
          while (file.get(d)) {
            head.push_back(d);
            if (d == '[') { done = true; break; }
            if (d == ':') continue;
            if (std::isspace(static_cast<unsigned char>(d))) continue;
            throw std::runtime_error("value of '" + key + "' is not an array");
          }
        }
        if (expect_key) expect_key = false;
        continue;
      }
      token.push_back(c);
      continue;
    }
    if (c == '"') {
      in_string = true;
      escape = false;
      token.clear();
      expect_key = (depth == 1);
      continue;
    }
    if (c == '{' || c == '[') { ++depth; continue; }
    if (c == '}' || c == ']') { --depth; continue; }
  }
  return head;
}

// Replace the contents of a named top-level array with "" (keeping brackets),
// so a large informational array does not inflate a DOM built from `text`.
inline void blank_array_in_text(std::string& text, const std::string& key) {
  std::string needle = "\"" + key + "\"";
  std::size_t p = text.find(needle);
  if (p == std::string::npos) return;
  std::size_t colon = text.find(':', p + needle.size());
  if (colon == std::string::npos) return;
  std::size_t lb = text.find('[', colon);
  if (lb == std::string::npos) return;
  int depth = 0;
  std::size_t q = lb;
  for (; q < text.size(); ++q) {
    if (text[q] == '[') ++depth;
    else if (text[q] == ']') { --depth; if (depth == 0) break; }
  }
  if (q < text.size()) text.replace(lb + 1, q - lb - 1, "");
}

// Minimal field finder for one flat object's raw text.  Values are returned as
// their raw token; for arrays the raw bracket contents (without brackets).
inline bool field_raw(const std::string& obj, const std::string& key, std::string& out) {
  std::string needle = "\"" + key + "\"";
  std::size_t p = 0;
  while ((p = obj.find(needle, p)) != std::string::npos) {
    // The key must be followed by a colon (allow whitespace).
    std::size_t q = p + needle.size();
    while (q < obj.size() && std::isspace(static_cast<unsigned char>(obj[q]))) ++q;
    if (q >= obj.size() || obj[q] != ':') { p += needle.size(); continue; }
    ++q;
    while (q < obj.size() && std::isspace(static_cast<unsigned char>(obj[q]))) ++q;
    if (q >= obj.size()) return false;
    if (obj[q] == '"') {
      ++q;
      std::string s;
      while (q < obj.size()) {
        char c = obj[q];
        if (c == '\\' && q + 1 < obj.size()) {
          s += obj[q + 1];
          q += 2;
          continue;
        }
        if (c == '"') break;
        s += c;
        ++q;
      }
      out = s;
      return true;
    }
    if (obj[q] == '[') {
      std::size_t start = q + 1;
      int depth = 1;
      ++q;
      while (q < obj.size() && depth > 0) {
        if (obj[q] == '[') ++depth;
        else if (obj[q] == ']') { --depth; if (depth == 0) break; }
        ++q;
      }
      out = obj.substr(start, q - start);
      return true;
    }
    std::size_t start = q;
    while (q < obj.size()) {
      char c = obj[q];
      if (c == ',' || c == '}' || std::isspace(static_cast<unsigned char>(c))) break;
      ++q;
    }
    out = obj.substr(start, q - start);
    return true;
  }
  return false;
}

inline double raw_to_double(const std::string& s) {
  return std::strtod(s.c_str(), nullptr);
}

}  // namespace json
