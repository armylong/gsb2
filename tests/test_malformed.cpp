// Adversarial malformed-input tests. Every crafted packet must be rejected
// with a stable ErrorCode and a precise location; none may crash, overflow
// the stack, or trigger a giant allocation. The same binary is also run
// under ASan/UBSan in `make test-asan`.
#include <array>
#include <cstring>

#include "test_framework.hpp"
#include "test_helpers.hpp"

using namespace tbc;
using namespace tbtest;
using namespace telem;

namespace {

// A decoder that consumes exactly one field and stops; used to verify the
// top-level trailing-bytes guard in decode_message().
struct PartialModel {
  uint32_t first = 0;
  void encode(Writer&) const {}
  static bool decode(Reader& r, PartialModel& out, Error& err) {
    uint32_t fn = 0;
    WireType wt = WireType::Varint;
    if (!r.read_tag(fn, wt, err)) return false;
    if (wt != WireType::Varint) {
      r.report(err, ErrorCode::WireTypeMismatch, "partial model wants varint",
               r.position(), fn);
      return false;
    }
    return r.read_u32(out.first, err);
  }
};

// Build a chain of `levels` length-delimited messages all under field 1.
// Innermost payload is field1 varint = 1 (08 01).
std::vector<uint8_t> make_nested_chain(int levels) {
  std::vector<uint8_t> cur = bytes({0x08, 0x01});
  for (int i = 0; i < levels; ++i) {
    Writer w;
    w.f_bytes(1, cur.data(), cur.size());
    cur = w.release();
  }
  return cur;
}

// Generic recursive-ish (loop-per-level) walker for the chain format.
bool walk_chain(Reader& r, Error& err) {
  while (!r.eof()) {
    const size_t begin = r.position();
    uint32_t fn = 0;
    WireType wt = WireType::Varint;
    if (!r.read_tag(fn, wt, err)) return false;
    if (fn == 1 && wt == WireType::LengthDelimited) {
      size_t len = 0;
      if (!r.read_length_value(len, err)) return false;
      if (!r.ensure_length(len, fn, err)) return false;
      Reader sub;
      if (!r.child_message(len, fn, err, sub)) return false;
      if (!walk_chain(sub, err)) return false;
      r.advance(len);
    } else {
      ByteSpan raw;
      if (!r.read_raw_field(begin, wt, fn, raw, err)) return false;
    }
  }
  return true;
}

bool is_known_code(ErrorCode c) {
  switch (c) {
    case ErrorCode::Truncated:
    case ErrorCode::TrailingBytes:
    case ErrorCode::BadMagic:
    case ErrorCode::BadFrameHeader:
    case ErrorCode::FrameTooLarge:
    case ErrorCode::FrameChecksum:
    case ErrorCode::VarintTooLong:
    case ErrorCode::VarintNonCanonical:
    case ErrorCode::VarintOverflow:
    case ErrorCode::LengthOutOfRange:
    case ErrorCode::MessageTooLarge:
    case ErrorCode::DepthExceeded:
    case ErrorCode::ArrayTooLarge:
    case ErrorCode::MultiplicationOverflow:
    case ErrorCode::TagInvalid:
    case ErrorCode::WireTypeMismatch:
    case ErrorCode::UnsupportedWireType:
    case ErrorCode::Utf8Invalid:
    case ErrorCode::InvalidData:
    case ErrorCode::AllocationFailed:
      return true;
    default:
      return false;
  }
}

}  // namespace

TBT_TEST(malformed_noncanonical_varint_rejected_with_location) {
  // TelemetryMessage field 1 (sequence, varint) with value encoded as the
  // non-canonical 0x80 0x00 (zero in two bytes).
  std::vector<uint8_t> buf = bytes({0x08, 0x80, 0x00});
  Error err = decode_model(buf);
  EXPECT_ERR(err, VarintNonCanonical);
  CHECK_EQ(err.offset, 1u);  // failure points at the varint start
  CHECK(err.describe().find("VarintNonCanonical") != std::string::npos);

  // Non-canonical varint inside an unknown skipped field is still rejected.
  std::vector<uint8_t> buf2 = bytes({0x08, 0x01, 0x10, 0x80, 0x00});
  // 0x08 0x01 = seq=1; 0x10 = field2 varint tag (timestamp); value bad.
  err = decode_model(buf2);
  EXPECT_ERR(err, VarintNonCanonical);
}

