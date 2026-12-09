// Streaming framing tests: sticky packets, half packets, byte-wise and
// random fragmentation must yield exactly the same frame/message sequence as
// one-shot parsing of the complete buffer. Also covers frame-level attacks.
#include <random>

#include "test_framework.hpp"
#include "test_helpers.hpp"

using namespace tbc;
using namespace tbtest;
using namespace telem;

namespace {

std::vector<uint8_t> encode_frame(const TelemetryMessage& m, bool crc = true) {
  std::vector<uint8_t> msg;
  Error err;
  if (!encode_message(m, msg, err)) return {};
  return make_frame(ByteSpan(msg.data(), msg.size()), crc);
}

std::vector<uint8_t> concat_frames(const std::vector<TelemetryMessage>& msgs,
                                   bool crc = true) {
  std::vector<uint8_t> stream;
  for (const auto& m : msgs) {
    auto f = encode_frame(m, crc);
    stream.insert(stream.end(), f.begin(), f.end());
  }
  return stream;
}

// Feed `stream` through a fresh StreamDecoder using the given chunk-size
// schedule (1 = byte wise, or random cuts), returning payloads in order.
std::vector<std::vector<uint8_t>> chunked_collect(
    const std::vector<uint8_t>& stream, const Limits& lim,
    const std::function<std::vector<size_t>(size_t total)>& cuts) {
  StreamDecoder dec(lim);
  std::vector<std::vector<uint8_t>> out;
  Error err;
  auto boundaries = cuts(stream.size());
  size_t pos = 0;
  for (size_t end : boundaries) {
    if (end > stream.size()) end = stream.size();
    if (end <= pos) continue;
    dec.feed(stream.data() + pos, end - pos);
    pos = end;
    for (;;) {
      std::vector<uint8_t> payload;
      PopResult pr = dec.next(payload, err);
      if (pr == PopResult::Frame) {
        out.push_back(std::move(payload));
      } else if (pr == PopResult::NeedMore) {
        break;
      } else {
        return out;  // caller checks via decoder state if needed
      }
    }
  }
  return out;
}

std::vector<size_t> byte_cuts(size_t total) {
  std::vector<size_t> c;
  for (size_t i = 1; i <= total; ++i) c.push_back(i);
  return c;
}

std::function<std::vector<size_t>(size_t)> random_cuts(uint64_t seed,
                                                        size_t max_chunk) {
  return [seed, max_chunk](size_t total) {
    std::vector<size_t> c;
    uint64_t st = seed;
    size_t pos = 0;
    while (pos < total) {
      uint64_t r = splitmix64(st);
      size_t step = 1 + r % max_chunk;
      pos += step;
      c.push_back(pos > total ? total : pos);
    }
    if (c.empty() || c.back() != total) c.push_back(total);
    return c;
  };
}

bool payloads_equal_messages(const std::vector<std::vector<uint8_t>>& payloads,
                             const std::vector<TelemetryMessage>& expected) {
  if (payloads.size() != expected.size()) return false;
  for (size_t i = 0; i < expected.size(); ++i) {
    TelemetryMessage got;
    Error err;
    if (!decode_message(ByteSpan(payloads[i].data(), payloads[i].size()),
                        Limits{}, got, err))
      return false;
    if (!(got == expected[i])) return false;
  }
  return true;
}

}  // namespace

TBT_TEST(stream_single_frame_roundtrip) {
  TelemetryMessage m = TelemetryMessage::sample(1);
  std::vector<uint8_t> msg;
  Error err;
  REQUIRE(encode_message(m, msg, err));
  std::vector<uint8_t> frame = make_frame(ByteSpan(msg.data(), msg.size()));

  StreamDecoder dec;
  dec.feed(frame.data(), frame.size());
  std::vector<uint8_t> payload;
  PopResult pr = dec.next(payload, err);
  CHECK(pr == PopResult::Frame);
  EXPECT_OK(err);
  CHECK(payload == msg);
  CHECK(dec.finish(err));
  EXPECT_OK(err);
}

TBT_TEST(stream_sticky_multi_frame_one_feed) {
  std::vector<TelemetryMessage> msgs;
  for (uint64_t i = 0; i < 6; ++i) msgs.push_back(TelemetryMessage::sample(i + 1));
  std::vector<uint8_t> stream = concat_frames(msgs);

  std::vector<std::vector<uint8_t>> ref;
  Error err;
  REQUIRE(split_all_frames(stream.data(), stream.size(), Limits{}, ref, err));
  EXPECT_OK(err);
  CHECK_EQ(ref.size(), msgs.size());
  CHECK(payloads_equal_messages(ref, msgs));

  StreamDecoder dec;
  dec.feed(stream.data(), stream.size());
  std::vector<std::vector<uint8_t>> got;
  for (;;) {
    std::vector<uint8_t> p;
    PopResult pr = dec.next(p, err);
    if (pr == PopResult::Frame) got.push_back(std::move(p));
    else {
      CHECK(pr == PopResult::NeedMore);
      break;
    }
  }
  CHECK(dec.finish(err));
  EXPECT_OK(err);
  CHECK(got == ref);
  CHECK(payloads_equal_messages(got, msgs));
}

