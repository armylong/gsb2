// Schema evolution tests:
//   * old decoder reads a newer message, skips unknown fields and keeps all
//     known fields correct;
//   * unknown TLVs can be captured and re-emitted, yielding a byte-identical
//     relay (gateway/proxy pattern);
//   * new decoder reads an old message with defaults for added fields;
//   * unknown fields interleaved between known fields do not disturb parsing.
#include "test_framework.hpp"
#include "test_helpers.hpp"

using namespace tbc;
using namespace tbtest;

namespace evo {

struct Point {
  int64_t x = 0;
  int64_t y = 0;

  void encode(Writer& w) const {
    w.f_sint64(1, x);
    w.f_sint64(2, y);
  }
  static bool decode(Reader& r, Point& out, Error& err) {
    while (!r.eof()) {
      uint32_t fn = 0;
      WireType wt;
      if (!r.read_tag(fn, wt, err)) return false;
      if (fn == 1) {
        if (wt != WireType::Varint) return false;
        if (!r.read_i64_zigzag(out.x, err)) return false;
      } else if (fn == 2) {
        if (wt != WireType::Varint) return false;
        if (!r.read_i64_zigzag(out.y, err)) return false;
      } else {
        ByteSpan raw;
        if (!r.read_raw_field(/*tag begin unknown*/ static_cast<size_t>(-1),
                              wt, fn, raw, err))
          return false;
      }
    }
    return true;
  }
  bool operator==(const Point& o) const { return x == o.x && y == o.y; }
};

// "Version 1" receiver: knows fields 1..5. It also keeps the exact raw TLV
// bytes of every unknown field so a forwarding gateway can preserve them.
struct EvoV1 {
  static constexpr uint32_t kId = 1;
  static constexpr uint32_t kLabel = 2;
  static constexpr uint32_t kPos = 3;
  static constexpr uint32_t kNums = 4;
  static constexpr uint32_t kMode = 5;

  uint64_t id = 0;
  std::string label;
  Point pos;
  std::vector<uint32_t> nums;
  int32_t mode = 0;
  std::vector<uint8_t> unknown_tlv;

  void encode(Writer& w) const {
    w.f_varint(kId, id);
    w.f_string(kLabel, label);
    w.f_message(kPos, [&](Writer& sw) { pos.encode(sw); });
    w.f_packed_varints_ptr(kNums, nums.data(), nums.size());
    w.f_enum(kMode, mode);
    if (!unknown_tlv.empty()) w.f_raw_field(unknown_tlv.data(), unknown_tlv.size());
  }

  static bool decode(Reader& r, EvoV1& out, Error& err) {
    while (!r.eof()) {
      const size_t tag_begin = r.position();
      uint32_t fn = 0;
      WireType wt;
      if (!r.read_tag(fn, wt, err)) return false;
      switch (fn) {
        case kId:
          if (wt != WireType::Varint) return type_err(r, fn, wt, err);
          if (!r.read_u64(out.id, err)) return false;
          break;
        case kLabel:
          if (wt != WireType::LengthDelimited) return type_err(r, fn, wt, err);
          if (!r.read_string(out.label, err)) return false;
          break;
        case kPos: {
          if (wt != WireType::LengthDelimited) return type_err(r, fn, wt, err);
          size_t len = 0;
          if (!r.read_length_value(len, err)) return false;
          if (!r.ensure_length(len, fn, err)) return false;
          Reader sub;
          if (!r.child_message(len, fn, err, sub)) return false;
          if (!Point::decode(sub, out.pos, err)) return false;
          r.advance(len);
          break;
        }
        case kNums: {
          if (wt == WireType::Varint) {
            uint32_t v = 0;
            if (!r.read_u32(v, err)) return false;
            out.nums.push_back(v);
          } else if (wt == WireType::LengthDelimited) {
            size_t len = 0;
            if (!r.read_length_value(len, err)) return false;
            if (!r.ensure_length(len, fn, err)) return false;
            Reader pr;
            if (!r.child_blob(len, fn, err, pr)) return false;
            while (!pr.eof()) {
              uint32_t v = 0;
              if (!pr.read_u32(v, err)) return false;
              out.nums.push_back(v);
            }
            r.advance(len);
          } else {
            return type_err(r, fn, wt, err);
          }
          break;
        }
        case kMode: {
          if (wt != WireType::Varint) return type_err(r, fn, wt, err);
          uint32_t v = 0;
          if (!r.read_u32(v, err)) return false;
          out.mode = static_cast<int32_t>(v);
          break;
        }
        default: {
          // Forward-compatibility path: capture the complete field TLV.
          ByteSpan raw;
          if (!r.read_raw_field(tag_begin, wt, fn, raw, err)) return false;
          out.unknown_tlv.insert(out.unknown_tlv.end(), raw.begin(), raw.end());
          break;
        }
      }
    }
    return true;
  }

