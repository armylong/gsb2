"""Locating and loading the compiled core.

The package looks for the shared library next to itself, then in a build
directory.  Building is a separate step (``./build.sh``); importing the package
without it fails loudly rather than silently switching semantics.
"""

from __future__ import annotations

import ctypes
import os
import platform
import sys

_LIB_NAMES = {
    "Darwin": ("libtouledger.dylib",),
    "Linux": ("libtouledger.so",),
    "Windows": ("touledger.dll",),
}


class NativeUnavailable(RuntimeError):
    """The compiled core could not be located or loaded."""


def _candidates():
    here = os.path.dirname(os.path.abspath(__file__))
    root = os.path.dirname(here)
    names = _LIB_NAMES.get(platform.system(), ("libtouledger.so",))
    for name in names:
        yield os.path.join(here, name)
        yield os.path.join(root, "build", name)
        yield os.path.join(root, name)
    env = os.environ.get("TOULEDGER_LIB")
    if env:
        yield env


def load_library():
    errors = []
    for path in _candidates():
        if not os.path.exists(path):
            continue
        try:
            return ctypes.CDLL(path)
        except OSError as exc:  # present but broken: never fall back silently
            errors.append(f"{path}: {exc}")
    detail = "; ".join(errors) if errors else "no library file found"
    raise NativeUnavailable(
        "touledger core is not built. Run ./build.sh (details: " + detail + ")")
