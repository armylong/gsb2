"""fastbpe -- high-throughput byte-level BPE, callable directly from Python.

Public surface
--------------
* :class:`Encoder`         -- native encoder when the C extension is built,
                              otherwise transparently the pure-Python one.
* :class:`ReferenceEncoder`-- the specification implementation, always pure
                              Python; used for exact-equivalence testing.
* :func:`train_bpe`        -- small deterministic trainer producing merge rules.
* :data:`NATIVE`           -- True if the compiled extension is in use.
"""
from __future__ import annotations

from .reference import Encoder as ReferenceEncoder, pretokenize, bpe_word
from .trainer import train_bpe
from .vocab import build_vocab, load_merges, save_merges

try:
    from ._fastbpe import Encoder
    NATIVE = True
except ImportError:  # pragma: no cover - exercised only on build failure
    NATIVE = False

    class Encoder(ReferenceEncoder):
        """Fallback encoder (pure Python); build the C extension for speed."""


__all__ = [
    "Encoder",
    "ReferenceEncoder",
    "train_bpe",
    "build_vocab",
    "load_merges",
    "save_merges",
    "pretokenize",
    "bpe_word",
    "NATIVE",
]
