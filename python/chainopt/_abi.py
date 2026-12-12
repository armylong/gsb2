"""Low-level ctypes binding for libchainopt (C ABI).

The shared library is located next to this file (``_lib/``), in
``$CHAINOPT_LIB``, or in the repository ``build/`` directory.
"""

from __future__ import annotations

import ctypes
import ctypes.util
import os
import sys

CO_OK = 0
CO_EMPTY_CHAIN = 1
CO_NO_FEASIBLE_CHAIN = 2
CO_NO_PATH_IN_WINDOW = 3
CO_RESOURCE_LIMIT = 4

CO_REASON_NONE = 0
CO_REASON_DEPENDENCY_CONFLICT = 1
CO_REASON_NO_USABLE_OPTION = 2
CO_REASON_START_CONSTRAINT = 3
CO_REASON_DEADLINE_CONSTRAINT = 4

CO_ERR_INVALID = -1
CO_ERR_CAPACITY = -2
CO_ERR_NOT_APPLICABLE = -3
CO_ERR_MEMORY_LIMIT = -4
CO_ERR_INTERNAL = -5

STATUS_NAMES = {
    CO_OK: "ok",
    CO_EMPTY_CHAIN: "empty_chain",
    CO_NO_FEASIBLE_CHAIN: "no_feasible_chain",
    CO_NO_PATH_IN_WINDOW: "no_path_in_window",
    CO_RESOURCE_LIMIT: "resource_limit",
}

REASON_NAMES = {
    CO_REASON_NONE: "none",
    CO_REASON_DEPENDENCY_CONFLICT: "dependency_conflict",
    CO_REASON_NO_USABLE_OPTION: "no_usable_option",
    CO_REASON_START_CONSTRAINT: "start_constraint",
    CO_REASON_DEADLINE_CONSTRAINT: "deadline_constraint",
}


class CoOptions(ctypes.Structure):
    _fields_ = [("threads", ctypes.c_int32), ("memory_budget", ctypes.c_int64)]


class CoStats(ctypes.Structure):
    _fields_ = [
        ("groups", ctypes.c_int64),
        ("layers", ctypes.c_int64),
        ("labels_kept", ctypes.c_int64),
        ("labels_dropped", ctypes.c_int64),
        ("max_frontier", ctypes.c_int64),
        ("table_bytes", ctypes.c_int64),
        ("conflicts", ctypes.c_int64),
    ]


def _candidate_paths():
    here = os.path.dirname(os.path.abspath(__file__))
    names = []
    if sys.platform == "darwin":
        names.append("libchainopt.dylib")
    elif sys.platform.startswith("win"):
        names.append("chainopt.dll")
    else:
        names.append("libchainopt.so")
    env = os.environ.get("CHAINOPT_LIB")
    if env:
        yield env
    for name in names:
        yield os.path.join(here, "_lib", name)
        yield os.path.join(here, name)
        yield os.path.join(here, os.pardir, os.pardir, "build", name)
        yield os.path.join(here, os.pardir, os.pardir, os.pardir, "build", name)
    found = ctypes.util.find_library("chainopt")
    if found:
        yield found


def load_library():
    errors = []
    for path in _candidate_paths():
        if not os.path.exists(path):
            continue
        try:
            lib = ctypes.CDLL(path)
        except OSError as exc:  # pragma: no cover - environment specific
            errors.append(f"{path}: {exc}")
            continue
        _declare(lib)
        return lib
    detail = "; ".join(errors) if errors else "no candidate path exists"
    raise OSError(
        "libchainopt shared library not found; run ./build.sh first "
        f"(looked for libchainopt.dylib/.so; {detail})"
    )


def _declare(lib):
    lib.co_build.restype = ctypes.c_void_p
    lib.co_build.argtypes = [
        ctypes.c_void_p,
        ctypes.c_size_t,
        ctypes.POINTER(CoOptions),
        ctypes.c_char_p,
        ctypes.c_size_t,
    ]
    lib.co_build_ex.restype = ctypes.c_void_p
    lib.co_build_ex.argtypes = [
        ctypes.c_void_p,
        ctypes.c_size_t,
        ctypes.POINTER(CoOptions),
        ctypes.POINTER(CoStats),
        ctypes.c_char_p,
        ctypes.c_size_t,
    ]
    lib.co_free.restype = None
    lib.co_free.argtypes = [ctypes.c_void_p]
    for name in (
        "co_num_ops",
        "co_num_options",
        "co_num_machines",
        "co_num_boundaries",
        "co_earliest_finish",
        "co_min_cost",
    ):
        fn = getattr(lib, name)
        fn.restype = ctypes.c_int64
        fn.argtypes = [ctypes.c_void_p]
    lib.co_structural_conflict.restype = ctypes.c_int32
    lib.co_structural_conflict.argtypes = [ctypes.c_void_p]
    lib.co_version.restype = ctypes.c_char_p
    lib.co_version.argtypes = []
    lib.co_query_batch.restype = ctypes.c_int
    lib.co_query_batch.argtypes = [
        ctypes.c_void_p,
        ctypes.POINTER(ctypes.c_int64),
        ctypes.POINTER(ctypes.c_int64),
        ctypes.c_int64,
        ctypes.POINTER(ctypes.c_uint8),
        ctypes.POINTER(ctypes.c_uint8),
        ctypes.POINTER(ctypes.c_int64),  # cost
        ctypes.POINTER(ctypes.c_int64),  # finish
        ctypes.POINTER(ctypes.c_int64),  # best_finish
        ctypes.POINTER(ctypes.c_int32),  # first
        ctypes.POINTER(ctypes.c_int32),  # last
        ctypes.POINTER(ctypes.c_int32),  # conflict_op
        ctypes.POINTER(CoStats),
    ]
    lib.co_explain.restype = ctypes.c_int
    lib.co_explain.argtypes = [
        ctypes.c_void_p,
        ctypes.c_int64,
        ctypes.c_int64,
        ctypes.POINTER(ctypes.c_int32),
        ctypes.c_int64,
        ctypes.POINTER(ctypes.c_int64),
    ]
