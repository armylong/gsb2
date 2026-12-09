// Standalone deterministic mutation fuzzer for the TBC decoder and stream
// reassembler. No libFuzzer dependency: it seeds from valid encoded messages
// and applies structured mutations (flips, truncations, insertions, splices,
// varint-byte fuzzing), then drives both the typed message decoder and the
// streaming framer over every input. Run normally for a fast regression
// sweep or under ASan/UBSan via `make fuzz-asan`.
//
// Usage: tbc_fuzz [iterations] [seed]
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>

#include "tbc/tbc.hpp"
#include "telemetry_model.hpp"

using namespace tbc;
using namespace telem;

namespace {

uint64_t rng_state = 0x123456789ABCDEF0ULL;
uint64_t rnd() {
  uint64_t z = (rng_state += 0x9E3779B97F4A7C15ULL);
  z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ULL;
  z = (z ^ (z >> 27)) * 0x94D049BB133111EBULL;
  return z ^ (z >> 31);
}

void mutate(std::vector<uint8_t>& b) {
  const int ops = 1 + static_cast<int>(rnd() % 6);
  static const uint8_t nasty[] = {0x80, 0xFF, 0x00, 0x01, 0x0F, 0x7F,
                                   0xC0, 0xFE, 0x3A, 0x08};
  for (int op = 0; op < ops; ++op) {
    const uint64_t r = rnd();
    const int kind = static_cast<int>(r % 7);
    if (b.empty()) {
      b.push_back(static_cast<uint8_t>(r & 0xFF));
      continue;
    }
    switch (kind) {
      case 0: {  // flip bits
        size_t i = r % b.size();
        b[i] ^= static_cast<uint8_t>((r >> 17) & 0xFF);
        break;
      }
      case 1: {  // truncate
        b.resize(r % (b.size() + 1));
        break;
      }
      case 2: {  // insert nasty byte
        size_t at = r % (b.size() + 1);
        b.insert(b.begin() + static_cast<std::ptrdiff_t>(at),
                 nasty[r % sizeof(nasty)]);
        break;
      }
      case 3: {  // overwrite with continuation-ish byte
        b[r % b.size()] = nasty[r % sizeof(nasty)];
        break;
      }
      case 4: {  // append run of varint marker bytes
        size_t n = r % 12;
        for (size_t k = 0; k < n; ++k) b.push_back(0x80);
        if (r % 2) b.push_back(0x01);
        break;
      }
      case 5: {  // duplicate a chunk
        size_t at = r % b.size();
        size_t len = 1 + r % (b.size() - at);
        b.insert(b.begin() + static_cast<std::ptrdiff_t>(at),
                 b[at]);  // duplicate one byte (cheap, bounds-safe)
        (void)len;
        break;
      }
      default: {  // splice a nasty prefix
        size_t n = r % 8;
        b.insert(b.begin(), nasty, nasty + n);
        break;
      }
    }
  }
}

struct Hist {
  uint64_t total = 0;
  uint64_t msg_ok = 0;
  uint64_t msg_err[24] = {};
  uint64_t stream_frame = 0;
  uint64_t stream_err = 0;
  uint64_t stream_need = 0;
};

void record_err(Hist& h, ErrorCode c) {
  int idx = static_cast<int>(c);
  if (idx >= 0 && idx < 24)
    ++h.msg_err[idx];
}

// Exercise the typed decoder. Exceptions are caught at the boundary so a
// genuine OOM cannot abort the sweep silently; sanitizers still report any
// memory error.
void run_message_path(const std::vector<uint8_t>& b, Hist& h) {
  try {
    TelemetryMessage m;
    Error err;
    if (decode_message(ByteSpan(b.data(), b.size()), Limits{}, m, err)) {
      ++h.msg_ok;
      // Touch a few fields so the compiler keeps the decode meaningful.
      if (m.readings.size() > 1000000) std::abort();  // cap makes impossible
    } else {
      record_err(h, err.code);
    }
  } catch (const std::bad_alloc&) {
    record_err(h, ErrorCode::AllocationFailed);
  } catch (...) {
    std::fprintf(stderr, "unexpected exception in message path\n");
    std::abort();
  }
}

void run_stream_path(const std::vector<uint8_t>& b, Hist& h) {
  try {
    StreamDecoder dec;
    // Feed in random chunks to also exercise incremental reassembly on
    // garbage inputs.
    size_t pos = 0;
    while (pos < b.size()) {
      size_t step = 1 + rnd() % 37;
      if (step > b.size() - pos) step = b.size() - pos;
      dec.feed(b.data() + pos, step);
      pos += step;
      for (;;) {
        std::vector<uint8_t> p;
        Error err;
        PopResult pr = dec.next(p, err);
        if (pr == PopResult::Frame) {
          ++h.stream_frame;
          // Decode the recovered payload through the model too.
          TelemetryMessage m;
          Error me;
          decode_message(ByteSpan(p.data(), p.size()), Limits{}, m, me);
        } else if (pr == PopResult::NeedMore) {
          ++h.stream_need;
          break;
        } else {
          ++h.stream_err;
          break;  // sticky error
        }
      }
    }
    Error fin;
    dec.finish(fin);
  } catch (const std::bad_alloc&) {
    record_err(h, ErrorCode::AllocationFailed);
  } catch (...) {
    std::fprintf(stderr, "unexpected exception in stream path\n");
    std::abort();
  }
}

}  // namespace

