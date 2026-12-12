#pragma once

#include <string>

namespace moldcool {

// Build the representative elliptical-mold sample case (and an optional
// uniform-material variant) as a moldcool-case/1 JSON document and write it.
// Counts guaranteed by construction: 12 insert pieces, 3 holes,
// 96 outer-wall condition events, 200 output times, 2000 probes.
void writeSampleCase(const std::string& path, bool uniformVariant);

} // namespace moldcool
