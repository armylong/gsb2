"""Pure-Python byte-level BPE reference implementation.

This module is the *specification*: the C extension must reproduce its token-id
output element-for-element on every input.  It deliberately mirrors the classic
GPT-2 style algorithm:

1. Unicode-aware pretokenization into word pieces (letter/number runs,
   whitespace runs, contractions like ``'s``, single fallback characters).
2. Each word starts as a sequence of raw byte tokens.
3. Repeatedly find the adjacent pair with the lowest merge rank and merge all
   non-overlapping occurrences of that rank left-to-right (one rank per pass).
4. Special markers are extracted before pretokenization and emitted as their
   own token ids; decoding concatenates token byte surfaces losslessly.
"""
from __future__ import annotations

import unicodedata
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor

from .vocab import Vocab, build_vocab, pack_pair

# Contractions, longest first; identical order to the GPT-2 pretoken regex.
_CONTRACTIONS = ("'s", "'t", "'re", "'ve", "'m", "'ll", "'d")


def _is_word_char(ch: str) -> bool:
    return unicodedata.category(ch)[0] in ("L", "N")


def _is_space_char(ch: str) -> bool:
    cp = ord(ch)
    if cp in (0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x1C, 0x1D, 0x1E, 0x1F, 0x85):
        return True
    return unicodedata.category(ch) == "Zs"


def _surrogate_utf8(ch: str) -> bytes:
    """Encode one character, tolerating lone surrogates (like surrogateescape).

    U+DC80..U+DCFF are the inverse of surrogateescape: they map back to the
    single raw byte (cp - 0xDC00), so invalid-UTF-8 bytes input is lossless.
    Other surrogate codepoints use the raw 3-byte UTF-8 formula.
    """
    cp = ord(ch)
    if 0xDC80 <= cp <= 0xDCFF:
        return bytes((cp - 0xDC00,))
    if cp < 0x80:
        return bytes((cp,))
    if cp < 0x800:
        return bytes((0xC0 | (cp >> 6), 0x80 | (cp & 0x3F)))
    if cp < 0x10000:
        return bytes((0xE0 | (cp >> 12),
                      0x80 | ((cp >> 6) & 0x3F),
                      0x80 | (cp & 0x3F)))
    return bytes((0xF0 | (cp >> 18),
                  0x80 | ((cp >> 12) & 0x3F),
                  0x80 | ((cp >> 6) & 0x3F),
                  0x80 | (cp & 0x3F)))


class _BoundedLRU:
    """Tiny thread-safe-ish LRU used for per-word BPE result caching."""

    def __init__(self, capacity: int):
        self.capacity = max(0, int(capacity))
        self.data: "OrderedDict[bytes, tuple[int, ...]]" = OrderedDict()

    def get(self, key: bytes):
        if not self.capacity:
            return None
        value = self.data.get(key)
        if value is not None:
            self.data.move_to_end(key)
        return value

    def put(self, key: bytes, value: tuple[int, ...]) -> None:
        if not self.capacity:
            return
        if key in self.data:
            self.data.move_to_end(key)
            self.data[key] = value
            return
        self.data[key] = value
        while len(self.data) > self.capacity:
            self.data.popitem(last=False)

    def clear(self) -> None:
        self.data.clear()


def pretokenize(text: str) -> list[str]:
    """Split text into pretoken strings (unicode semantics, no merging)."""
    pieces: list[str] = []
    n = len(text)
    i = 0
    while i < n:
        ch = text[i]
        if _is_space_char(ch):
            j = i + 1
            while j < n and _is_space_char(text[j]):
                j += 1
            run = text[i:j]
            if j < n and len(run) == 1:
                # GPT-2: a single space is glued to the following piece.
                pieces.append(run + text[j])
                i = j + 1
            else:
                pieces.append(run)
                i = j
            continue
        matched = False
        for suffix in _CONTRACTIONS:
            end = i + len(suffix)
            if text.startswith(suffix, i):
                pieces.append(suffix)
                i = end
                matched = True
                break
        if matched:
            continue
        if _is_word_char(ch):
            j = i + 1
            while j < n and _is_word_char(text[j]):
                j += 1
            pieces.append(text[i:j])
            i = j
            continue
        pieces.append(ch)
        i += 1
    return pieces


