"""Small deterministic byte-level BPE trainer.

Used by the test-suite and benchmarks to synthesize thousands of merge rules
from real multilingual text.  Not part of the hot path: encoding is the
performance-critical component, not training.

Determinism: among equally frequent pairs the pair with the smallest packed
key (then smallest left id, then smallest right id) wins.
"""
from __future__ import annotations

from .reference import pretokenize, _surrogate_utf8
from .vocab import pack_pair


def _word_bytes(word: str) -> bytes:
    return b"".join(_surrogate_utf8(ch) for ch in word)


def train_bpe(texts, num_merges: int) -> list[tuple[bytes, bytes]]:
    """Learn up to ``num_merges`` rules; return consumable ``(left, right)`` pairs."""
    frequencies: dict[bytes, int] = {}
    for text in texts:
        if isinstance(text, bytes):
            text = text.decode("utf-8", errors="surrogateescape")
        for word in pretokenize(text):
            raw = _word_bytes(word)
            frequencies[raw] = frequencies.get(raw, 0) + 1

    words: dict[bytes, list[int]] = {raw: list(raw) for raw in frequencies}
    surfaces: dict[int, bytes] = {b: bytes((b,)) for b in range(256)}
    pair_counts: dict[int, int] = {}
    for raw, ids in words.items():
        f = frequencies[raw]
        for i in range(len(ids) - 1):
            key = pack_pair(ids[i], ids[i + 1])
            pair_counts[key] = pair_counts.get(key, 0) + f

    merges: list[tuple[bytes, bytes]] = []
    for _ in range(num_merges):
        if not pair_counts:
            break
        best_key = max(pair_counts, key=lambda k: (pair_counts[k], -k))
        if pair_counts[best_key] <= 0:
            break
        left_id = best_key >> 32
        right_id = best_key & 0xFFFFFFFF
        new_id = 256 + len(merges)
        surfaces[new_id] = surfaces[left_id] + surfaces[right_id]
        merges.append((surfaces[left_id], surfaces[right_id]))

        touched_keys: set[int] = set()
        for raw, ids in words.items():
            if len(ids) < 2:
                continue
            f = frequencies[raw]
            positions: list[int] = []
            i = 0
            while i < len(ids) - 1:
                if ids[i] == left_id and ids[i + 1] == right_id:
                    positions.append(i)
                    i += 2
                else:
                    i += 1
            if not positions:
                continue

            for j in range(len(ids) - 1):
                key = pack_pair(ids[j], ids[j + 1])
                pair_counts[key] -= f
                touched_keys.add(key)

            merged: list[int] = []
            pos_set = set(positions)
            j = 0
            while j < len(ids):
                if j in pos_set:
                    merged.append(new_id)
                    j += 2
                else:
                    merged.append(ids[j])
                    j += 1
            words[raw] = merged

            for j in range(len(merged) - 1):
                key = pack_pair(merged[j], merged[j + 1])
                pair_counts[key] = pair_counts.get(key, 0) + f
                touched_keys.add(key)

        for key in touched_keys:
            if pair_counts.get(key, 0) <= 0:
                pair_counts.pop(key, None)

    return merges
