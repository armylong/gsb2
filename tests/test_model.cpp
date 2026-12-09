// End-to-end tests for the reference IndustrialTelemetry schema: exact
// field-by-field round trips, determinism, edge values, packed/unpacked
// tolerance and unknown-enum preservation.
#include <cmath>
#include <limits>

#include "test_framework.hpp"
#include "test_helpers.hpp"

using namespace tbc;
using namespace tbtest;
using namespace telem;

TBT_TEST(model_sample_roundtrip_field_by_field) {
  TelemetryMessage m = TelemetryMessage::sample(7);
  std::vector<uint8_t> buf;
  Error err;
  REQUIRE(encode_message(m, buf, err));
  EXPECT_OK(err);
  CHECK(buf.size() > 300);

  TelemetryMessage got;
  REQUIRE(decode_model(buf, got, err));
  EXPECT_OK(err);

  // Top-level scalar fields.
  CHECK_EQ(got.sequence, m.sequence);
  CHECK_EQ(got.timestamp_ns, m.timestamp_ns);
  CHECK_EQ(got.schema_version, m.schema_version);
  CHECK_EQ(got.gateway_id, m.gateway_id);
  CHECK(got.link_state == m.link_state);
  CHECK(got.signature == m.signature);
  CHECK(got.tags == m.tags);
  CHECK(got.alarms == m.alarms);
  CHECK(got.vibration == m.vibration);
  CHECK(got.samples_f == m.samples_f);
  CHECK(got.counters == m.counters);

  // Nested device.
  CHECK(got.device == m.device);
  CHECK_EQ(got.device.device_id, 49657u);
  CHECK_EQ(got.device.name, std::string("gateway-rtu-07"));
  CHECK(got.device.link == LinkState::Up);

  // Repeated nested readings, every field.
  CHECK_EQ(got.readings.size(), m.readings.size());
  for (size_t i = 0; i < m.readings.size(); ++i) {
    const Reading& a = m.readings[i];
    const Reading& b = got.readings[i];
    CHECK_EQ(b.sensor_id, a.sensor_id);
    CHECK(static_cast<int>(b.kind) == static_cast<int>(a.kind));
    CHECK_EQ(b.value_milli, a.value_milli);
    CHECK(b.value == a.value);
    CHECK(b.calibrated == a.calibrated);
    CHECK(static_cast<int>(b.quality) == static_cast<int>(a.quality));
    CHECK(b.raw == a.raw);
    CHECK_EQ(b.note, a.note);
  }
  CHECK(got == m);
}

TBT_TEST(model_roundtrip_edge_values_and_empty) {
  TelemetryMessage m;  // all defaults / empty collections
  m.sequence = UINT64_MAX;
  m.timestamp_ns = 0;
  m.device.device_id = 0;
  m.device.name = "";
  m.device.firmware = std::string("v\x01\x02 binary-fw");
  m.device.uptime_ns = UINT64_MAX;
  m.device.link = static_cast<LinkState>(0x7FFFFFFF);  // unknown enum value
  m.schema_version = 0;
  m.gateway_id = UINT32_MAX;
  m.link_state = static_cast<LinkState>(-1);  // signed enum bit pattern
  m.signature = {};
  m.tags = {"", "中文标签", "a very long tag string with spaces"};
  m.alarms = {0, 1, UINT32_MAX};
  m.vibration = {0.0, -0.0, std::numeric_limits<double>::infinity(),
                  std::numeric_limits<double>::quiet_NaN()};
  m.samples_f = {0.0f, -std::numeric_limits<float>::infinity(),
                 std::numeric_limits<float>::max()};
  m.counters = {0, UINT64_MAX};

  Reading r0;
  r0.sensor_id = UINT32_MAX;
  r0.kind = static_cast<SensorKind>(12345);  // unknown enum
  r0.value_milli = INT64_MIN;
  r0.value = -0.0;
  r0.calibrated = -std::numeric_limits<float>::quiet_NaN();
  r0.quality = static_cast<Quality>(255);  // unknown enum
  r0.raw = std::vector<uint8_t>{0xFF, 0x00, 0x7F};
  r0.note = "";
  m.readings.push_back(r0);

  std::vector<uint8_t> buf;
  Error err;
  REQUIRE(encode_message(m, buf, err));
  TelemetryMessage got;
  REQUIRE(decode_model(buf, got, err));
  EXPECT_OK(err);

  CHECK_EQ(got.sequence, UINT64_MAX);
  CHECK_EQ(got.device.uptime_ns, UINT64_MAX);
  CHECK_EQ(static_cast<int32_t>(got.device.link), 0x7FFFFFFF);
  CHECK_EQ(got.gateway_id, UINT32_MAX);
  CHECK_EQ(static_cast<int32_t>(got.link_state), -1);
  CHECK(got.tags == m.tags);
  CHECK(got.alarms == m.alarms);
  CHECK_EQ(got.vibration.size(), 4u);
  CHECK(got.vibration[0] == 0.0);
  CHECK(std::signbit(got.vibration[1]));
  CHECK(std::isinf(got.vibration[2]));
  CHECK(std::isnan(got.vibration[3]));
  // samples_f contains a NaN, so vector == would be false; check elementwise.
  CHECK_EQ(got.samples_f.size(), 3u);
  CHECK(got.samples_f[0] == 0.0f);
  CHECK(std::isinf(got.samples_f[1]));
  CHECK(got.samples_f[2] == std::numeric_limits<float>::max());
  CHECK(got.counters == m.counters);

  REQUIRE(got.readings.size() == 1u);
  const Reading& g = got.readings[0];
  CHECK_EQ(g.sensor_id, UINT32_MAX);
  CHECK_EQ(static_cast<int32_t>(g.kind), 12345);
  CHECK_EQ(g.value_milli, INT64_MIN);
  CHECK(std::signbit(g.value));
  CHECK(std::isnan(g.calibrated));
  CHECK_EQ(static_cast<int>(g.quality), 255);
  CHECK(g.raw == r0.raw);
  CHECK_EQ(g.note, std::string(""));
}

