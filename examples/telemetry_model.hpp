// Reference industrial-telemetry schema for the TBC library.
//
// This is a hand-written schema model (the library itself is schema-free:
// any type with encode(Writer&) / decode(Reader&, T&, Error&) works).
//
// Field numbering is the compatibility contract:
//   * fields 1..9 form the original "v1" telemetry shape;
//   * fields 10..13 were added in "v2" (gateway id, tags, link state,
//     counters). An old decoder that does not know them skips them by wire
//     type; a new decoder reading old bytes simply leaves the defaults.
#pragma once

#include <cstdint>
#include <cstring>
#include <string>
#include <vector>

#include "tbc/tbc.hpp"

namespace telem {

// ---- enums (encoded as plain varint; unknown numeric values are preserved
// as raw integers by the decoder rather than rejected) ----------------------

enum class SensorKind : int32_t {
  Unknown = 0,
  Temperature = 1,
  Pressure = 2,
  Vibration = 3,
  Current = 4,
  Voltage = 5,
};

enum class Quality : int32_t {
  Good = 0,
  Suspect = 1,
  Bad = 2,
};

enum class LinkState : int32_t {
  Down = 0,
  Connecting = 1,
  Up = 2,
  Degraded = 3,
};

inline const char* to_string(SensorKind k) {
  switch (k) {
    case SensorKind::Temperature: return "temperature";
    case SensorKind::Pressure: return "pressure";
    case SensorKind::Vibration: return "vibration";
    case SensorKind::Current: return "current";
    case SensorKind::Voltage: return "voltage";
    default: return "unknown";
  }
}

inline const char* to_string(Quality q) {
  switch (q) {
    case Quality::Good: return "good";
    case Quality::Suspect: return "suspect";
    case Quality::Bad: return "bad";
  }
  return "?";
}

inline const char* to_string(LinkState s) {
  switch (s) {
    case LinkState::Down: return "down";
    case LinkState::Connecting: return "connecting";
    case LinkState::Up: return "up";
    case LinkState::Degraded: return "degraded";
  }
  return "?";
}

// ---- nested reading (one sensor sample) -----------------------------------

struct Reading {
  static constexpr uint32_t kSensorId = 1;
  static constexpr uint32_t kKind = 2;
  static constexpr uint32_t kValueMilli = 3;   // zigzag sint64, scaled
  static constexpr uint32_t kValue = 4;        // fixed64 double
  static constexpr uint32_t kCalibrated = 5;   // fixed32 float
  static constexpr uint32_t kQuality = 6;      // enum varint
  static constexpr uint32_t kRaw = 7;          // bytes
  static constexpr uint32_t kNote = 8;         // string

  uint32_t sensor_id = 0;
  SensorKind kind = SensorKind::Unknown;
  int64_t value_milli = 0;
  double value = 0.0;
  float calibrated = 0.0f;
  Quality quality = Quality::Good;
  std::vector<uint8_t> raw;
  std::string note;

  void encode(tbc::Writer& w) const {
    w.f_u32(kSensorId, sensor_id);
    w.f_enum(kKind, static_cast<int32_t>(kind));
    w.f_sint64(kValueMilli, value_milli);
    w.f_double(kValue, value);
    w.f_float(kCalibrated, calibrated);
    w.f_enum(kQuality, static_cast<int32_t>(quality));
    w.f_bytes(kRaw, raw.data(), raw.size());
    w.f_string(kNote, note);
  }

