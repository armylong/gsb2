// libFuzzer harness for TBC. Build with e.g.:
//   clang++ -std=c++17 -O1 -g -fsanitize=fuzzer,address,undefined \
//     -Iinclude -Iexamples fuzz/fuzz_libfuzzer.cpp -o build/tbc_libfuzz
//   ./build/tbc_libfuzz -max_total_time=120
//
// The standalone fuzz/fuzz_mutate.cpp provides the same adversarial coverage
// without a libFuzzer dependency and is what `make fuzz` runs.
#include <cstddef>
#include <cstdint>
#include <vector>

#include "tbc/tbc.hpp"
#include "telemetry_model.hpp"

extern "C" int LLVMFuzzerTestOneInput(const uint8_t* data, size_t size) {
  // 1) Typed message decode over the raw bytes.
  {
    telem::TelemetryMessage m;
    tbc::Error err;
    tbc::decode_message(tbc::ByteSpan(data, size), tbc::Limits{}, m, err);
  }

  // 2) Generic Reader walk that skips every field (exercises skip paths and
  //    unknown wire-type rejection on arbitrary byte strings).
  {
    tbc::Error err;
    tbc::Reader r(data, size);
    while (!r.eof()) {
      size_t begin = r.position();
      uint32_t fn = 0;
      tbc::WireType wt = tbc::WireType::Varint;
      if (!r.read_tag(fn, wt, err)) break;
      tbc::ByteSpan raw;
      if (!r.read_raw_field(begin, wt, fn, raw, err)) break;
    }
  }

  // 3) Stream framer over the same bytes, drained in small chunks.
  {
    tbc::StreamDecoder dec;
    size_t pos = 0;
    while (pos < size) {
      size_t step = 1 + (size % 31);
      if (step > size - pos) step = size - pos;
      dec.feed(data + pos, step);
      pos += step;
      for (;;) {
        std::vector<uint8_t> payload;
        tbc::Error err;
        tbc::PopResult pr = dec.next(payload, err);
        if (pr == tbc::PopResult::Frame) {
          telem::TelemetryMessage m;
          tbc::Error derr;
          tbc::decode_message(tbc::ByteSpan(payload.data(), payload.size()),
                               tbc::Limits{}, m, derr);
        } else {
          break;
        }
      }
    }
    tbc::Error fin;
    dec.finish(fin);
  }

  return 0;
}