  bool known_equals(const EvoV1& o) const {
    return id == o.id && label == o.label && pos == o.pos &&
           nums == o.nums && mode == o.mode;
  }

private:
  static bool type_err(Reader& r, uint32_t fn, WireType wt, Error& err) {
    (void)wt;
    r.report(err, ErrorCode::WireTypeMismatch,
             "EvoV1 field " + std::to_string(fn) + " wrong wire type",
             r.position(), fn);
    return false;
  }
};

// "Version 2" sender/receiver: adds fields 9..12.
struct EvoV2 {
  uint64_t id = 0;
  std::string label;
  Point pos;
  std::vector<uint32_t> nums;
  int32_t mode = 0;
  uint64_t gateway = 0;        // 9
  std::string region;         // 10
  Point extra;                // 11 nested Point
  std::vector<uint32_t> scores;  // 12 packed

  void encode(Writer& w) const {
    w.f_varint(EvoV1::kId, id);
    w.f_string(EvoV1::kLabel, label);
    w.f_message(EvoV1::kPos, [&](Writer& sw) { pos.encode(sw); });
    w.f_packed_varints_ptr(EvoV1::kNums, nums.data(), nums.size());
    w.f_enum(EvoV1::kMode, mode);
    w.f_varint(9, gateway);
    w.f_string(10, region);
    w.f_message(11, [&](Writer& sw) { extra.encode(sw); });
    w.f_packed_varints_ptr(12, scores.data(), scores.size());
  }

  static bool decode(Reader& r, EvoV2& out, Error& err) {
    while (!r.eof()) {
      uint32_t fn = 0;
      WireType wt;
      if (!r.read_tag(fn, wt, err)) return false;
      switch (fn) {
        case EvoV1::kId:
          if (!r.read_u64(out.id, err)) return false;
          break;
        case EvoV1::kLabel:
          if (!r.read_string(out.label, err)) return false;
          break;
        case EvoV1::kPos: {
          size_t len = 0;
          if (!r.read_length_value(len, err)) return false;
          if (!r.ensure_length(len, fn, err)) return false;
          Reader sub;
          if (!r.child_message(len, fn, err, sub)) return false;
          if (!Point::decode(sub, out.pos, err)) return false;
          r.advance(len);
          break;
        }
        case EvoV1::kNums: {
          size_t len = 0;
          if (!r.read_length_value(len, err)) return false;
          if (!r.ensure_length(len, fn, err)) return false;
          Reader pr;
          if (!r.child_blob(len, fn, err, pr)) return false;
          while (!pr.eof()) {
            uint32_t v = 0;
            if (!pr.read_u32(v, err)) return false;
            out.nums.push_back(v);
          }
          r.advance(len);
          break;
        }
        case EvoV1::kMode: {
          uint32_t v = 0;
          if (!r.read_u32(v, err)) return false;
          out.mode = static_cast<int32_t>(v);
          break;
        }
        case 9:
          if (!r.read_u64(out.gateway, err)) return false;
          break;
        case 10:
          if (!r.read_string(out.region, err)) return false;
          break;
        case 11: {
          size_t len = 0;
          if (!r.read_length_value(len, err)) return false;
          if (!r.ensure_length(len, fn, err)) return false;
          Reader sub;
          if (!r.child_message(len, fn, err, sub)) return false;
          if (!Point::decode(sub, out.extra, err)) return false;
          r.advance(len);
          break;
        }
        case 12: {
          size_t len = 0;
          if (!r.read_length_value(len, err)) return false;
          if (!r.ensure_length(len, fn, err)) return false;
          Reader pr;
          if (!r.child_blob(len, fn, err, pr)) return false;
          while (!pr.eof()) {
            uint32_t v = 0;
            if (!pr.read_u32(v, err)) return false;
            out.scores.push_back(v);
          }
          r.advance(len);
          break;
        }
        default:
          if (!r.skip_field(wt, fn, err)) return false;
          break;
      }
    }
    return true;
  }
};

EvoV1 make_v1_base() {
  EvoV1 v;
  v.id = 4242;
  v.label = "pump-A";
  v.pos = {-1000000, 2000000};
  v.nums = {1, 2, 3, 128, 16384};
  v.mode = 3;
  return v;
}

std::vector<uint8_t> build_v2_bytes(const EvoV1& base) {
  Writer w;
  base.encode(w);  // fields 1..5 (unknown_tlv empty)
  w.f_varint(9, 7001);
  w.f_string(10, "region-east");
  Point extra{11, -22};
  w.f_message(11, [&](Writer& sw) { extra.encode(sw); });
  std::vector<uint32_t> scores = {100, 200, 300};
  w.f_packed_varints_ptr(12, scores.data(), scores.size());
  return w.release();
}

}  // namespace evo