  static bool decode(tbc::Reader& r, Reading& out, tbc::Error& err) {
    while (!r.eof()) {
      const size_t tag_begin = r.position();
      uint32_t fn = 0;
      tbc::WireType wt = tbc::WireType::Varint;
      if (!r.read_tag(fn, wt, err)) return false;

      switch (fn) {
        case kSensorId:
          if (wt != tbc::WireType::Varint) return mismatch(r, fn, wt, err);
          if (!r.read_u32(out.sensor_id, err)) return false;
          break;
        case kKind: {
          if (wt != tbc::WireType::Varint) return mismatch(r, fn, wt, err);
          uint32_t v = 0;
          if (!r.read_u32(v, err)) return false;
          out.kind = static_cast<SensorKind>(static_cast<int32_t>(v));
          break;
        }
        case kValueMilli:
          if (wt != tbc::WireType::Varint) return mismatch(r, fn, wt, err);
          if (!r.read_i64_zigzag(out.value_milli, err)) return false;
          break;
        case kValue:
          if (wt != tbc::WireType::Fixed64) return mismatch(r, fn, wt, err);
          if (!r.read_double(out.value, err)) return false;
          break;
        case kCalibrated:
          if (wt != tbc::WireType::Fixed32) return mismatch(r, fn, wt, err);
          if (!r.read_float(out.calibrated, err)) return false;
          break;
        case kQuality: {
          if (wt != tbc::WireType::Varint) return mismatch(r, fn, wt, err);
          uint32_t v = 0;
          if (!r.read_u32(v, err)) return false;
          out.quality = static_cast<Quality>(static_cast<int32_t>(v));
          break;
        }
        case kRaw: {
          if (wt != tbc::WireType::LengthDelimited)
            return mismatch(r, fn, wt, err);
          tbc::ByteSpan s;
          if (!r.read_bytes_span(s, err)) return false;
          out.raw.assign(s.data(), s.data() + s.size());
          break;
        }
        case kNote: {
          if (wt != tbc::WireType::LengthDelimited)
            return mismatch(r, fn, wt, err);
          if (!r.read_string(out.note, err)) return false;
          break;
        }
        default: {
          // Unknown field (e.g. a newer Reading extension): skip safely.
          tbc::ByteSpan ignored;
          if (!r.read_raw_field(tag_begin, wt, fn, ignored, err)) return false;
          break;
        }
      }
    }
    return true;
  }

  bool operator==(const Reading& o) const {
    return sensor_id == o.sensor_id && kind == o.kind &&
           value_milli == o.value_milli && value == o.value &&
           calibrated == o.calibrated && quality == o.quality &&
           raw == o.raw && note == o.note;
  }

private:
  static bool mismatch(tbc::Reader& r, uint32_t field, tbc::WireType got,
                       tbc::Error& err) {
    r.report(err, tbc::ErrorCode::WireTypeMismatch,
              "field " + std::to_string(field) +
                  " has unexpected wire type " +
                  std::to_string(static_cast<uint32_t>(got)),
              r.position(), field);
    return false;
  }
};

// ---- device info nested object -------------------------------------------

struct DeviceInfo {
  static constexpr uint32_t kDeviceId = 1;
  static constexpr uint32_t kName = 2;
  static constexpr uint32_t kFirmware = 3;
  static constexpr uint32_t kUptimeNs = 4;
  static constexpr uint32_t kLink = 5;

  uint32_t device_id = 0;
  std::string name;
  std::string firmware;
  uint64_t uptime_ns = 0;
  LinkState link = LinkState::Down;

  void encode(tbc::Writer& w) const {
    w.f_u32(kDeviceId, device_id);
    w.f_string(kName, name);
    w.f_string(kFirmware, firmware);
    w.f_varint(kUptimeNs, uptime_ns);
    w.f_enum(kLink, static_cast<int32_t>(link));
  }

  static bool decode(tbc::Reader& r, DeviceInfo& out, tbc::Error& err) {
    while (!r.eof()) {
      const size_t tag_begin = r.position();
      uint32_t fn = 0;
      tbc::WireType wt = tbc::WireType::Varint;
      if (!r.read_tag(fn, wt, err)) return false;
      switch (fn) {
        case kDeviceId:
          if (wt != tbc::WireType::Varint) return mismatch(r, fn, wt, err);
          if (!r.read_u32(out.device_id, err)) return false;
          break;
        case kName:
          if (wt != tbc::WireType::LengthDelimited)
            return mismatch(r, fn, wt, err);
          if (!r.read_string(out.name, err)) return false;
          break;
        case kFirmware:
          if (wt != tbc::WireType::LengthDelimited)
            return mismatch(r, fn, wt, err);
          if (!r.read_string(out.firmware, err)) return false;
          break;
        case kUptimeNs:
          if (wt != tbc::WireType::Varint) return mismatch(r, fn, wt, err);
          if (!r.read_u64(out.uptime_ns, err)) return false;
          break;
        case kLink: {
          if (wt != tbc::WireType::Varint) return mismatch(r, fn, wt, err);
          uint32_t v = 0;
          if (!r.read_u32(v, err)) return false;
          out.link = static_cast<LinkState>(static_cast<int32_t>(v));
          break;
        }
        default: {
          tbc::ByteSpan ignored;
          if (!r.read_raw_field(tag_begin, wt, fn, ignored, err)) return false;
          break;
        }
      }
    }
    return true;
  }

