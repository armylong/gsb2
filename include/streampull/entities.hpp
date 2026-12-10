// Entity lookup utilities.
// SPDX-License-Identifier: MIT
#pragma once

#include <cstdint>
#include <string>
#include <string_view>

namespace streampull {

// Look up a named entity WITHOUT the leading '&' and trailing ';'.
// Returns false when unknown.
bool lookupNamedEntity(std::string_view name, uint32_t& codepoint);

// Encode a Unicode codepoint as UTF-8. Invalid codepoints (out of range or
// UTF-16 surrogates) become U+FFFD.
void appendUtf8(uint32_t codepoint, std::string& out);

} // namespace streampull
