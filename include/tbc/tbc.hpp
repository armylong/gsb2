// tbc - industrial telemetry binary structured message codec.
//
// Umbrella header: include this one to get the whole library.
//
//   #include "tbc/tbc.hpp"
//
// See README.md and docs/FORMAT.md for the wire format and the schema
// evolution / streaming / hardening guarantees.
#pragma once

#include "tbc/codec.hpp"
#include "tbc/crc32.hpp"
#include "tbc/error.hpp"
#include "tbc/limits.hpp"
#include "tbc/reader.hpp"
#include "tbc/span.hpp"
#include "tbc/stream.hpp"
#include "tbc/varint.hpp"
#include "tbc/wire.hpp"
#include "tbc/writer.hpp"

#define TBC_VERSION_MAJOR 1
#define TBC_VERSION_MINOR 0
#define TBC_VERSION_PATCH 0
#define TBC_VERSION_STRING "1.0.0"