  bool operator==(const DeviceInfo& o) const {
    return device_id == o.device_id && name == o.name &&
           firmware == o.firmware && uptime_ns == o.uptime_ns &&
           link == o.link;
  }

private:
  static bool mismatch(tbc::Reader& r, uint32_t field, tbc::WireType got,
                       tbc::Error& err) {
    r.report(err, tbc::ErrorCode::WireTypeMismatch,
              "DeviceInfo field " + std::to_string(field) +
                  " has unexpected wire type " +
                  std::to_string(static_cast<uint32_t>(got)),
              r.position(), field);
    return false;
  }
};

// ---- top-level telemetry message -----------------------------------------

struct TelemetryMessage {
  static constexpr uint32_t kSequence = 1;
  static constexpr uint32_t kTimestampNs = 2;
  static constexpr uint32_t kDevice = 3;        // nested DeviceInfo
  static constexpr uint32_t kReadings = 4;      // repeated Reading (message)
  static constexpr uint32_t kAlarms = 5;        // packed repeated uint32
  static constexpr uint32_t kVibration = 6;    // packed repeated double
  static constexpr uint32_t kSamplesF = 7;      // packed repeated float
  static constexpr uint32_t kSignature = 8;    // bytes
  static constexpr uint32_t kSchemaVersion = 9;  // uint32
  // ---- v2 additions (unknown to a v1 decoder) ----
  static constexpr uint32_t kGatewayId = 10;
  static constexpr uint32_t kTags = 11;        // repeated string
  static constexpr uint32_t kLinkState = 12;    // enum
  static constexpr uint32_t kCounters = 13;    // packed repeated uint64

  uint64_t sequence = 0;
  uint64_t timestamp_ns = 0;
  DeviceInfo device;
  std::vector<Reading> readings;
  std::vector<uint32_t> alarms;
  std::vector<double> vibration;
  std::vector<float> samples_f;
  std::vector<uint8_t> signature;
  uint32_t schema_version = 2;
  uint32_t gateway_id = 0;
  std::vector<std::string> tags;
  LinkState link_state = LinkState::Up;
  std::vector<uint64_t> counters;

  void encode(tbc::Writer& w) const {
    w.f_varint(kSequence, sequence);
    w.f_varint(kTimestampNs, timestamp_ns);
    w.f_message(kDevice, [&](tbc::Writer& sw) { device.encode(sw); });

    for (const Reading& rd : readings) {
      w.f_message(kReadings, [&](tbc::Writer& sw) { rd.encode(sw); });
    }

    w.f_packed_varints_ptr(kAlarms, alarms.data(), alarms.size());
    w.f_packed_fixed64(kVibration, vibration.data(), vibration.size());
    w.f_packed_fixed32(kSamplesF, samples_f.data(), samples_f.size());
    w.f_bytes(kSignature, signature.data(), signature.size());
    w.f_u32(kSchemaVersion, schema_version);

    // v2 fields
    w.f_u32(kGatewayId, gateway_id);
    for (const std::string& t : tags) w.f_string(kTags, t);
    w.f_enum(kLinkState, static_cast<int32_t>(link_state));
    w.f_packed_varints_ptr(kCounters, counters.data(), counters.size());
  }

