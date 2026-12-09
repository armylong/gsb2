#!/usr/bin/env python3
"""Stress and memory-stability test.

Exercises the native encoder under the conditions that usually expose leaks,
races or crashes:

* very long whitespace-free input (10+ MB single string)
* malformed/partial special markers at every position
* thousands of consecutive batch calls with many worker threads
* cache churn past its capacity (LRU eviction pressure)
* repeated construction/destruction cycles

RSS is sampled via resource/pss where available; the process must stay alive
(crash-free) and its footprint must plateau rather than grow without bound.
"""
from __future__ import annotations

import gc
import os
import resource
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from fastbpe import Encoder, ReferenceEncoder, NATIVE, train_bpe  # noqa: E402

if not NATIVE:
    print("native extension not built", file=sys.stderr)
    raise SystemExit(1)


def rss_mb() -> float:
    # macOS reports bytes; Linux reports kilobytes.
    usage = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    if sys.platform == "darwin":
        return usage / (1024 * 1024)
    return usage / 1024


def main() -> int:
    rng_seed = 7
    merges = train_bpe(
        ["the quick brown fox 机器学习 世界 peace 🎉 " * 20,
         "another word stream for merging rules 数据处理 " * 20],
        500)
    specials = ["<|endoftext|>", "[PAD]", "<unk>"]
    enc = Encoder(merges, specials, cache_size=2000)
    ref = ReferenceEncoder(merges, specials, cache_size=0)

    print("1) long whitespace-free string ...")
    giant = ("thequickbrownfox" * 20) + ("ab" * (5 * 1024 * 1024))
    assert len(giant) > 10 * 1024 * 1024
    ids = enc.encode(giant)
    assert enc.decode_bytes(ids) == giant.encode()
    # reference on a reduced prefix still agrees on the prefix encoding logic
    prefix = giant[:50_000]
    assert enc.encode(prefix) == ref.encode(prefix)
    print(f"   {len(giant)/1e6:.1f} MB -> {len(ids)} tokens, round-trip OK")

    print("2) malformed/partial special markers at every position ...")
    marker_text = "<|endoftext|>"
    for cut in range(len(marker_text) + 1):
        text = "x" * 50 + marker_text[:cut] + "y" * 50
        assert enc.encode(text) == ref.encode(text)
    # marker glued to every kind of neighbor
    for glue in ["", " ", "\t", "中", "a", "😀", "\x00"]:
        text = glue + "<|endoftext|>" + glue + "[PAD]" + glue
        assert enc.encode(text) == ref.encode(text)
    print("   all partial/embedded marker cases identical")

    print("3) repeated parallel batch calls (cache + thread churn) ...")
    docs = [
        ("word%d " % i) + "the quick brown fox 机器 学习 🎉 " * 30
        for i in range(400)
    ]
    baseline = [ref.encode(d) for d in docs[:20]]
    rss0 = rss_mb()
    rounds = 30
    t0 = time.perf_counter()
    for r in range(rounds):
        out = enc.encode_batch(docs, num_workers=8, chunksize=16)
        if r == 0:
            assert out[:20] == baseline
        # half the rounds evict aggressively through a tiny cache
        if r % 2 == 0:
            tiny = Encoder(merges, specials, cache_size=64)
            tiny.encode_batch(docs[:80], num_workers=4)
            del tiny
    elapsed = time.perf_counter() - t0
    gc.collect()
    rss1 = rss_mb()
    print(f"   {rounds} rounds x {len(docs)} docs in {elapsed:.2f}s")
    print(f"   RSS before={rss0:.1f} MB after={rss1:.1f} MB "
          f"(delta={rss1 - rss0:+.1f} MB)")

    print("4) construction/destruction cycles ...")
    for _ in range(300):
        e = Encoder(merges, specials, cache_size=500)
        e.encode("循环构造销毁测试 stress " * 100)
        e.encode_batch(["a" * 500, "b" * 500], num_workers=2)
        del e
    gc.collect()
    rss2 = rss_mb()
    print(f"   RSS after cycles={rss2:.1f} MB (delta vs start="
          f"{rss2 - rss0:+.1f} MB)")

    print("5) invalid byte / surrogate survival ...")
    weird = [b"\xff" * 1000, b"\x80" * 1000,
             "".join(chr(c) for c in range(0xD800, 0xDFFF))]
    for w in weird:
        ids = enc.encode(w)
        decoded = enc.decode_bytes(ids)
        if isinstance(w, bytes):
            expect = w
        else:
            # surrogateescape inverse for U+DC80..U+DCFF; raw UTF-8 formula
            # for every other codepoint (including other lone surrogates)
            expect = b"".join(
                bytes((c - 0xDC00,)) if 0xDC80 <= c <= 0xDCFF
                else bytes((0xE0 | (c >> 12),
                            0x80 | ((c >> 6) & 0x3F),
                            0x80 | (c & 0x3F)))
                for c in map(ord, w))
        assert decoded == expect
    print("   all lossless and crash-free")

    # Leak criterion: peak RSS growth well under one re-encodable working set.
    growth = rss2 - rss0
    limit = 80.0  # MB of slack for allocator fragmentation
    if growth > limit:
        print(f"FAIL: RSS grew {growth:.1f} MB (> {limit} MB slack)")
        return 2
    print(f"\nALL STRESS CHECKS PASSED (peak RSS growth {growth:+.1f} MB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