TBT_TEST(malformed_runaway_varint) {
  // Tag field1 varint value: 11 continuation bytes.
  std::vector<uint8_t> buf = bytes({0x08});
  for (int i = 0; i < 11; ++i) buf.push_back(0x80);
  buf.push_back(0x01);
  Error err = decode_model(buf);
  EXPECT_ERR(err, VarintTooLong);
  CHECK_EQ(err.offset, 1u);
}

TBT_TEST(malformed_varint_overflow) {
  // 10-byte varint with 10th payload 0x02 -> exceeds uint64.
  std::vector<uint8_t> buf = bytes({0x08, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF,
                                     0xFF, 0xFF, 0xFF, 0xFF, 0x02});
  Error err = decode_model(buf);
  EXPECT_ERR(err, VarintOverflow);
}

TBT_TEST(malformed_truncated_value_after_tag) {
  // Tag for field 1 varint present, value byte missing.
  Error err = decode_model(bytes({0x08}));
  EXPECT_ERR(err, Truncated);
  CHECK_EQ(err.offset, 1u);

  // Truncated varint (continuation with no terminator).
  err = decode_model(bytes({0x08, 0x80}));
  EXPECT_ERR(err, Truncated);
  CHECK_EQ(err.offset, 1u);
}

TBT_TEST(malformed_length_declaration_out_of_range) {
  // field 7 (signature, LEN): tag 0x3A, length varint = 0xFFFFFFFF
  // (FF FF FF FF 0F), but no payload follows.
  std::vector<uint8_t> buf = bytes({0x3A, 0xFF, 0xFF, 0xFF, 0xFF, 0x0F});
  Error err = decode_model(buf);
  EXPECT_ERR(err, LengthOutOfRange);
  // Error reported at the cursor right after the 5-byte length prefix.
  CHECK_EQ(err.offset, 6u);
  // The decoder never sizes a buffer from the declared length: the input is
  // only 6 bytes and the checked multiplication guard rejects impossible
  // count*stride claims before any allocation.
  size_t product = 0;
  CHECK(detail::checked_mul(size_t(0xFFFFFFFF), sizeof(uint8_t), product));
  CHECK_EQ(product, size_t(0xFFFFFFFF));
  CHECK(!detail::checked_mul(SIZE_MAX, 8, product));
}

TBT_TEST(malformed_length_exceeds_remaining_by_a_little) {
  // field 8? use field 2 (timestamp is varint) -> use field 11 tags string
  // tag = (11<<3)|2 = 0x5A; declare len 10, provide 3 bytes.
  std::vector<uint8_t> buf = bytes({0x5A, 0x0A, 0x41, 0x42, 0x43});
  Error err = decode_model(buf);
  EXPECT_ERR(err, LengthOutOfRange);
  CHECK_EQ(err.offset, 2u);  // at payload start (after length byte)
}

TBT_TEST(malformed_truncated_nested_message) {
  // field 3 (device, LEN): tag (3<<3)|2 = 0x1A; declare length 40 but only
  // 4 payload bytes present.
  std::vector<uint8_t> buf = bytes({0x1A, 0x28, 0x08, 0x01, 0x12, 0x03});
  Error err = decode_model(buf);
  EXPECT_ERR(err, LengthOutOfRange);
}

TBT_TEST(malformed_packed_fixed_width_trailing_bytes) {
  // field 6 (vibration packed fixed64): tag (6<<3)|2 = 0x32; length 5
  // (not a multiple of 8).
  std::vector<uint8_t> buf = bytes({0x32, 0x05, 0x00, 0x00, 0x00, 0x00, 0x00});
  Error err = decode_model(buf);
  EXPECT_ERR(err, Truncated);

  // field 7 (samples_f packed fixed32): tag (7<<3)|2 = 0x3A; length 6
  // (not a multiple of 4).
  buf = bytes({0x3A, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00});
  err = decode_model(buf);
  EXPECT_ERR(err, Truncated);

  // Packed fixed64 with a correct multiple-of-8 length but truncated data
  // can't happen here because the length is the blob length itself; instead
  // verify a declared blob length pointing past the buffer is a bounds error.
  buf = bytes({0x32, 0x10, 0x00, 0x00});  // len 16, only 2 payload bytes
  err = decode_model(buf);
  EXPECT_ERR(err, LengthOutOfRange);
}