  static bool decode(tbc::Reader& r, TelemetryMessage& out, tbc::Error& err) {
    const tbc::Limits& lim = r.limits();
    while (!r.eof()) {
      const size_t tag_begin = r.position();
      uint32_t fn = 0;
      tbc::WireType wt = tbc::WireType::Varint;
      if (!r.read_tag(fn, wt, err)) return false;

      switch (fn) {
        case kSequence:
          if (wt != tbc::WireType::Varint) return mismatch(r, fn, wt, err);
          if (!r.read_u64(out.sequence, err)) return false;
          break;
        case kTimestampNs:
          if (wt != tbc::WireType::Varint) return mismatch(r, fn, wt, err);
          if (!r.read_u64(out.timestamp_ns, err)) return false;
          break;
        case kDevice: {
          if (wt != tbc::WireType::LengthDelimited)
            return mismatch(r, fn, wt, err);
          size_t len = 0;
          if (!r.read_length_value(len, err)) return false;
          if (!r.ensure_length(len, fn, err)) return false;
          tbc::Reader sub;
          if (!r.child_message(len, fn, err, sub)) return false;
          if (!DeviceInfo::decode(sub, out.device, err)) return false;
          r.advance(len);
          break;
        }
        case kReadings: {
          if (wt != tbc::WireType::LengthDelimited)
            return mismatch(r, fn, wt, err);
          size_t len = 0;
          if (!r.read_length_value(len, err)) return false;
          if (!r.ensure_length(len, fn, err)) return false;
          if (!lim.can_append_element(out.readings.size())) {
            r.report(err, tbc::ErrorCode::ArrayTooLarge,
                    "readings array exceeds max_array_elements", r.position(),
                    fn);
            return false;
          }
          out.readings.emplace_back();
          tbc::Reader sub;
          if (!r.child_message(len, fn, err, sub)) return false;
          if (!Reading::decode(sub, out.readings.back(), err)) return false;
          r.advance(len);
          break;
        }
        case kAlarms:
          if (!decode_packed_u32(r, fn, wt, out.alarms, err)) return false;
          break;
        case kVibration:
          if (!decode_packed_f64(r, fn, wt, out.vibration, err)) return false;
          break;
        case kSamplesF:
          if (!decode_packed_f32(r, fn, wt, out.samples_f, err)) return false;
          break;
        case kSignature: {
          if (wt != tbc::WireType::LengthDelimited)
            return mismatch(r, fn, wt, err);
          tbc::ByteSpan s;
          if (!r.read_bytes_span(s, err)) return false;
          out.signature.assign(s.data(), s.data() + s.size());
          break;
        }
        case kSchemaVersion:
          if (wt != tbc::WireType::Varint) return mismatch(r, fn, wt, err);
          if (!r.read_u32(out.schema_version, err)) return false;
          break;
        case kGatewayId:
          if (wt != tbc::WireType::Varint) return mismatch(r, fn, wt, err);
          if (!r.read_u32(out.gateway_id, err)) return false;
          break;
        case kTags: {
          if (wt != tbc::WireType::LengthDelimited)
            return mismatch(r, fn, wt, err);
          if (!lim.can_append_element(out.tags.size())) {
            r.report(err, tbc::ErrorCode::ArrayTooLarge,
                    "tags array exceeds max_array_elements", r.position(), fn);
            return false;
          }
          out.tags.emplace_back();
          if (!r.read_string(out.tags.back(), err)) return false;
          break;
        }
        case kLinkState: {
          if (wt != tbc::WireType::Varint) return mismatch(r, fn, wt, err);
          uint32_t v = 0;
          if (!r.read_u32(v, err)) return false;
          out.link_state = static_cast<LinkState>(static_cast<int32_t>(v));
          break;
        }
        case kCounters:
          if (!decode_packed_u64(r, fn, wt, out.counters, err)) return false;
          break;
        default: {
          tbc::ByteSpan ignored;
          if (!r.read_raw_field(tag_begin, wt, fn, ignored, err)) return false;
          break;
        }
      }
    }
    return true;
  }

  bool operator==(const TelemetryMessage& o) const {
    return sequence == o.sequence && timestamp_ns == o.timestamp_ns &&
           device == o.device && readings == o.readings &&
           alarms == o.alarms && vibration == o.vibration &&
           samples_f == o.samples_f && signature == o.signature &&
           schema_version == o.schema_version && gateway_id == o.gateway_id &&
           tags == o.tags && link_state == o.link_state &&
           counters == o.counters;
  }