TBT_TEST(stream_byte_by_byte_equivalence) {
  std::vector<TelemetryMessage> msgs;
  for (uint64_t i = 0; i < 8; ++i) {
    TelemetryMessage m = TelemetryMessage::sample(i + 100);
    m.readings.resize(3 + i % 5);
    msgs.push_back(m);
  }
  std::vector<uint8_t> stream = concat_frames(msgs);

  std::vector<std::vector<uint8_t>> ref;
  Error err;
  REQUIRE(split_all_frames(stream.data(), stream.size(), Limits{}, ref, err));

  auto got = chunked_collect(stream, Limits{}, byte_cuts);
  CHECK_EQ(got.size(), ref.size());
  CHECK(got == ref);
  CHECK(payloads_equal_messages(got, msgs));
}

TBT_TEST(stream_random_fragmentation_many_schedules) {
  std::vector<TelemetryMessage> msgs;
  for (uint64_t i = 0; i < 12; ++i)
    msgs.push_back(TelemetryMessage::sample(1000 + i));
  std::vector<uint8_t> stream = concat_frames(msgs);

  std::vector<std::vector<uint8_t>> ref;
  Error err;
  REQUIRE(split_all_frames(stream.data(), stream.size(), Limits{}, ref, err));

  for (uint64_t seed = 1; seed <= 200; ++seed) {
    auto cuts = random_cuts(seed * 2654435761ULL, 1 + seed % 40);
    auto got = chunked_collect(stream, Limits{}, cuts);
    if (got.size() != ref.size() || got != ref) {
      CHECK_MSG(false, ("fragmentation mismatch at seed " +
                        std::to_string(seed) + " got " +
                        std::to_string(got.size()) + " ref " +
                        std::to_string(ref.size()))
                           .c_str());
      return;
    }
  }
  CHECK(payloads_equal_messages(ref, msgs));
}

TBT_TEST(stream_tiny_chunks_with_interleaved_drain) {
  // Feed exactly one byte and call next exactly once per byte (no drain
  // loop): frames still surface in order.
  std::vector<TelemetryMessage> msgs = {TelemetryMessage::sample(1),
                                        TelemetryMessage::sample(2)};
  std::vector<uint8_t> stream = concat_frames(msgs);
  StreamDecoder dec;
  std::vector<std::vector<uint8_t>> got;
  Error err;
  for (size_t i = 0; i < stream.size(); ++i) {
    dec.feed(&stream[i], 1);
    std::vector<uint8_t> p;
    PopResult pr = dec.next(p, err);
    if (pr == PopResult::Frame) got.push_back(std::move(p));
    else if (pr == PopResult::Error) {
      CHECK_MSG(false, err.describe().c_str());
      return;
    }
  }
  CHECK(dec.finish(err));
  CHECK_EQ(got.size(), 2u);
  CHECK(payloads_equal_messages(got, msgs));
}

TBT_TEST(stream_finish_reports_trailing_garbage) {
  TelemetryMessage m = TelemetryMessage::sample(1);
  std::vector<uint8_t> frame = encode_frame(m);

  // Case A: a valid frame followed by 3 stray bytes (< header size).
  std::vector<uint8_t> stream = frame;
  stream.push_back(0x00);
  stream.push_back(0xFF);
  stream.push_back(0x10);
  StreamDecoder dec;
  Error err;
  dec.feed(stream.data(), stream.size());
  std::vector<uint8_t> p;
  CHECK(dec.next(p, err) == PopResult::Frame);
  CHECK(!dec.finish(err));
  EXPECT_ERR(err, Truncated);
  CHECK_EQ(err.offset, frame.size());

  // Case B: valid frame followed by 12 bytes with a bad magic -> next()
  // fails immediately with BadMagic at the trailing region.
  std::vector<uint8_t> stream2 = frame;
  std::vector<uint8_t> junk(12, 0x00);
  junk[0] = 'X';
  stream2.insert(stream2.end(), junk.begin(), junk.end());
  StreamDecoder dec2;
  Error err2;
  dec2.feed(stream2.data(), stream2.size());
  std::vector<uint8_t> p2;
  CHECK(dec2.next(p2, err2) == PopResult::Frame);
  CHECK(dec2.next(p2, err2) == PopResult::Error);
  EXPECT_ERR(err2, BadMagic);
  CHECK_EQ(err2.offset, frame.size());
}

