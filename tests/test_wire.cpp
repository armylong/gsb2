// Low-level Writer/Reader wire tests: every scalar type, tags, nested
// length-delimited messages, packed vs per-element arrays, raw TLV capture.
#include "test_framework.hpp"
#include "test_helpers.hpp"

using namespace tbc;
using namespace tbtest;

TBT_TEST(wire_all_scalar_types_roundtrip) {
  Writer w;
  w.f_u32(1, 42);
  w.f_varint(2, UINT64_MAX);
  w.f_sint64(3, -1234567890123LL);
  w.f_sint32(4, -77);
  w.f_bool(5, true);
  w.f_enum(6, 7);
  w.f_double(7, 3.141592653589793);
  w.f_float(8, 2.5f);
  w.f_fixed64_bits(9, 0x0102030405060708ULL);
  w.f_fixed32_bits(10, 0xDEADBEEFu);
  w.f_string(11, "工业遥测-ok");
  const std::vector<uint8_t> blob = {0x00, 0x01, 0x02, 0xFF, 0xFE};
  w.f_bytes(12, blob.data(), blob.size());

  const std::vector<uint8_t> buf = w.release();
  Reader r(buf.data(), buf.size());
  Error err;

  uint32_t u32 = 0;
  uint64_t u64 = 0;
  int64_t s64 = 0;
  int32_t s32 = 0;
  bool b = false;
  uint32_t en = 0;
  double d = 0;
  float f = 0;
  uint64_t f64b = 0;
  uint32_t f32b = 0;
  std::string str;
  ByteSpan bs;

  struct Expected { uint32_t field; WireType wt; };
  const Expected order[] = {
      {1, WireType::Varint}, {2, WireType::Varint}, {3, WireType::Varint},
      {4, WireType::Varint}, {5, WireType::Varint}, {6, WireType::Varint},
      {7, WireType::Fixed64}, {8, WireType::Fixed32}, {9, WireType::Fixed64},
      {10, WireType::Fixed32}, {11, WireType::LengthDelimited},
      {12, WireType::LengthDelimited}};

  for (const auto& e : order) {
    uint32_t fn = 0;
    WireType wt;
    REQUIRE(r.read_tag(fn, wt, err));
    CHECK_EQ(fn, e.field);
    CHECK(static_cast<uint32_t>(wt) == static_cast<uint32_t>(e.wt));
    switch (fn) {
      case 1: REQUIRE(r.read_u32(u32, err)); break;
      case 2: REQUIRE(r.read_u64(u64, err)); break;
      case 3: REQUIRE(r.read_i64_zigzag(s64, err)); break;
      case 4: REQUIRE(r.read_i32_zigzag(s32, err)); break;
      case 5: REQUIRE(r.read_u32(en, err)); b = en != 0; break;
      case 6: REQUIRE(r.read_u32(en, err)); break;
      case 7: REQUIRE(r.read_double(d, err)); break;
      case 8: REQUIRE(r.read_float(f, err)); break;
      case 9: REQUIRE(r.read_fixed64(f64b, err)); break;
      case 10: REQUIRE(r.read_fixed32(f32b, err)); break;
      case 11: REQUIRE(r.read_string(str, err)); break;
      case 12: REQUIRE(r.read_bytes_span(bs, err)); break;
    }
  }
  CHECK(r.eof());
  EXPECT_OK(err);
  CHECK_EQ(u32, 42u);
  CHECK_EQ(u64, UINT64_MAX);
  CHECK_EQ(s64, -1234567890123LL);
  CHECK_EQ(s32, -77);
  CHECK(b);
  CHECK_EQ(en, 7u);
  CHECK_EQ(d, 3.141592653589793);
  CHECK_EQ(f, 2.5f);
  CHECK_EQ(f64b, 0x0102030405060708ULL);
  CHECK_EQ(f32b, 0xDEADBEEFu);
  CHECK_EQ(str, std::string("工业遥测-ok"));
  CHECK_EQ(bs.size(), blob.size());
  CHECK(std::equal(bs.begin(), bs.end(), blob.begin()));
}

TBT_TEST(wire_nested_message_and_depth_path) {
  // Outer { field 1 (u32) = 11, field 2 = nested { field 1 = 22 } }.
  Writer inner;
  inner.f_u32(1, 22);
  std::vector<uint8_t> inner_bytes = inner.release();

  Writer outer;
  outer.f_u32(1, 11);
  outer.f_bytes(2, inner_bytes.data(), inner_bytes.size());
  std::vector<uint8_t> buf = outer.release();

  Reader r(buf.data(), buf.size());
  Error err;
  uint32_t fn;
  WireType wt;
  REQUIRE(r.read_tag(fn, wt, err));
  CHECK_EQ(fn, 1u);
  uint32_t v;
  REQUIRE(r.read_u32(v, err));
  CHECK_EQ(v, 11u);

  REQUIRE(r.read_tag(fn, wt, err));
  CHECK_EQ(fn, 2u);
  CHECK(wt == WireType::LengthDelimited);
  size_t len = 0;
  REQUIRE(r.read_length_value(len, err));
  REQUIRE(r.ensure_length(len, fn, err));
  Reader sub;
  REQUIRE(r.child_message(len, fn, err, sub));
  CHECK_EQ(sub.depth(), 1u);
  CHECK_EQ(sub.path().size(), 1u);
  CHECK_EQ(sub.path()[0], 2u);

  uint32_t inner_fn;
  WireType inner_wt;
  REQUIRE(sub.read_tag(inner_fn, inner_wt, err));
  CHECK_EQ(inner_fn, 1u);
  uint32_t inner_v = 0;
  REQUIRE(sub.read_u32(inner_v, err));
  CHECK_EQ(inner_v, 22u);
  CHECK(sub.eof());
  r.advance(len);
  CHECK(r.eof());
  EXPECT_OK(err);
}