  // A representative "medium sized" telemetry message (~16 sensor samples).
  static TelemetryMessage sample(uint64_t seq = 1) {
    TelemetryMessage m;
    m.sequence = seq;
    m.timestamp_ns = 1733800000000000000ULL + seq * 1000000ULL;
    m.device.device_id = 49657;
    m.device.name = "gateway-rtu-07";
    m.device.firmware = "fw-3.2.1";
    m.device.uptime_ns = 1234567890123ULL + seq;
    m.device.link = LinkState::Up;
    m.schema_version = 2;
    m.gateway_id = 7001;
    m.link_state = LinkState::Degraded;
    m.signature.assign({0xDE, 0xAD, 0xBE, 0xEF, 0x00, 0x11, 0x22, 0x33});
    m.tags = {"line-A", "zone-3", "nominal"};
    m.alarms = {0, 1, 2, 7, 9};
    m.counters = {100, 200, 300, UINT64_C(0x123456789ABCDEF0)};
    for (uint32_t i = 0; i < 16; ++i) {
      Reading rd;
      rd.sensor_id = 1000 + i;
      rd.kind = static_cast<SensorKind>(1 + (i % 5));
      // Use signed 64-bit arithmetic explicitly: `i` is uint32_t, so a
      // mixed expression like `-2500 + i * 137` would otherwise be evaluated
      // in unsigned 32-bit and wrap the negative offset.
      rd.value_milli =
          static_cast<int64_t>(-2500) + static_cast<int64_t>(i) * 137;
      rd.value = 20.0 + static_cast<double>(i) * 0.375;
      rd.calibrated = static_cast<float>(rd.value + 0.01f * i);
      rd.quality = static_cast<Quality>(i % 3);
      rd.raw = {static_cast<uint8_t>(i), 0x5A, 0xA5,
                static_cast<uint8_t>(0xFF - i)};
      rd.note = "ch" + std::to_string(i);
      m.readings.push_back(std::move(rd));
      m.vibration.push_back(0.001 * static_cast<double>(i) + 0.5);
      m.samples_f.push_back(static_cast<float>(i * 0.25));
    }
    return m;
  }

private:
  static bool mismatch(tbc::Reader& r, uint32_t field, tbc::WireType got,
                       tbc::Error& err) {
    r.report(err, tbc::ErrorCode::WireTypeMismatch,
              "field " + std::to_string(field) +
                  " expected varint/fixed but got wire type " +
                  std::to_string(static_cast<uint32_t>(got)),
              r.position(), field);
    return false;
  }

  // Accepts either a packed LengthDelimited blob or a stream of individual
  // varint-tagged occurrences (both forms decode to the same vector).
  static bool decode_packed_u32(tbc::Reader& r, uint32_t fn,
                                tbc::WireType wt, std::vector<uint32_t>& out,
                                tbc::Error& err) {
    const tbc::Limits& lim = r.limits();
    if (wt == tbc::WireType::Varint) {
      uint32_t v = 0;
      if (!r.read_u32(v, err)) return false;
      if (!lim.can_append_element(out.size())) return array_too_large(r, fn, err);
      out.push_back(v);
      return true;
    }
    if (wt != tbc::WireType::LengthDelimited) return mismatch(r, fn, wt, err);
    return read_packed_varint_like<uint32_t>(r, fn, out, err);
  }

  static bool decode_packed_u64(tbc::Reader& r, uint32_t fn,
                                tbc::WireType wt, std::vector<uint64_t>& out,
                                tbc::Error& err) {
    const tbc::Limits& lim = r.limits();
    if (wt == tbc::WireType::Varint) {
      uint64_t v = 0;
      if (!r.read_u64(v, err)) return false;
      if (!lim.can_append_element(out.size())) return array_too_large(r, fn, err);
      out.push_back(v);
      return true;
    }
    if (wt != tbc::WireType::LengthDelimited) return mismatch(r, fn, wt, err);
    return read_packed_varint_like<uint64_t>(r, fn, out, err);
  }