TBT_TEST(stream_rejects_bad_header_and_huge_length) {
  Error err;

  // Bad magic.
  {
    std::vector<uint8_t> h(12, 0);
    h[0] = 'N';
    StreamDecoder dec;
    dec.feed(h.data(), h.size());
    std::vector<uint8_t> p;
    CHECK(dec.next(p, err) == PopResult::Error);
    EXPECT_ERR(err, BadMagic);
    CHECK_EQ(err.offset, 0u);
  }

  // Unsupported version.
  {
    std::vector<uint8_t> h(12, 0);
    put_le_u32(h.data(), kFrameMagic);
    h[4] = 99;
    StreamDecoder dec;
    dec.feed(h.data(), h.size());
    std::vector<uint8_t> p;
    CHECK(dec.next(p, err) == PopResult::Error);
    EXPECT_ERR(err, BadFrameHeader);
  }

  // Unknown flag bit.
  {
    std::vector<uint8_t> h(12, 0);
    put_le_u32(h.data(), kFrameMagic);
    h[4] = kFrameVersion;
    h[5] = 0x80;
    StreamDecoder dec;
    dec.feed(h.data(), h.size());
    std::vector<uint8_t> p;
    CHECK(dec.next(p, err) == PopResult::Error);
    EXPECT_ERR(err, BadFrameHeader);
  }

  // Reserved nonzero.
  {
    std::vector<uint8_t> h(12, 0);
    put_le_u32(h.data(), kFrameMagic);
    h[4] = kFrameVersion;
    put_le_u16(h.data() + 6, 1);
    StreamDecoder dec;
    dec.feed(h.data(), h.size());
    std::vector<uint8_t> p;
    CHECK(dec.next(p, err) == PopResult::Error);
    EXPECT_ERR(err, BadFrameHeader);
  }

  // 0xFFFFFFFF length declaration with no payload: must fail on policy,
  // never attempt a 4GiB allocation.
  {
    std::vector<uint8_t> h(12, 0);
    put_le_u32(h.data(), kFrameMagic);
    h[4] = kFrameVersion;
    put_le_u32(h.data() + 8, 0xFFFFFFFFu);
    StreamDecoder dec;
    dec.feed(h.data(), h.size());
    std::vector<uint8_t> p;
    CHECK(dec.next(p, err) == PopResult::Error);
    EXPECT_ERR(err, FrameTooLarge);
    CHECK_EQ(err.offset, 8u);  // points at the length field
    CHECK_EQ(dec.buffered_bytes(), 12u);  // only the header is buffered
  }

  // Length just over a small configured cap.
  {
    Limits lim;
    lim.max_message_bytes = 64;
    std::vector<uint8_t> h(12, 0);
    put_le_u32(h.data(), kFrameMagic);
    h[4] = kFrameVersion;
    put_le_u32(h.data() + 8, 65);
    StreamDecoder dec(lim);
    dec.feed(h.data(), h.size());
    std::vector<uint8_t> p;
    CHECK(dec.next(p, err) == PopResult::Error);
    EXPECT_ERR(err, FrameTooLarge);
  }
}

TBT_TEST(stream_crc_detects_corruption) {
  TelemetryMessage m = TelemetryMessage::sample(1);
  std::vector<uint8_t> frame = encode_frame(m, true);
  REQUIRE(frame.size() > 16);

  // Flip one payload byte.
  std::vector<uint8_t> bad = frame;
  bad[20] ^= 0xFF;
  StreamDecoder dec;
  Error err;
  dec.feed(bad.data(), bad.size());
  std::vector<uint8_t> p;
  CHECK(dec.next(p, err) == PopResult::Error);
  EXPECT_ERR(err, FrameChecksum);

  // Flip a CRC trailer byte only.
  std::vector<uint8_t> badcrc = frame;
  badcrc[badcrc.size() - 1] ^= 0x01;
  StreamDecoder dec2;
  Error err2;
  dec2.feed(badcrc.data(), badcrc.size());
  CHECK(dec2.next(p, err2) == PopResult::Error);
  EXPECT_ERR(err2, FrameChecksum);

  // CRC-disabled frames work.
  std::vector<uint8_t> no_crc = encode_frame(m, false);
  StreamDecoder dec3;
  Error err3;
  dec3.feed(no_crc.data(), no_crc.size());
  CHECK(dec3.next(p, err3) == PopResult::Frame);
  EXPECT_OK(err3);
  CHECK(dec3.finish(err3));
}

TBT_TEST(stream_reset_allows_recovery) {
  std::vector<uint8_t> bad(12, 0);
  bad[0] = '!';
  StreamDecoder dec;
  Error err;
  dec.feed(bad.data(), bad.size());
  std::vector<uint8_t> p;
  CHECK(dec.next(p, err) == PopResult::Error);
  CHECK(dec.failed());

  dec.reset();
  CHECK(!dec.failed());
  TelemetryMessage m = TelemetryMessage::sample(3);
  std::vector<uint8_t> frame = encode_frame(m);
  dec.feed(frame.data(), frame.size());
  CHECK(dec.next(p, err) == PopResult::Frame);
  EXPECT_OK(err);
  CHECK(p.size() > 0);
  CHECK(dec.finish(err));
}

TBT_TEST(stream_split_all_frames_rejects_trailing) {
  TelemetryMessage m = TelemetryMessage::sample(1);
  std::vector<uint8_t> frame = encode_frame(m);
  frame.push_back(0x99);  // single trailing byte at EOF
  std::vector<std::vector<uint8_t>> payloads;
  Error err;
  CHECK(!split_all_frames(frame.data(), frame.size(), Limits{}, payloads, err));
  EXPECT_ERR(err, Truncated);
  CHECK_EQ(payloads.size(), 1u);  // the good frame was already extracted
}