TBT_TEST(wire_packed_and_unpacked_arrays_equivalent) {
  const std::vector<uint32_t> vals = {0, 1, 127, 128, 16384, UINT32_MAX};

  // Packed encoding: one LEN field with concatenated varints.
  Writer packed;
  packed.f_packed_varints_ptr(7, vals.data(), vals.size());
  std::vector<uint8_t> packed_buf = packed.release();

  // Unpacked encoding: one tagged field per element.
  Writer unpacked;
  for (uint32_t v : vals) unpacked.f_u32(7, v);
  std::vector<uint8_t> unpacked_buf = unpacked.release();

  auto decode_all = [](const std::vector<uint8_t>& buf)
      -> std::vector<uint32_t> {
    std::vector<uint32_t> out;
    Reader r(buf.data(), buf.size());
    Error err;
    while (!r.eof()) {
      uint32_t fn;
      WireType wt;
      if (!r.read_tag(fn, wt, err)) return {};
      if (wt == WireType::Varint) {
        uint32_t v = 0;
        if (!r.read_u32(v, err)) return {};
        out.push_back(v);
      } else {
        size_t len = 0;
        if (!r.read_length_value(len, err) || !r.ensure_length(len, fn, err))
          return {};
        Reader pr;
        if (!r.child_blob(len, fn, err, pr)) return {};
        while (!pr.eof()) {
          uint32_t v = 0;
          if (!pr.read_u32(v, err)) return {};
          out.push_back(v);
        }
        r.advance(len);
      }
    }
    return out;
  };

  CHECK(decode_all(packed_buf) == vals);
  CHECK(decode_all(unpacked_buf) == vals);

  // Fixed-width packed forms.
  const std::vector<double> dv = {1.0, -2.5, 1e100, 0.0};
  Writer dw;
  dw.f_packed_fixed64(8, dv.data(), dv.size());
  std::vector<uint8_t> dbuf = dw.release();
  Reader dr2(dbuf.data(), dbuf.size());
  Error err;
  uint32_t fn;
  WireType wt;
  REQUIRE(dr2.read_tag(fn, wt, err));
  CHECK_EQ(fn, 8u);
  size_t len = 0;
  REQUIRE(dr2.read_length_value(len, err));
  Reader pr;
  REQUIRE(dr2.child_blob(len, fn, err, pr));
  std::vector<double> got;
  while (!pr.eof()) {
    double x = 0;
    REQUIRE(pr.read_double(x, err));
    got.push_back(x);
  }
  CHECK(got == dv);
}

TBT_TEST(wire_raw_field_capture_and_reemit) {
  // Build a message with a known field then an unknown field; capture the
  // unknown field's exact TLV bytes and re-emit after the known field.
  Writer w;
  w.f_u32(1, 100);
  Writer unknown;
  unknown.f_string(99, "future-field");
  std::vector<uint8_t> unknown_tlv = unknown.release();
  w.f_raw_field(unknown_tlv.data(), unknown_tlv.size());
  std::vector<uint8_t> buf = w.release();

  Reader r(buf.data(), buf.size());
  Error err;
  uint32_t fn;
  WireType wt;
  REQUIRE(r.read_tag(fn, wt, err));
  CHECK_EQ(fn, 1u);
  uint32_t v = 0;
  REQUIRE(r.read_u32(v, err));
  CHECK_EQ(v, 100u);

  const size_t begin = r.position();  // tag of field 99 starts here
  REQUIRE(r.read_tag(fn, wt, err));
  CHECK_EQ(fn, 99u);
  ByteSpan raw;
  REQUIRE(r.read_raw_field(begin, wt, fn, raw, err));
  CHECK_EQ(raw.size(), unknown_tlv.size());
  CHECK(std::equal(raw.begin(), raw.end(), unknown_tlv.begin()));
  CHECK(r.eof());
}

TBT_TEST(wire_tag_validation) {
  uint64_t tag = 0;
  CHECK(!make_tag(0, WireType::Varint, tag));
  CHECK(!make_tag(kMaxFieldNumber + 1, WireType::Varint, tag));
  CHECK(make_tag(1, WireType::Varint, tag));
  CHECK_EQ(tag, 8u);  // (1 << 3) | WireType::Varint(0)
  CHECK(make_tag(7, WireType::LengthDelimited, tag));
  CHECK_EQ(tag, (7u << 3) | 2u);

  uint32_t f = 0;
  WireType wt;
  CHECK(parse_tag(8, f, wt));  // field 1, varint
  CHECK_EQ(f, 1u);
  CHECK(wt == WireType::Varint);
  CHECK(parse_tag((100u << 3) | 5u, f, wt));
  CHECK_EQ(f, 100u);
  CHECK(wt == WireType::Fixed32);
  // Wire type 3 (group) and 6 are not representable/supported.
  CHECK(!parse_tag((1u << 3) | 3u, f, wt));
  CHECK(!parse_tag((1u << 3) | 6u, f, wt));
  // Tag zero.
  CHECK(!parse_tag(0, f, wt));
}

TBT_TEST(writer_cap_enforced) {
  Writer w(64, 16);  // hard 16-byte cap
  w.f_string(1, "this string is way longer than sixteen bytes");
  CHECK(!w.ok());
  CHECK_EQ((int)w.error().code, (int)ErrorCode::MessageTooLarge);
}