  template <typename T>
  static bool read_packed_varint_like(tbc::Reader& r, uint32_t fn,
                                      std::vector<T>& out, tbc::Error& err) {
    const tbc::Limits& lim = r.limits();
    size_t len = 0;
    if (!r.read_length_value(len, err)) return false;
    if (!r.ensure_length(len, fn, err)) return false;
    tbc::Reader pr;
    if (!r.child_blob(len, fn, err, pr)) return false;
    while (!pr.eof()) {
      T v{};
      if constexpr (std::is_same_v<T, uint32_t>) {
        uint32_t tmp = 0;
        if (!pr.read_u32(tmp, err)) return false;
        v = static_cast<T>(tmp);
      } else {
        uint64_t tmp = 0;
        if (!pr.read_u64(tmp, err)) return false;
        v = static_cast<T>(tmp);
      }
      if (!lim.can_append_element(out.size())) return array_too_large(r, fn, err);
      out.push_back(v);
    }
    r.advance(len);
    return true;
  }

  static bool decode_packed_f64(tbc::Reader& r, uint32_t fn,
                                tbc::WireType wt, std::vector<double>& out,
                                tbc::Error& err) {
    const tbc::Limits& lim = r.limits();
    if (wt == tbc::WireType::Fixed64) {
      double v = 0.0;
      if (!r.read_double(v, err)) return false;
      if (!lim.can_append_element(out.size())) return array_too_large(r, fn, err);
      out.push_back(v);
      return true;
    }
    if (wt != tbc::WireType::LengthDelimited) return mismatch(r, fn, wt, err);
    size_t len = 0;
    if (!r.read_length_value(len, err)) return false;
    if (!r.ensure_length(len, fn, err)) return false;
    if (len % 8 != 0) {
      r.report(err, tbc::ErrorCode::Truncated,
               "packed fixed64 payload length " + std::to_string(len) +
                   " is not a multiple of 8",
               r.position(), fn);
      return false;
    }
    const size_t count = len / 8;
    if (!lim.array_count_allowed(out.size() + count))
      return array_too_large(r, fn, err);
    tbc::Reader pr;
    if (!r.child_blob(len, fn, err, pr)) return false;
    while (!pr.eof()) {
      double v = 0.0;
      if (!pr.read_double(v, err)) return false;
      out.push_back(v);
    }
    r.advance(len);
    return true;
  }

  static bool decode_packed_f32(tbc::Reader& r, uint32_t fn,
                                tbc::WireType wt, std::vector<float>& out,
                                tbc::Error& err) {
    const tbc::Limits& lim = r.limits();
    if (wt == tbc::WireType::Fixed32) {
      float v = 0.0f;
      if (!r.read_float(v, err)) return false;
      if (!lim.can_append_element(out.size())) return array_too_large(r, fn, err);
      out.push_back(v);
      return true;
    }
    if (wt != tbc::WireType::LengthDelimited) return mismatch(r, fn, wt, err);
    size_t len = 0;
    if (!r.read_length_value(len, err)) return false;
    if (!r.ensure_length(len, fn, err)) return false;
    if (len % 4 != 0) {
      r.report(err, tbc::ErrorCode::Truncated,
               "packed fixed32 payload length " + std::to_string(len) +
                   " is not a multiple of 4",
               r.position(), fn);
      return false;
    }
    const size_t count = len / 4;
    if (!lim.array_count_allowed(out.size() + count))
      return array_too_large(r, fn, err);
    tbc::Reader pr;
    if (!r.child_blob(len, fn, err, pr)) return false;
    while (!pr.eof()) {
      float v = 0.0f;
      if (!pr.read_float(v, err)) return false;
      out.push_back(v);
    }
    r.advance(len);
    return true;
  }

  static bool array_too_large(tbc::Reader& r, uint32_t fn, tbc::Error& err) {
    r.report(err, tbc::ErrorCode::ArrayTooLarge,
              "repeated array field " + std::to_string(fn) +
                  " exceeds max_array_elements",
              r.position(), fn);
    return false;
  }
};

}  // namespace telem
