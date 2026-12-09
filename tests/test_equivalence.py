"""Element-for-element equivalence: native encoder vs pure-Python reference.

Covers every required boundary: mixed CJK/Latin, emoji, repeated whitespace,
rare bytes, empty strings, special markers (including malformed/partial),
lone surrogates, huge whitespace-free strings, and randomized fuzzing against
a multi-thousand-rule vocabulary.
"""
from __future__ import annotations

import os
import random
import string

import pytest

from fastbpe import Encoder, ReferenceEncoder, NATIVE, train_bpe

pytestmark = pytest.mark.skipif(not NATIVE, reason="native extension not built")

SPECIALS = ["<|endoftext|>", "<|startoftext|>", "[PAD]", "<unk>", "<||>"]

CORPUS = [
    # mixed Chinese/English with punctuation
    "Hello, 世界! This is a mixed 中英文混排 sentence with numbers 12345.",
    "机器学习 (machine learning) 与 deep learning 的结合，GPT-style models。",
    # emoji, including ZWJ sequences and skin-tone modifiers
    "emoji test 😀🎉 👨‍👩‍👧‍👦 👍🏽 🫱🏼‍🫲🏾 🆗💯 flag 🇨🇳🇺🇳",
    # whitespace stress: tabs, newlines, NBSP, ideographic space, runs
    "a\t b\n c  d   e\t\t\tf g　h \r\n\v\f end",
    # rare/control bytes and lone continuation-ish content
    "".join(chr(c) for c in range(0, 0x20)) + "mid" + "".join(chr(c) for c in range(0x7F, 0xA0)),
    # contractions and apostrophes
    "don't can't won't it's we've they're I'm you'll he'd 's 't standalone",
    # nested/partial special markers
    "<|endoftext|> prefix [PAD]suffix <|startoftext|><unk> <||> <|endo",
    # combining marks, RTL, various scripts
    "café naïve Zürich 日本語 한국어 العربية עברית हिन्दी ελληνικά ру́сский",
    # long punctuation/non-word runs
    "..." + "!!!???" + "~~~###" + "…—–«»‘’“”",
]

EMPTY_AND_ODD = [
    "",
    " ",
    "  ",
    "\x00",
    "\x00\x00\x00",
    "a",
    "\ud83d",          # lone high surrogate
    "\ude00",          # lone low surrogate
    "😀",    # two lone surrogates -> two raw 3-byte sequences
    bytes(range(256)),  # every raw byte via bytes input
    b"\xff\xfe\x80\x81",  # invalid UTF-8 byte sequences
]


@pytest.fixture(scope="module")
def encoders():
    rng = random.Random(20261210)
    # Build a large multilingual corpus for training thousands of rules.
    big = list(CORPUS) * 40
    vocab_chars = (string.ascii_letters + string.digits
                   + "世界机器学习语言模型测试数据处理流水线字节编码"
                   + "😀🎉👍🇨🇳　 \t\n.,'!?()-[]")
    for _ in range(200):
        big.append("".join(rng.choice(vocab_chars) for _ in range(rng.randint(1, 200))))
    merges = train_bpe(big, num_merges=4000)
    assert len(merges) >= 3000
    ref = ReferenceEncoder(merges, SPECIALS, cache_size=10_000)
    nat = Encoder(merges, SPECIALS, cache_size=10_000)
    return ref, nat, merges


def _raw_utf8(text: str) -> bytes:
    """Independent byte-level UTF-8 formula with surrogateescape inverse.

    * U+DC80..U+DCFF -> the single raw byte (cp - 0xDC00), the documented
      inverse of decoding invalid bytes with ``errors='surrogateescape'``.
    * every other codepoint (including other lone surrogates) -> its raw
      UTF-8 byte sequence.

    This is written independently of the production code rather than calling
    it, so the round-trip check stays genuinely independent.  It differs from
    Python's ``str.encode('utf-8', errors='surrogateescape')``, which rejects
    surrogate codepoints outside U+DC80..U+DCFF.
    """
    out = bytearray()
    for ch in text:
        cp = ord(ch)
        if 0xDC80 <= cp <= 0xDCFF:
            out.append(cp - 0xDC00)
        elif cp < 0x80:
            out.append(cp)
        elif cp < 0x800:
            out += bytes((0xC0 | (cp >> 6), 0x80 | (cp & 0x3F)))
        elif cp < 0x10000:
            out += bytes((0xE0 | (cp >> 12),
                          0x80 | ((cp >> 6) & 0x3F),
                          0x80 | (cp & 0x3F)))
        else:
            out += bytes((0xF0 | (cp >> 18),
                          0x80 | ((cp >> 12) & 0x3F),
                          0x80 | ((cp >> 6) & 0x3F),
                          0x80 | (cp & 0x3F)))
    return bytes(out)


def _assert_same(ref, nat, text, allowed="all"):
    a = nat.encode(text, allowed_special=allowed)
    b = ref.encode(text, allowed_special=allowed)
    assert a == b, (repr(text)[:80], a[:20], b[:20])
    # lossless byte round-trip
    raw = nat.decode_bytes(a)
    expect = _raw_utf8(text) if isinstance(text, str) else text
    assert raw == expect
    assert nat.decode(a) == ref.decode(b)
    return a


def test_vocab_identity(encoders):
    ref, nat, _ = encoders
    assert ref.vocab_size == nat.vocab_size
    assert ref.special_token_ids == nat.special_token_ids
    for i in range(nat.vocab_size):
        assert ref.token_bytes(i) == nat.token_bytes(i)


