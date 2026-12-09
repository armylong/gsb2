// Varint / zigzag unit tests, including every malformed encoding class.
#include "test_framework.hpp"
#include "test_helpers.hpp"

using namespace tbc;
using namespace tbtest;

TBT_TEST(varint_canonical_roundtrip_boundaries) {
  const uint64_t values[] = {
      0, 1, 2, 127, 128, 129, 16383, 16384, 16385,
      (1u << 31) - 1, (1u << 31), UINT32_MAX,
      UINT32_MAX + 1ULL, (1ULL << 32),
      (1ULL << 63) - 1, 1ULL << 63, UINT64_MAX,
  };
  for (uint64_t v : values) {
    uint8_t buf[16];
    size_t n = encode_leb128(v, buf, sizeof(buf));
    CHECK(n >= 1 && n <= 10);
    CHECK_EQ(leb128_size(v), n);
    VarintDecode d = decode_leb128(buf, n, 10, true);
    CHECK(d.ok);
    CHECK_EQ(d.value, v);
    CHECK_EQ(d.consumed, n);
  }
}

TBT_TEST(varint_encode_buffer_too_small) {
  uint8_t buf[2];
  // UINT64_MAX needs 10 bytes.
  CHECK_EQ(encode_leb128(UINT64_MAX, buf, 2), 0u);
  // Value 128 needs 2 bytes; a 1-byte cap fails.
  CHECK_EQ(encode_leb128(128, buf, 1), 0u);
  uint8_t one[1];
  CHECK_EQ(encode_leb128(0, one, 1), 1u);
  CHECK_EQ(one[0], 0x00);
}

TBT_TEST(varint_rejects_noncanonical_overlong) {
  // Non-canonical encodings with redundant trailing zero groups.
  const std::vector<std::vector<uint8_t>> bad = {
      bytes({0x80, 0x00}),             // zero in 2 bytes
      bytes({0x80, 0x80, 0x00}),       // zero in 3 bytes
      bytes({0xFF, 0x00}),             // 127 with redundant top group
      bytes({0x80, 0x01}),             // this one is canonical for 128 -> not bad
      bytes({0x80, 0x80, 0x80, 0x00}), // 16384 with redundant zero group (4B)
  };
  // Index 3 is the canonical encoding of 128; handle it separately.
  for (size_t i = 0; i < bad.size(); ++i) {
    if (i == 3) {
      VarintDecode d = decode_leb128(bad[i].data(), bad[i].size(), 10, true);
      CHECK(d.ok);
      CHECK_EQ(d.value, 128u);
      continue;
    }
    VarintDecode d = decode_leb128(bad[i].data(), bad[i].size(), 10, true);
    CHECK(!d.ok);
    CHECK_EQ((int)d.code, (int)ErrorCode::VarintNonCanonical);
  }

  // With canonical checking disabled, overlong forms still decode to value.
  VarintDecode loose = decode_leb128(bytes({0x80, 0x00}).data(), 2, 10, false);
  CHECK(loose.ok);
  CHECK_EQ(loose.value, 0u);
}

TBT_TEST(varint_rejects_runaway_and_overflow) {
  // 10 continuation bytes: the 10th still has MSB set -> too long.
  std::vector<uint8_t> runaway(10, 0x80);
  VarintDecode d = decode_leb128(runaway.data(), runaway.size(), 10, true);
  CHECK(!d.ok);
  CHECK_EQ((int)d.code, (int)ErrorCode::VarintTooLong);

  // 11 bytes where max is 10 -> too long even if last terminates.
  std::vector<uint8_t> eleven(11, 0x80);
  eleven[10] = 0x01;
  d = decode_leb128(eleven.data(), eleven.size(), 10, true);
  CHECK(!d.ok);
  CHECK_EQ((int)d.code, (int)ErrorCode::VarintTooLong);

  // 10-byte encoding with 10th payload bit beyond bit 63 -> overflow.
  // First 9 bytes 0xFF... (bits 0..62 all one), 10th byte payload 0x02
  // would set bit 64.
  std::vector<uint8_t> over(10);
  for (int i = 0; i < 9; ++i) over[i] = 0xFF;
  over[9] = 0x02;
  d = decode_leb128(over.data(), over.size(), 10, true);
  CHECK(!d.ok);
  CHECK_EQ((int)d.code, (int)ErrorCode::VarintOverflow);

  // Max uint64 canonical 10 bytes: FF FF FF FF FF FF FF FF FF 01.
  std::vector<uint8_t> maxu(10);
  for (int i = 0; i < 9; ++i) maxu[i] = 0xFF;
  maxu[9] = 0x01;
  d = decode_leb128(maxu.data(), maxu.size(), 10, true);
  CHECK(d.ok);
  CHECK_EQ(d.value, UINT64_MAX);

  // Truncated: continuation bit set but buffer ends.
  d = decode_leb128(bytes({0x80}).data(), 1, 10, true);
  CHECK(!d.ok);
  CHECK_EQ((int)d.code, (int)ErrorCode::Truncated);
  d = decode_leb128(bytes({0xFF, 0xFF}).data(), 2, 10, true);
  CHECK(!d.ok);
  CHECK_EQ((int)d.code, (int)ErrorCode::Truncated);
}

TBT_TEST(zigzag_roundtrip_and_extremes) {
  const int64_t vals[] = {0, 1, -1, 2, -2, 127, -128, 128, -129,
                          INT32_MAX, INT32_MIN, INT64_MAX, INT64_MIN};
  for (int64_t v : vals) {
    uint64_t z = zigzag_encode_i64(v);
    CHECK_EQ(zigzag_decode_i64(z), v);
    uint8_t buf[10];
    size_t n = encode_leb128(z, buf, sizeof(buf));
    Reader r(buf, n);
    int64_t got = 0;
    Error err;
    CHECK(r.read_i64_zigzag(got, err));
    EXPECT_OK(err);
    CHECK_EQ(got, v);
  }
  // int32 zigzag must reject encoded values outside uint32 range.
  // value 2^32 encoded as 5-byte varint with 5th payload 0x10.
  std::vector<uint8_t> too_big = {0x80, 0x80, 0x80, 0x80, 0x10};
  Reader r(too_big.data(), too_big.size());
  int32_t out = 0;
  Error err;
  CHECK(!r.read_i32_zigzag(out, err));
  EXPECT_ERR(err, VarintOverflow);
}

TBT_TEST(reader_varint_reports_location) {
  // Buffer: valid byte 0x05 then a truncated varint at offset 1.
  std::vector<uint8_t> buf = bytes({0x05, 0x80});
  Reader r(buf.data(), buf.size());
  uint64_t v = 0;
  Error err;
  CHECK(r.read_u64(v, err));
  CHECK_EQ(v, 5u);
  CHECK(!r.read_u64(v, err));
  EXPECT_ERR(err, Truncated);
  CHECK_EQ(err.offset, 1u);
  CHECK_EQ(err.depth, 0u);
}