TBT_TEST(evolution_old_decoder_reads_new_fields_and_preserves_tlv) {
  using namespace evo;
  EvoV1 base = make_v1_base();
  std::vector<uint8_t> v2 = build_v2_bytes(base);

  // Old decoder reads the V2 stream.
  EvoV1 old;
  Error err;
  REQUIRE(decode_message(ByteSpan(v2.data(), v2.size()), Limits{}, old, err));
  EXPECT_OK(err);
  CHECK(old.known_equals(base));
  CHECK(!old.unknown_tlv.empty());

  // The preserved TLVs must themselves parse as exactly fields 9..12.
  Reader ur(old.unknown_tlv.data(), old.unknown_tlv.size());
  int seen = 0;
  while (!ur.eof()) {
    uint32_t fn = 0;
    WireType wt;
    REQUIRE(ur.read_tag(fn, wt, err));
    CHECK(fn >= 9 && fn <= 12);
    if (fn == 9) {
      uint64_t g = 0;
      REQUIRE(ur.read_u64(g, err));
      CHECK_EQ(g, 7001u);
      ++seen;
    } else if (fn == 10) {
      std::string region;
      REQUIRE(ur.read_string(region, err));
      CHECK_EQ(region, std::string("region-east"));
      ++seen;
    } else if (fn == 11) {
      size_t len = 0;
      REQUIRE(ur.read_length_value(len, err));
      Reader sub;
      REQUIRE(ur.child_message(len, fn, err, sub));
      Point p;
      REQUIRE(Point::decode(sub, p, err));
      const Point expected_p{11, -22};
      CHECK(p == expected_p);
      ur.advance(len);
      ++seen;
    } else {
      size_t len = 0;
      REQUIRE(ur.read_length_value(len, err));
      Reader pr;
      REQUIRE(ur.child_blob(len, fn, err, pr));
      std::vector<uint32_t> scores;
      while (!pr.eof()) {
        uint32_t v = 0;
        REQUIRE(pr.read_u32(v, err));
        scores.push_back(v);
      }
      const std::vector<uint32_t> expected_scores = {100, 200, 300};
      CHECK(scores == expected_scores);
      ur.advance(len);
      ++seen;
    }
  }
  CHECK_EQ(seen, 4);

  // Relay: old schema re-encodes known fields + preserved unknown TLVs.
  std::vector<uint8_t> relayed;
  REQUIRE(encode_message(old, relayed, err));
  // Ordering and encodings coincide with the original V2 producer.
  CHECK(relayed == v2);
}

TBT_TEST(evolution_new_decoder_reads_old_message_with_defaults) {
  using namespace evo;
  EvoV1 old = make_v1_base();
  std::vector<uint8_t> old_bytes;
  Error err;
  REQUIRE(encode_message(old, old_bytes, err));

  EvoV2 neu;
  REQUIRE(decode_message(ByteSpan(old_bytes.data(), old_bytes.size()), Limits{},
                         neu, err));
  EXPECT_OK(err);
  CHECK_EQ(neu.id, old.id);
  CHECK_EQ(neu.label, old.label);
  CHECK(neu.pos == old.pos);
  CHECK(neu.nums == old.nums);
  CHECK_EQ(neu.mode, old.mode);
  // Added V2 fields stay at defaults.
  CHECK_EQ(neu.gateway, 0u);
  CHECK_EQ(neu.region, std::string(""));
  const Point expected_extra{0, 0};
  CHECK(neu.extra == expected_extra);
  CHECK(neu.scores.empty());
}

TBT_TEST(evolution_interleaved_unknown_fields) {
  using namespace evo;
  // Layout: field1 id, UNKNOWN 6 (varint), field2 label, UNKNOWN 7 (LEN),
  // field3 pos, UNKNOWN 8 (fixed64), field5 mode.
  Writer w;
  w.f_varint(EvoV1::kId, 9);
  w.f_varint(6, 0xDEADBEEF);
  w.f_string(EvoV1::kLabel, "interleaved");
  w.f_bytes(7, reinterpret_cast<const uint8_t*>("\x01\x02\x03"), 3);
  Point p{-7, 8};
  w.f_message(EvoV1::kPos, [&](Writer& sw) { p.encode(sw); });
  w.f_fixed64_bits(8, 0x1122334455667788ULL);
  w.f_enum(EvoV1::kMode, 2);
  std::vector<uint8_t> buf = w.release();

  EvoV1 out;
  Error err;
  REQUIRE(decode_message(ByteSpan(buf.data(), buf.size()), Limits{}, out, err));
  EXPECT_OK(err);
  CHECK_EQ(out.id, 9u);
  CHECK_EQ(out.label, std::string("interleaved"));
  CHECK(out.pos == p);
  CHECK_EQ(out.mode, 2);
  // Three unknown TLVs captured, in order.
  Reader ur(out.unknown_tlv.data(), out.unknown_tlv.size());
  uint32_t fns[3] = {0, 0, 0};
  for (int i = 0; i < 3; ++i) {
    WireType wt = WireType::Varint;
    REQUIRE(ur.read_tag(fns[i], wt, err));
    REQUIRE(ur.skip_field(wt, fns[i], err));  // consume the whole value
  }
  CHECK_EQ(fns[0], 6u);
  CHECK_EQ(fns[1], 7u);
  CHECK_EQ(fns[2], 8u);
  CHECK(ur.eof());
}