TBT_TEST(malformed_packed_varint_truncated) {
  // field 5 (alarms packed): tag (5<<3)|2 = 0x2A; blob len 2 = {0x80, 0x01}?
  // that is a complete varint 128. Use blob {0x80} truncated.
  std::vector<uint8_t> buf = bytes({0x2A, 0x01, 0x80});
  Error err = decode_model(buf);
  EXPECT_ERR(err, Truncated);
}

TBT_TEST(malformed_tag_zero_and_unknown_wire_type) {
  EXPECT_ERR(decode_model(bytes({0x00})), TagInvalid);
  // tag = (1<<3)|3 = 0x0B -> wire type 3 (group) unsupported.
  EXPECT_ERR(decode_model(bytes({0x0B})), TagInvalid);
  // tag with wire type 6: (1<<3)|6 = 0x0E.
  EXPECT_ERR(decode_model(bytes({0x0E})), TagInvalid);
  // Huge field number in tag.
  Writer w;
  uint64_t huge_tag = (uint64_t(1) << 60) | 0;
  uint8_t tmp[10];
  size_t n = encode_leb128(huge_tag, tmp, sizeof(tmp));
  std::vector<uint8_t> buf(tmp, tmp + n);
  Error err = decode_model(buf);
  EXPECT_ERR(err, TagInvalid);
}

TBT_TEST(malformed_wire_type_mismatch_is_located) {
  // field 1 (sequence must be varint) encoded as length-delimited empty.
  std::vector<uint8_t> buf = bytes({0x0A, 0x00});  // tag field1 wt2, len0
  Error err = decode_model(buf);
  EXPECT_ERR(err, WireTypeMismatch);
  CHECK_EQ(err.field, 1u);
  CHECK_EQ(err.offset, 1u);  // position after tag
}

TBT_TEST(malformed_trailing_garbage_after_valid_message) {
  TelemetryMessage m = TelemetryMessage::sample(5);
  std::vector<uint8_t> buf;
  Error err;
  REQUIRE(encode_message(m, buf, err));
  const size_t good_size = buf.size();

  // Single 0x00 garbage byte -> tag 0 invalid at the exact boundary.
  std::vector<uint8_t> g1 = buf;
  g1.push_back(0x00);
  err = decode_model(g1);
  CHECK(!err.ok());
  CHECK(err.code == ErrorCode::TagInvalid ||
        err.code == ErrorCode::TrailingBytes);
  CHECK_EQ(err.offset, good_size);

  // Runaway 0xFF tail.
  std::vector<uint8_t> g2 = buf;
  for (int i = 0; i < 8; ++i) g2.push_back(0xFF);
  err = decode_model(g2);
  CHECK(!err.ok());
  CHECK(is_known_code(err.code));
  CHECK(err.offset >= good_size);

  // Random-ish garbage tail.
  std::vector<uint8_t> g3 = buf;
  const std::vector<uint8_t> junk = bytes({0xDE, 0xAD, 0xBE, 0xEF, 0x12, 0x34});
  g3.insert(g3.end(), junk.begin(), junk.end());
  err = decode_model(g3);
  CHECK(!err.ok());
  CHECK(is_known_code(err.code));
  CHECK(err.offset >= good_size);
}

TBT_TEST(malformed_top_level_trailing_bytes_guard) {
  std::vector<uint8_t> buf = bytes({0x08, 0x05, 0xAA});
  Limits lim;
  PartialModel pm;
  Error err;
  CHECK(!decode_message(ByteSpan(buf.data(), buf.size()), lim, pm, err));
  EXPECT_ERR(err, TrailingBytes);
  CHECK_EQ(err.offset, 2u);
  CHECK_EQ(pm.first, 5u);  // the consumed field was still decoded
}

TBT_TEST(malformed_nesting_depth_cap) {
  const std::vector<uint8_t> chain = make_nested_chain(60);
  Limits lim;
  lim.max_depth = 6;
  Error err;
  Reader r(chain.data(), chain.size(), &lim);
  CHECK(!walk_chain(r, err));
  EXPECT_ERR(err, DepthExceeded);
  // Reported by the reader sitting at the deepest allowed level (max_depth),
  // while attempting to open level max_depth+1.
  CHECK_EQ(err.depth, static_cast<size_t>(lim.max_depth));
  CHECK(!err.path.empty());  // path lists the wrapping field numbers
  CHECK(err.describe().find("DepthExceeded") != std::string::npos);

  // A shallow chain within the cap decodes successfully.
  const std::vector<uint8_t> shallow = make_nested_chain(3);
  Limits ok_lim;
  ok_lim.max_depth = 16;
  Error ok_err;
  Reader r2(shallow.data(), shallow.size(), &ok_lim);
  CHECK(walk_chain(r2, ok_err));
  EXPECT_OK(ok_err);
  CHECK(r2.eof());
}

