// Executable demonstration of the TBC library:
//   1. build a rich industrial telemetry message (nested device + 16
//      readings, enums, varints, bytes, packed arrays, v2 fields);
//   2. encode to a TBC message and wrap in a TBC1 stream frame with CRC;
//   3. feed the frame through StreamDecoder one byte at a time (the extreme
//      fragmentation case), decode and print the recovered summary;
//   4. show a malformed packet being rejected with a located error.
#include <cstdio>
#include <vector>

#include "tbc/tbc.hpp"
#include "telemetry_model.hpp"

using namespace tbc;
using namespace telem;

static bool demo_walk_chain(Reader& rr, Error& ee) {
  while (!rr.eof()) {
    uint32_t fn = 0;
    WireType wt = WireType::Varint;
    if (!rr.read_tag(fn, wt, ee)) return false;
    if (fn == 1 && wt == WireType::LengthDelimited) {
      size_t len = 0;
      if (!rr.read_length_value(len, ee) || !rr.ensure_length(len, fn, ee))
        return false;
      Reader sub;
      if (!rr.child_message(len, fn, ee, sub)) return false;
      if (!demo_walk_chain(sub, ee)) return false;
      rr.advance(len);
    } else if (!rr.skip_field(wt, fn, ee)) {
      return false;
    }
  }
  return true;
}

static void print_summary(const TelemetryMessage& m) {
  std::printf("  sequence      = %llu\n", (unsigned long long)m.sequence);
  std::printf("  timestamp_ns  = %llu\n",
              (unsigned long long)m.timestamp_ns);
  std::printf("  device        = %u / %s / fw %s / link %s\n",
              m.device.device_id, m.device.name.c_str(),
              m.device.firmware.c_str(), to_string(m.device.link));
  std::printf("  readings      = %zu\n", m.readings.size());
  for (size_t i = 0; i < std::min<size_t>(4, m.readings.size()); ++i) {
    const Reading& r = m.readings[i];
    std::printf("    [%zu] id=%u kind=%s milli=%lld value=%.3f "
                "cal=%.3f q=%s raw=%zuB note=%s\n",
                i, r.sensor_id, to_string(r.kind),
                (long long)r.value_milli, r.value, r.calibrated,
                to_string(r.quality), r.raw.size(), r.note.c_str());
  }
  if (m.readings.size() > 4)
    std::printf("    ... (%zu more readings)\n", m.readings.size() - 4);
  std::printf("  alarms        = %zu elements\n", m.alarms.size());
  std::printf("  vibration     = %zu doubles\n", m.vibration.size());
  std::printf("  tags          =");
  for (const auto& t : m.tags) std::printf(" %s", t.c_str());
  std::printf("\n  gateway       = %u, link_state=%s, counters=%zu\n",
              m.gateway_id, to_string(m.link_state), m.counters.size());
}

int main() {
  std::printf("=== TBC industrial telemetry codec demo ===\n");

  TelemetryMessage msg = TelemetryMessage::sample(20261210);
  std::vector<uint8_t> payload;
  Error err;
  if (!encode_message(msg, payload, err)) {
    std::printf("encode failed: %s\n", err.describe().c_str());
    return 1;
  }
  std::printf("encoded message: %zu bytes\n", payload.size());

  std::vector<uint8_t> frame =
      make_frame(ByteSpan(payload.data(), payload.size()), true);
  std::printf("framed packet : %zu bytes (header 12 + payload + crc4)\n",
              frame.size());

  // Extreme fragmentation: one byte per feed.
  StreamDecoder dec(Limits{});
  std::vector<uint8_t> recovered;
  PopResult pr = PopResult::NeedMore;
  for (size_t i = 0; i < frame.size(); ++i) {
    dec.feed(&frame[i], 1);
    std::vector<uint8_t> p;
    pr = dec.next(p, err);
    if (pr == PopResult::Frame) {
      recovered = std::move(p);
      break;
    }
    if (pr == PopResult::Error) {
      std::printf("stream error: %s\n", err.describe().c_str());
      return 2;
    }
  }
  if (pr != PopResult::Frame || !dec.finish(err)) {
    std::printf("stream did not complete: %s\n", err.describe().c_str());
    return 2;
  }

  TelemetryMessage decoded;
  if (!decode_message(ByteSpan(recovered.data(), recovered.size()), Limits{},
                      decoded, err)) {
    std::printf("decode failed: %s\n", err.describe().c_str());
    return 3;
  }
  std::printf("decoded from byte-wise stream:\n");
  print_summary(decoded);
  std::printf("round-trip identical: %s\n", (decoded == msg) ? "YES" : "NO");
  if (!(decoded == msg)) return 4;

  // Malformed adversary packet: tag field 7 (bytes) with a 4 GiB length
  // declaration and no payload.
  std::vector<uint8_t> evil = {0x3A, 0xFF, 0xFF, 0xFF, 0xFF, 0x0F};
  TelemetryMessage sink;
  if (decode_message(ByteSpan(evil.data(), evil.size()), Limits{}, sink, err)) {
    std::printf("ERROR: malformed packet was accepted!\n");
    return 5;
  }
  std::printf("\nmalformed packet rejected as expected:\n  %s\n",
              err.describe().c_str());

  // Truncated nested chain exceeding depth cap.
  std::vector<uint8_t> inner = {0x08, 0x01};
  for (int i = 0; i < 80; ++i) {
    Writer wrap;
    wrap.f_bytes(1, inner.data(), inner.size());
    inner = wrap.release();
  }
  Limits tight;
  tight.max_depth = 8;
  Reader r(inner.data(), inner.size(), &tight);
  Error derr;
  if (demo_walk_chain(r, derr)) {
    std::printf("ERROR: deep chain was accepted!\n");
    return 6;
  }
  std::printf("deep nesting rejected as expected:\n  %s\n",
              derr.describe().c_str());

  std::printf("\nDemo completed successfully.\n");
  return 0;
}