def bpe_word(word_bytes: bytes, pair_ranks: dict[int, int]) -> tuple[int, ...]:
    """Apply merges to one pretoken's byte sequence (reference semantics)."""
    ids = list(word_bytes)
    while len(ids) >= 2:
        best_rank = None
        best_pos = -1
        for pos in range(len(ids) - 1):
            rank = pair_ranks.get(pack_pair(ids[pos], ids[pos + 1]))
            if rank is not None and (best_rank is None or rank < best_rank):
                best_rank = rank
                best_pos = pos
        if best_rank is None:
            break
        left, right = ids[best_pos], ids[best_pos + 1]
        merged = pair_ranks[pack_pair(left, right)]
        new_ids = ids[:best_pos]
        new_ids.append(merged)
        new_ids.extend(ids[best_pos + 2:])
        ids = new_ids
    return tuple(ids)


class Encoder:
    """Reference BPE encoder/decoder.

    Parameters
    ----------
    merges:
        Iterable of ``(left_piece, right_piece)`` pairs (``str``/``bytes``) or
        GPT-2 style ``"left right"`` text lines, ordered by merge rank.
    special_tokens:
        Optional ordered list of marker strings that are never split.
    cache_size:
        Maximum number of pretoken BPE results kept in an LRU cache.
    """

    def __init__(self, merges, special_tokens=None, cache_size: int = 50_000):
        self._vocab: Vocab = build_vocab(merges, special_tokens)
        self._cache = _BoundedLRU(cache_size)

    # -- introspection -----------------------------------------------------
    @property
    def vocab_size(self) -> int:
        return self._vocab.size

    @property
    def special_token_ids(self) -> dict[str, int]:
        return dict(self._vocab.special_tokens)

    def token_bytes(self, token_id: int) -> bytes:
        return self._vocab.piece_for_id(token_id)

    # -- encoding ----------------------------------------------------------
    def _encode_word(self, word: str) -> tuple[int, ...]:
        raw = b"".join(_surrogate_utf8(ch) for ch in word)
        cached = self._cache.get(raw)
        if cached is not None:
            return cached
        result = bpe_word(raw, self._vocab.pair_ranks)
        self._cache.put(raw, result)
        return result

    def _find_special(self, text: str, start: int, allowed: set[str]):
        best_pos = -1
        best_token = None
        for token in allowed:
            pos = text.find(token, start)
            if pos == -1:
                continue
            if best_pos == -1 or pos < best_pos or (
                pos == best_pos and (best_token is None or len(token) > len(best_token))
            ):
                best_pos = pos
                best_token = token
        return best_pos, best_token

    def encode(self, text, allowed_special="all") -> list[int]:
        """Encode ``str``/``bytes`` to a list of token ids."""
        if isinstance(text, bytes):
            text = text.decode("utf-8", errors="surrogateescape")
        elif not isinstance(text, str):
            raise TypeError("encode expects str or bytes")

        if allowed_special == "all":
            allowed = set(self._vocab.special_tokens)
        elif allowed_special in (None, "none"):
            allowed = set()
        elif isinstance(allowed_special, (set, list, tuple, dict)):
            allowed = {t for t in allowed_special if t in self._vocab.special_tokens}
        else:
            raise ValueError("allowed_special must be 'all', 'none' or a collection")

        out: list[int] = []
        n = len(text)
        cursor = 0
        while cursor < n:
            if allowed:
                pos, token = self._find_special(text, cursor, allowed)
            else:
                pos, token = -1, None
            if pos == -1:
                segment = text[cursor:]
                cursor = n
            else:
                segment = text[cursor:pos]
                cursor = pos + len(token)
            for word in pretokenize(segment):
                out.extend(self._encode_word(word))
            if token is not None:
                out.append(self._vocab.special_tokens[token])
        return out

    def encode_batch(self, texts, num_workers: int = 1, chunksize: int = 64) -> list[list[int]]:
        """Encode a batch; uses a thread pool when ``num_workers > 1``.

        The Python reference cannot escape the GIL, so threads do not speed it
        up; the parameter exists for API parity with the C encoder.
        """
        texts = list(texts)
        if num_workers and num_workers > 1 and len(texts) > 1:
            with ThreadPoolExecutor(max_workers=num_workers) as pool:
                return list(pool.map(self.encode, texts, chunksize=chunksize))
        return [self.encode(t) for t in texts]

    # -- decoding ----------------------------------------------------------
    def decode_bytes(self, token_ids) -> bytes:
        """Decode token ids back to the exact original bytes."""
        chunks: list[bytes] = []
        for token_id in token_ids:
            if not isinstance(token_id, int) or isinstance(token_id, bool):
                raise TypeError("token ids must be ints")
            chunks.append(self._vocab.piece_for_id(token_id))
        return b"".join(chunks)

    def decode(self, token_ids) -> str:
        """Decode token ids back to text (inverse of :meth:`encode`)."""
        return self.decode_bytes(token_ids).decode("utf-8", errors="surrogateescape")

    def clear_cache(self) -> None:
        self._cache.clear()