int main(int argc, char** argv) {
  int iterations = argc > 1 ? std::atoi(argv[1]) : 200000;
  uint64_t seed = argc > 2 ? std::strtoull(argv[2], nullptr, 10)
                           : 0x5151C0DEULL;
  rng_state = seed;

  // Seed corpus: a valid rich message and a framed multi-message stream.
  TelemetryMessage m0 = TelemetryMessage::sample(1);
  std::vector<uint8_t> seed_msg;
  Error err;
  if (!encode_message(m0, seed_msg, err)) {
    std::fprintf(stderr, "seed encode failed: %s\n", err.describe().c_str());
    return 2;
  }
  std::vector<uint8_t> seed_frame = make_frame(ByteSpan(seed_msg.data(),
                                                         seed_msg.size()),
                                               true);
  std::vector<uint8_t> seed_stream;
  for (int i = 0; i < 4; ++i) {
    TelemetryMessage m = TelemetryMessage::sample(100 + i);
    std::vector<uint8_t> msg;
    encode_message(m, msg, err);
    auto f = make_frame(ByteSpan(msg.data(), msg.size()), true);
    seed_stream.insert(seed_stream.end(), f.begin(), f.end());
  }
  // A few hand-crafted nasty seeds.
  const std::vector<std::vector<uint8_t>> nasty_seeds = {
      {0x08, 0x80, 0x00},
      {0x3A, 0xFF, 0xFF, 0xFF, 0xFF, 0x0F},
      {0x1A, 0x28, 0x08, 0x01},
      {0x00},
      {0x0B},
      std::vector<uint8_t>(12, 0x80),
  };

  Hist h;
  for (int it = 0; it < iterations; ++it) {
    ++h.total;
    std::vector<uint8_t> b;
    const int pick = static_cast<int>(rnd() % 10);
    if (pick < 5) {
      b = seed_msg;
    } else if (pick < 8) {
      b = seed_frame;
    } else if (pick < 9) {
      b = seed_stream;
    } else {
      b = nasty_seeds[rnd() % nasty_seeds.size()];
    }
    mutate(b);

    run_message_path(b, h);
    run_stream_path(b, h);

    if ((it + 1) % 50000 == 0) {
      std::printf("  iter %d/%d  msg_ok=%llu stream_frames=%llu "
                  "stream_err=%llu\n",
                  it + 1, iterations,
                  (unsigned long long)h.msg_ok,
                  (unsigned long long)h.stream_frame,
                  (unsigned long long)h.stream_err);
      std::fflush(stdout);
    }
  }

  std::printf("\n=== fuzz summary (seed=%llu, iterations=%d) ===\n",
              (unsigned long long)seed, iterations);
  std::printf("message path: accepted=%llu rejected=%llu\n",
              (unsigned long long)h.msg_ok,
              (unsigned long long)(h.total - h.msg_ok));
  for (int c = 1; c < 24; ++c) {
    if (h.msg_err[c] != 0) {
      std::printf("  %-22s %llu\n", error_code_name(static_cast<ErrorCode>(c)),
                  (unsigned long long)h.msg_err[c]);
    }
  }
  std::printf("stream path: frames decoded=%llu errors=%llu need-events=%llu\n",
              (unsigned long long)h.stream_frame,
              (unsigned long long)h.stream_err,
              (unsigned long long)h.stream_need);
  std::printf("FUZZ OK: no crash, no sanitizer report\n");
  return 0;
}
