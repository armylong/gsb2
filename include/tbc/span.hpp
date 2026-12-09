// tbc::span - minimal non-owning view used across the codec.
#pragma once

#include <cstddef>
#include <cstdint>
#include <iterator>
#include <type_traits>

namespace tbc {

template <typename T>
class Span {
public:
  using value_type = T;
  using pointer = T*;
  using const_pointer = const T*;
  using reference = T&;
  using const_reference = const T&;
  using iterator = T*;
  using const_iterator = const T*;
  using size_type = size_t;

  Span() = default;
  Span(T* data, size_t size) : data_(data), size_(size) {}

  template <typename U, typename = std::enable_if_t<std::is_const_v<T> && std::is_same_v<std::remove_const_t<U>, std::remove_const_t<T>>>>
  Span(const Span<U>& other) : data_(other.data()), size_(other.size()) {}

  T* data() const noexcept { return data_; }
  size_t size() const noexcept { return size_; }
  bool empty() const noexcept { return size_ == 0; }

  T& operator[](size_t i) const { return data_[i]; }
  T& at(size_t i) const { return data_[i]; }

  iterator begin() const noexcept { return data_; }
  iterator end() const noexcept { return data_ + size_; }

  Span<T> subspan(size_t offset, size_t count = size_t(-1)) const {
    size_t n = (count == size_t(-1) || offset + count > size_) ? size_ - offset : count;
    return Span<T>(data_ + offset, n);
  }

private:
  T* data_ = nullptr;
  size_t size_ = 0;
};

using ByteSpan = Span<const uint8_t>;
using MutableByteSpan = Span<uint8_t>;

}  // namespace tbc
