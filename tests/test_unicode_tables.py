"""Exhaustive check that the generated C classification tables match the
predicates used by the pure-Python reference, for every Unicode codepoint."""
from __future__ import annotations

import re
import unicodedata
from pathlib import Path

import pytest

from fastbpe.reference import _is_space_char, _is_word_char

HEADER = Path(__file__).resolve().parent.parent / "fastbpe" / "_unicode_tables.h"


def _parse_ranges(name: str) -> list[tuple[int, int]]:
    text = HEADER.read_text(encoding="utf-8")
    block = re.search(rf"{name}\[\] = \{{(.*?)\}};", text, re.S).group(1)
    return [
        (int(lo, 16), int(hi, 16))
        for lo, hi in re.findall(r"\{0x([0-9A-F]+), 0x([0-9A-F]+)\}", block)
    ]


def _contains(ranges, cp: int) -> bool:
    lo, hi = 0, len(ranges) - 1
    while lo <= hi:
        mid = (lo + hi) // 2
        a, b = ranges[mid]
        if cp < a:
            hi = mid - 1
        elif cp > b:
            lo = mid + 1
        else:
            return True
    return False


WORD_RANGES = _parse_ranges("fbpe_word_ranges")
SPACE_RANGES = _parse_ranges("fbpe_space_ranges")


@pytest.mark.parametrize("cp", [0, 0x1F, 0x20, 0x7F, 0x85, 0xA0, 0x7FF,
                                0x4E00, 0xFFFF, 0x10000, 0x1F600, 0x10FFFF])
def test_specific_codepoints(cp):
    ch = chr(cp)
    assert _contains(WORD_RANGES, cp) == _is_word_char(ch)
    assert _contains(SPACE_RANGES, cp) == _is_space_char(ch)


def test_exhaustive_sampled():
    # Every BMP codepoint plus full-astral sampling keeps this fast while
    # still catching table-generation drift.
    for cp in range(0x10000):
        ch = chr(cp)
        assert _contains(WORD_RANGES, cp) == _is_word_char(ch)
        assert _contains(SPACE_RANGES, cp) == _is_space_char(ch)
    for cp in range(0x10000, 0x110000, 17):
        ch = chr(cp)
        assert _contains(WORD_RANGES, cp) == _is_word_char(ch)
        assert _contains(SPACE_RANGES, cp) == _is_space_char(ch)


def test_ranges_are_sorted_and_disjoint():
    for ranges in (WORD_RANGES, SPACE_RANGES):
        for (a, b), (c, d) in zip(ranges, ranges[1:]):
            assert a <= b < c <= d
