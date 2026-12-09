"""Vocabulary construction shared by the Python reference and the C extension.

Token id layout
---------------
* ids 0..255              : one token per raw byte (byte fallback)
* ids 256..255+len(merges): one token per merge rule, in rule order
* following ids           : special markers, in the order supplied

A merge rule is an ordered pair of *byte pieces* (``bytes``).  Every piece is
stored verbatim; merge pieces must already be representable by the vocabulary
at the point they are introduced (i.e. they are either single bytes or
concatenations of earlier pieces), which is the natural invariant produced by
BPE training and by GPT-2 style ``merges.txt`` files.
"""
from __future__ import annotations

from dataclasses import dataclass

BYTE_VOCAB_SIZE = 256


@dataclass(frozen=True)
class Vocab:
    # token id -> exact byte surface (bytes objects, retained for decoding)
    pieces: list[bytes]
    # (left_id, right_id) -> merged token id, keyed by packed int
    pair_ranks: dict[int, int]
    special_tokens: dict[str, int]

    @property
    def size(self) -> int:
        return len(self.pieces)

    def piece_for_id(self, token_id: int) -> bytes:
        if not 0 <= token_id < len(self.pieces):
            raise ValueError(f"token id {token_id} out of range [0, {len(self.pieces)})")
        return self.pieces[token_id]


def pack_pair(left: int, right: int) -> int:
    return (left << 32) | right


def _as_bytes(piece) -> bytes:
    if isinstance(piece, bytes):
        return piece
    if isinstance(piece, bytearray):
        return bytes(piece)
    if isinstance(piece, str):
        return piece.encode("utf-8")
    raise TypeError(f"merge pieces must be bytes or str, got {type(piece).__name__}")


def normalize_merges(merges) -> list[tuple[bytes, bytes]]:
    """Accept (str,str)/(bytes,bytes) pairs or a GPT-2 style merges.txt."""
    normalized: list[tuple[bytes, bytes]] = []
    for index, rule in enumerate(merges):
        if isinstance(rule, (str, bytes)):
            text = rule.decode("utf-8") if isinstance(rule, bytes) else rule
            parts = text.rstrip("\n\r").split(" ")
            if len(parts) != 2 or not parts[0] or not parts[1]:
                raise ValueError(
                    f"merge rule #{index} is not a 'left right' line: {rule!r}"
                )
            left, right = parts[0].encode("utf-8"), parts[1].encode("utf-8")
        else:
            try:
                left_raw, right_raw = rule
            except (TypeError, ValueError) as exc:
                raise ValueError(f"merge rule #{index} must be a pair, got {rule!r}") from exc
            left, right = _as_bytes(left_raw), _as_bytes(right_raw)
        if not left or not right:
            raise ValueError(f"merge rule #{index} contains an empty piece: {rule!r}")
        normalized.append((left, right))
    return normalized


def load_merges(path) -> list[tuple[bytes, bytes]]:
    """Load merge rules written by :func:`save_merges`.

    Two line forms are auto-detected, so GPT-2 style ``merges.txt`` files
    (one ``left right`` rule per line) load unchanged:

    * plain text line ``"<left> <right>"`` -- both pieces must be valid UTF-8
      and contain no space;
    * binary-safe line ``"b64\\t<left_b64>\\t<right_b64>"`` -- used whenever a
      piece is not standalone-decodable UTF-8 (BPE pieces can straddle
      multibyte character boundaries).

    Blank lines and a leading ``#version`` header are ignored; rule order is
    preserved as it defines merge ranks.
    """
    import base64

    rules: list = []
    with open(path, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.rstrip("\n\r")
            if not line or line.startswith("#"):
                continue
            if line.startswith("b64\t"):
                _, left_b64, right_b64 = line.split("\t", 2)
                rules.append((base64.b64decode(left_b64),
                              base64.b64decode(right_b64)))
            else:
                rules.append(line)
    return normalize_merges(rules)


def save_merges(merges, path) -> None:
    """Write merge rules, losslessly handling non-UTF-8 byte fragments.

    Printable UTF-8 pieces are written as GPT-2 style ``"left right"`` lines;
    any piece that is not standalone-decodable UTF-8 is written as a
    tab-separated base64 line (see :func:`load_merges`).
    """
    import base64

    normalized = normalize_merges(merges)
    with open(path, "w", encoding="utf-8") as fh:
        for left, right in normalized:
            try:
                ls = left.decode("utf-8")
                rs = right.decode("utf-8")
            except UnicodeDecodeError:
                fh.write("b64\t"
                         + base64.b64encode(left).decode("ascii") + "\t"
                         + base64.b64encode(right).decode("ascii") + "\n")
                continue
            if " " in ls or " " in rs or "\t" in ls or "\t" in rs:
                fh.write("b64\t"
                         + base64.b64encode(left).decode("ascii") + "\t"
                         + base64.b64encode(right).decode("ascii") + "\n")
            else:
                fh.write(ls + " " + rs + "\n")


def build_vocab(merges, special_tokens=None) -> Vocab:
    """Build the immutable vocabulary used by both implementations."""
    rules = normalize_merges(merges)
    pieces: list[bytes] = [bytes((b,)) for b in range(BYTE_VOCAB_SIZE)]
    surface_to_id: dict[bytes, int] = {bytes((b,)): b for b in range(BYTE_VOCAB_SIZE)}
    pair_ranks: dict[int, int] = {}

    for index, (left_surface, right_surface) in enumerate(rules):
        try:
            left_id = surface_to_id[left_surface]
            right_id = surface_to_id[right_surface]
        except KeyError as exc:
            raise ValueError(
                f"merge rule #{index} {left_surface!r} {right_surface!r} "
                "references a piece not yet defined by earlier rules"
            ) from exc
        merged_surface = left_surface + right_surface
        token_id = BYTE_VOCAB_SIZE + index
        # Duplicate rules / duplicate merged surfaces are rejected: silently
        # accepting them would make rank semantics ambiguous.
        key = pack_pair(left_id, right_id)
        if key in pair_ranks:
            raise ValueError(f"duplicate merge rule #{index}: {left_surface!r} {right_surface!r}")
        if merged_surface in surface_to_id:
            raise ValueError(f"duplicate merged piece: {merged_surface!r}")
        pair_ranks[key] = token_id
        surface_to_id[merged_surface] = token_id
        pieces.append(merged_surface)

    specials: dict[str, int] = {}
    for marker in special_tokens or []:
        if not isinstance(marker, str):
            raise TypeError("special tokens must be str")
        if not marker:
            raise ValueError("special tokens must be non-empty")
        if marker in specials:
            raise ValueError(f"duplicate special token: {marker!r}")
        specials[marker] = len(pieces)
        pieces.append(marker.encode("utf-8"))

    return Vocab(pieces=pieces, pair_ranks=pair_ranks, special_tokens=specials)