def test_curated_corpus(encoders):
    ref, nat, _ = encoders
    for text in CORPUS:
        _assert_same(ref, nat, text)


def test_empty_and_odd(encoders):
    ref, nat, _ = encoders
    for text in EMPTY_AND_ODD:
        _assert_same(ref, nat, text)


def test_allowed_special_modes(encoders):
    ref, nat, _ = encoders
    text = "x <|endoftext|> y [PAD] z"
    for mode in ("all", "none", {"[PAD]"}, ("<|endoftext|>",), []):
        _assert_same(ref, nat, text, allowed=mode)
    # unknown markers in the allow-list are ignored, not errors
    _assert_same(ref, nat, text, allowed={"<|never_defined|>"})


def test_special_marker_boundaries(encoders):
    ref, nat, _ = encoders
    cases = [
        "<|endoftext|>",
        "<|endoftext|><|endoftext|>",
        "no space before<|startoftext|>after",
        "<||>",                       # shortest marker, bracketed
        "<|", "|>", "<|endo", "PAD",  # malformed/partial markers
        "[PAD][PAD]",
        " <unk> ",
    ]
    for text in cases:
        _assert_same(ref, nat, text)
        _assert_same(ref, nat, text, allowed="none")


def test_nested_prefix_special_markers():
    # One marker is a strict prefix of another at the same position: both
    # implementations must pick the longest match, and agree on the ids.
    nested = ["<|", "<|end", "<|endoftext|>"]
    merges = train_bpe(CORPUS * 5, 500)
    ref = ReferenceEncoder(merges, nested, cache_size=0)
    nat = Encoder(merges, nested, cache_size=0)
    cases = [
        "<|endoftext|>",
        "<|end tail",
        "<| only prefix",
        "x<|endoftext|>y<|",
        "<|end<|endoftext|>",
    ]
    for text in cases:
        assert nat.encode(text) == ref.encode(text), text
        assert nat.encode(text, allowed_special="none") == \
            ref.encode(text, allowed_special="none")


def test_huge_whitespace_free_string(encoders):
    ref, nat, _ = encoders
    # 200 KB with no whitespace: stresses linked-list/heap merge path.
    # The reference is quadratic, so it is only compared on a prefix; the
    # native side still encodes the full string and verifies losslessness.
    text = ("ab" * 100_000)[:200_000]
    ids = nat.encode(text)
    assert len(ids) > 0
    assert nat.decode_bytes(ids) == text.encode()
    prefix = text[:20_000]
    assert nat.encode(prefix) == ref.encode(prefix)
    # 500k single-character run: native robustness + lossless round-trip
    long_run = "z" * 500_000
    long_ids = nat.encode(long_run)
    assert nat.decode_bytes(long_ids) == long_run.encode()
    assert nat.encode("z" * 20_000) == ref.encode("z" * 20_000)


def test_random_fuzz(encoders):
    ref, nat, _ = encoders
    rng = random.Random(99)
    alphabet = (string.printable + "世界😀🎉　" + "".join(SPECIALS)
                + "".join(chr(c) for c in (0xA0, 0x2028, 0x3000, 0xFEFF)))
    for trial in range(400):
        n = rng.randint(0, 300)
        text = "".join(rng.choice(alphabet) for _ in range(n))
        if trial % 7 == 0:
            text = text.encode("utf-8", errors="surrogateescape")
        mode = rng.choice(["all", "all", "none",
                           {rng.choice(SPECIALS)} if SPECIALS else "none"])
        _assert_same(ref, nat, text, allowed=mode)


def test_random_unicode_fuzz(encoders):
    ref, nat, _ = encoders
    rng = random.Random(7)
    for trial in range(120):
        n = rng.randint(0, 150)
        buf = []
        for _ in range(n):
            plane = rng.choice([0, 0, 1, 2, 14, 15, 16])
            cp = rng.randint(0, 0xFFFF) if plane == 0 else rng.randint(
                plane * 0x10000, min(plane * 0x10000 + 0xFFFF, 0x10FFFF))
            if 0xD800 <= cp <= 0xDFFF:
                buf.append(chr(cp))  # lone surrogate on purpose
            else:
                buf.append(chr(cp))
        _assert_same(ref, nat, "".join(buf))


def test_batch_equivalence(encoders):
    ref, nat, _ = encoders
    texts = CORPUS + EMPTY_AND_ODD[:6] + ["t%d" % i for i in range(200)]
    expected = [ref.encode(t) for t in texts]
    for workers in (1, 2, 4, 8):
        got = nat.encode_batch(texts, num_workers=workers, chunksize=7)
        assert got == expected


def test_bytes_input_equivalence(encoders):
    ref, nat, _ = encoders
    for text in CORPUS[:5]:
        b = text.encode("utf-8")
        assert nat.encode(b) == ref.encode(b)
        assert nat.decode_bytes(nat.encode(b)) == b


def test_decode_error_handling(encoders):
    _, nat, _ = encoders
    with pytest.raises(ValueError):
        nat.decode_bytes([nat.vocab_size])
    with pytest.raises(ValueError):
        nat.decode_bytes([-1])
    with pytest.raises(TypeError):
        nat.decode_bytes([1, "2"])
    with pytest.raises(TypeError):
        nat.encode(123)
