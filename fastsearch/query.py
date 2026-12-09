"""Small constructors so query trees read naturally in tests and call sites.

Every helper just returns a plain tuple, so queries remain trivial to
serialise, compare and feed to either engine.
"""

from __future__ import annotations


def term(word: str) -> tuple:
    return ("term", word)


def and_q(*children: tuple) -> tuple:
    if not children:
        raise ValueError("and_q needs at least one child")
    return ("and", *children)


def or_q(*children: tuple) -> tuple:
    if not children:
        raise ValueError("or_q needs at least one child")
    return ("or", *children)


def not_q(child: tuple) -> tuple:
    return ("not", child)


def phrase(*words: str) -> tuple:
    if not words:
        raise ValueError("phrase needs at least one word")
    return ("phrase", *words)