TBT_TEST(malformed_array_element_cap) {
  std::vector<uint32_t> many(120, 7);
  Writer w;
  w.f_packed_varints_ptr(TelemetryMessage::kAlarms, many.data(), many.size());
  std::vector<uint8_t> buf = w.release();

  Limits lim;
  lim.max_array_elements = 50;
  Error err = decode_model(buf, lim);
  EXPECT_ERR(err, ArrayTooLarge);
  CHECK(err.offset > 0);
}

TBT_TEST(malformed_checked_arithmetic_guard) {
  size_t out = 0;
  CHECK(detail::checked_add(1, 2, out));
  CHECK_EQ(out, 3u);
  CHECK(!detail::checked_add(SIZE_MAX, 1, out));
  CHECK(!detail::checked_mul(SIZE_MAX, 8, out));
  CHECK(detail::checked_mul(1000, 8, out));
  CHECK_EQ(out, 8000u);
  // The classic vulnerable pattern count * stride for an attacker count is
  // rejected before any resize/allocation.
  const size_t attacker_count = SIZE_MAX;
  const size_t stride = sizeof(uint64_t);
  size_t bytes = 0;
  CHECK(!detail::checked_count_bytes(attacker_count, stride, bytes));
}

TBT_TEST(malformed_deterministic_mutation_sweep_no_crash) {
  TelemetryMessage m = TelemetryMessage::sample(9);
  std::vector<uint8_t> seed;
  Error enc_err;
  REQUIRE(encode_message(m, seed, enc_err));

  uint64_t state = 0xC0FFEE123456789ULL;
  int rejected = 0;
  int accepted = 0;
  for (int iter = 0; iter < 3000; ++iter) {
    std::vector<uint8_t> b = seed;
    const int ops = 1 + static_cast<int>(splitmix64(state) % 5);
    for (int op = 0; op < ops; ++op) {
      const uint64_t r = splitmix64(state);
      const int kind = static_cast<int>(r % 5);
      if (b.empty()) {
        b.push_back(static_cast<uint8_t>(r & 0xFF));
        continue;
      }
      switch (kind) {
        case 0: {  // flip a byte
          size_t i = r % b.size();
          b[i] ^= static_cast<uint8_t>((r >> 32) & 0xFF);
          break;
        }
        case 1: {  // truncate
          size_t cut = r % (b.size() + 1);
          b.resize(cut);
          break;
        }
        case 2: {  // insert a nasty byte
          size_t at = r % (b.size() + 1);
          static const uint8_t nasty[] = {0x80, 0xFF, 0x00, 0x0F, 0x7F};
          b.insert(b.begin() + static_cast<std::ptrdiff_t>(at),
                   nasty[r % sizeof(nasty)]);
          break;
        }
        case 3: {  // overwrite a byte with a varint-continuation marker
          size_t i = r % b.size();
          b[i] = 0x80 | static_cast<uint8_t>(r & 0x7F);
          break;
        }
        default: {  // append junk
          b.push_back(static_cast<uint8_t>(r & 0xFF));
          break;
        }
      }
    }

    Error err = decode_model(b);
    if (err.ok()) {
      ++accepted;
    } else {
      ++rejected;
      CHECK(is_known_code(err.code));
      if (!is_known_code(err.code)) {
        std::fprintf(stderr, "unknown error code %d for mutation\n",
                     static_cast<int>(err.code));
      }
    }
  }
  // Most mutations of a structured message should be rejected; assert the
  // parser exercised both paths and never crashed (process reaching here).
  CHECK(rejected > 1000);
  CHECK(accepted + rejected == 3000);
}

TBT_TEST(malformed_empty_and_tiny_buffers) {
  // Empty buffer is a valid empty message.
  Error err = decode_model({});
  EXPECT_OK(err);

  for (uint8_t b : {0x01, 0x02, 0x08, 0x0A, 0x1A, 0x2A, 0x32, 0x3A,
                    0x5A, 0x0F, 0x7F, 0x80, 0xFF}) {
    std::vector<uint8_t> one{b};
    Error e = decode_model(one);
    CHECK(e.ok() || is_known_code(e.code));
  }
}