TBT_TEST(model_encoding_is_deterministic) {
  TelemetryMessage a = TelemetryMessage::sample(123);
  TelemetryMessage b = TelemetryMessage::sample(123);
  std::vector<uint8_t> ba, bb;
  Error e1, e2;
  REQUIRE(encode_message(a, ba, e1));
  REQUIRE(encode_message(b, bb, e2));
  CHECK(ba == bb);

  // Re-decoding and re-encoding yields byte-identical output (normalized).
  TelemetryMessage c;
  Error err;
  REQUIRE(decode_model(ba, c, err));
  std::vector<uint8_t> bc;
  REQUIRE(encode_message(c, bc, err));
  CHECK(ba == bc);
}

TBT_TEST(model_accepts_unpacked_scalar_arrays) {
  // The model encoder emits packed arrays; the decoder must also accept the
  // classic repeated-field form (one tag+value per element).
  Writer w;
  w.f_varint(TelemetryMessage::kSequence, 999);
  for (uint32_t a : {10u, 20u, 30u}) {
    w.f_u32(TelemetryMessage::kAlarms, a);  // field 5, varint each
  }
  for (double x : {1.5, 2.5}) {
    w.f_double(TelemetryMessage::kVibration, x);  // field 6 fixed64 each
  }
  w.f_u32(TelemetryMessage::kSchemaVersion, 1);
  std::vector<uint8_t> buf = w.release();

  TelemetryMessage m;
  Error err;
  REQUIRE(decode_model(buf, m, err));
  EXPECT_OK(err);
  CHECK_EQ(m.sequence, 999u);
  const std::vector<uint32_t> expected_alarms = {10, 20, 30};
  CHECK(expected_alarms == m.alarms);
  const std::vector<double> expected_vib = {1.5, 2.5};
  CHECK(m.vibration == expected_vib);
  CHECK_EQ(m.schema_version, 1u);
}

TBT_TEST(model_skips_unknown_fields_in_typed_decode) {
  // A "newer" sender appends unknown fields 100 (varint), 101 (fixed64),
  // 102 (LEN bytes) after a known message; the reference decoder (which does
  // not know 100..102) must skip them and still consume the whole buffer.
  Writer w;
  w.f_u32(TelemetryMessage::kSequence, 55);
  w.f_u32(TelemetryMessage::kSchemaVersion, 1);
  w.f_varint(100, 123456789ULL);
  w.f_fixed64_bits(101, 0xAAAAAAAAAAAAAAAAULL);
  w.f_bytes(102, reinterpret_cast<const uint8_t*>("xyz"), 3);
  std::vector<uint8_t> buf = w.release();

  TelemetryMessage m;
  Error err;
  REQUIRE(decode_model(buf, m, err));
  EXPECT_OK(err);
  CHECK_EQ(m.sequence, 55u);
  CHECK_EQ(m.schema_version, 1u);
}

TBT_TEST(model_respects_small_message_cap) {
  TelemetryMessage m = TelemetryMessage::sample(1);
  std::vector<uint8_t> buf;
  Error err;
  REQUIRE(encode_message(m, buf, err));

  Limits tiny;
  tiny.max_message_bytes = 16;  // whole sample is ~1KB
  TelemetryMessage got;
  Error derr;
  CHECK(!decode_model(buf, got, derr, tiny));
  EXPECT_ERR(derr, MessageTooLarge);
  CHECK_EQ(derr.offset, buf.size());
}

TBT_TEST(model_array_cap_enforced) {
  // Craft a packed alarms array declaring more elements than the cap via a
  // large packed blob is expensive; instead set a tiny cap and feed a small
  // packed array whose count exceeds it.
  Writer w;
  std::vector<uint32_t> many(50, 1);
  w.f_packed_varints_ptr(TelemetryMessage::kAlarms, many.data(), many.size());
  std::vector<uint8_t> buf = w.release();

  Limits lim;
  lim.max_array_elements = 10;
  TelemetryMessage m;
  Error err;
  CHECK(!decode_model(buf, m, err, lim));
  EXPECT_ERR(err, ArrayTooLarge);
  CHECK(err.offset > 0);
}
