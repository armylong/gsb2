"""Python interface to the chainopt welding-process-chain optimizer.

Typical use::

    from chainopt import ProblemBuilder, Option, Solver

    b = ProblemBuilder()
    m0 = b.add_machine(period=1440, intervals=[(0, 480), (960, 1440)])
    ...
    b.add_op([Option(m0, 30, 120), Option(m1, 25, 150)])
    solver = Solver(b.to_bytes())

    result = solver.query(start=0, deadline=600)          # single query
    batch = solver.query_batch(starts=[0, 0, 60], deadlines=[600, 700, 720])
    chain = solver.explain(start=0, deadline=600)         # full option chain

Every query returns a :class:`QueryResult`; a batch returns a list of them in
input order.  One Solver holds one immutable engine.  Parallel callers should
use a single batch with several worker threads (``threads=`` at construction)
rather than many small calls: the ctypes call releases the GIL only inside the
C++ batch, and the engine amortises one DP run across every query that shares
the same start time (or the same shift phase, for periodic calendars).
"""

from __future__ import annotations

import ctypes as _ctypes

__all__ = [
    "Machine",
    "Option",
    "Transition",
    "ProblemBuilder",
    "Solver",
    "QueryResult",
    "BatchStats",
    "ChainOptError",
    "CO_OK",
    "CO_EMPTY_CHAIN",
    "CO_NO_FEASIBLE_CHAIN",
    "CO_NO_PATH_IN_WINDOW",
    "CO_RESOURCE_LIMIT",
    "CO_REASON_NONE",
    "CO_REASON_DEPENDENCY_CONFLICT",
    "CO_REASON_NO_USABLE_OPTION",
    "CO_REASON_START_CONSTRAINT",
    "CO_REASON_DEADLINE_CONSTRAINT",
    "STATUS_NAMES",
    "REASON_NAMES",
    "build_blob",
    "pack_problem",
]

from ._abi import (
    CO_EMPTY_CHAIN,
    CO_ERR_CAPACITY,
    CO_ERR_INTERNAL,
    CO_ERR_INVALID,
    CO_ERR_MEMORY_LIMIT,
    CO_ERR_NOT_APPLICABLE,
    CO_NO_FEASIBLE_CHAIN,
    CO_NO_PATH_IN_WINDOW,
    CO_OK,
    CO_RESOURCE_LIMIT,
    CO_REASON_DEADLINE_CONSTRAINT,
    CO_REASON_DEPENDENCY_CONFLICT,
    CO_REASON_NO_USABLE_OPTION,
    CO_REASON_NONE,
    CO_REASON_START_CONSTRAINT,
    REASON_NAMES,
    STATUS_NAMES,
    CoOptions,
    CoStats,
    load_library,
)
from ._blob import (Machine, Option, ProblemBuilder, Transition,
                    build_blob, pack_problem)


class ChainOptError(ValueError):
    """Raised when a problem blob is malformed or a query is invalid."""


class QueryResult:
    """Outcome of one (start, deadline) query."""

    __slots__ = (
        "status",
        "reason",
        "cost",
        "finish",
        "best_finish",
        "first",
        "last",
        "conflict_op",
    )

    def __init__(self, status, reason, cost, finish, best_finish, first, last,
                 conflict_op):
        self.status = status
        self.reason = reason
        self.cost = cost
        self.finish = finish
        # Earliest achievable finish for this start, deadline ignored.  On a
        # deadline failure this shows how much later the chain would finish.
        self.best_finish = best_finish
        self.first = first
        self.last = last
        self.conflict_op = conflict_op

    @property
    def status_name(self) -> str:
        return STATUS_NAMES.get(self.status, f"unknown({self.status})")

    @property
    def reason_name(self) -> str:
        return REASON_NAMES.get(self.reason, f"unknown({self.reason})")

    @property
    def ok(self) -> bool:
        return self.status == CO_OK

    @property
    def empty(self) -> bool:
        return self.status == CO_EMPTY_CHAIN

    @property
    def solved(self) -> bool:
        """True for OK and EMPTY_CHAIN (both are successful outcomes)."""
        return self.status in (CO_OK, CO_EMPTY_CHAIN)

    def __repr__(self) -> str:
        if self.status == CO_OK:
            return (f"QueryResult(ok, cost={self.cost}, finish={self.finish}, "
                    f"first={self.first}, last={self.last})")
        if self.status == CO_EMPTY_CHAIN:
            return f"QueryResult(empty_chain, finish={self.finish})"
        extra = ""
        if self.best_finish >= 0:
            extra = f", best_finish={self.best_finish}"
        return (f"QueryResult({self.status_name}, reason={self.reason_name}"
                f"{extra}, conflict_op={self.conflict_op})")

    def __eq__(self, other):
        if not isinstance(other, QueryResult):
            return NotImplemented
        return all(getattr(self, k) == getattr(other, k) for k in self.__slots__)

    def as_dict(self) -> dict:
        return {k: getattr(self, k) for k in self.__slots__}


class BatchStats:
    """Aggregate work counters for one batch call."""

    __slots__ = (
        "groups",
        "layers",
        "labels_kept",
        "labels_dropped",
        "max_frontier",
        "table_bytes",
        "conflicts",
    )

    def __init__(self, raw: CoStats):
        self.groups = raw.groups
        self.layers = raw.layers
        self.labels_kept = raw.labels_kept
        self.labels_dropped = raw.labels_dropped
        self.max_frontier = raw.max_frontier
        self.table_bytes = raw.table_bytes
        self.conflicts = raw.conflicts

    def __repr__(self) -> str:
        return (f"BatchStats(groups={self.groups}, layers={self.layers}, "
                f"labels={self.labels_kept}, max_frontier={self.max_frontier}, "
                f"table_bytes={self.table_bytes})")


class Solver:
    """An immutable, reusable optimizer built from one problem blob."""

    def __init__(self, blob: bytes, *, threads: int = 0,
                 memory_budget: int = 0, _lib=None):
        if not isinstance(blob, (bytes, bytearray, memoryview)):
            raise TypeError("blob must be bytes-like")
        self._lib = _lib if _lib is not None else load_library()
        buf = bytes(blob)
        # create_string_buffer appends a NUL; pass the exact payload length
        # through a separate bytes buffer so the C side sees exactly len(buf).
        self._payload = _ctypes.create_string_buffer(buf, len(buf))
        opts = CoOptions(threads=threads, memory_budget=memory_budget)
        err = _ctypes.create_string_buffer(1024)
        handle = self._lib.co_build_ex(
            _ctypes.cast(self._payload, _ctypes.c_void_p), len(buf),
            _ctypes.byref(opts), None, err, len(err))
        if not handle:
            raise ChainOptError(_buffer_text(err))
        # The engine copied everything it needs; release the blob copy.
        self._payload = None
        self._handle = handle
        self._threads = threads
        self._num_ops = int(self._lib.co_num_ops(handle))
        self._num_options = int(self._lib.co_num_options(handle))
        self._num_machines = int(self._lib.co_num_machines(handle))

    # -- metadata ---------------------------------------------------------
    def __del__(self):
        handle = getattr(self, "_handle", None)
        if handle:
            try:
                self._lib.co_free(handle)
            except Exception:
                pass
            self._handle = None

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    def close(self) -> None:
        self.__del__()

    @property
    def num_ops(self) -> int:
        return self._num_ops

    @property
    def num_options(self) -> int:
        return self._num_options

    @property
    def num_machines(self) -> int:
        return self._num_machines

    @property
    def num_boundaries(self) -> int:
        return int(self._lib.co_num_boundaries(self._handle))

    @property
    def structural_conflict(self) -> int:
        return int(self._lib.co_structural_conflict(self._handle))

    @property
    def earliest_finish(self) -> int:
        return int(self._lib.co_earliest_finish(self._handle))

    @property
    def min_cost(self) -> int:
        return int(self._lib.co_min_cost(self._handle))

    # -- queries ----------------------------------------------------------
    def query(self, start: int, deadline: int) -> QueryResult:
        return self.query_batch([start], [deadline])[0]

    def query_batch(self, starts, deadlines, *,
                    stats: bool = False):
        """Answer many queries at once.

        Returns a list of :class:`QueryResult` in input order, or a
        ``(results, BatchStats)`` tuple when ``stats`` is true.
        """
        starts = list(starts)
        deadlines = list(deadlines)
        if len(starts) != len(deadlines):
            raise ValueError("starts and deadlines must have equal length")
        n = len(starts)
        if n == 0:
            empty = CoStats()
            return ([], BatchStats(empty)) if stats else []
        for i, (s, d) in enumerate(zip(starts, deadlines)):
            if not isinstance(s, int) or not isinstance(d, int):
                raise TypeError(f"query {i}: start/deadline must be ints")
            if s < 0 or d < 0:
                raise ValueError(f"query {i}: start/deadline must be >= 0")
        ArrayI64 = ctypes_i64 * n
        ArrayU8 = ctypes_u8 * n
        ArrayI32 = ctypes_i32 * n
        c_starts = ArrayI64(*starts)
        c_deadlines = ArrayI64(*deadlines)
        c_status = ArrayU8()
        c_reason = ArrayU8()
        c_cost = ArrayI64()
        c_finish = ArrayI64()
        c_best_finish = ArrayI64()
        c_first = ArrayI32()
        c_last = ArrayI32()
        c_conflict = ArrayI32()
        raw_stats = CoStats()
        rc = self._lib.co_query_batch(
            self._handle, c_starts, c_deadlines, n,
            c_status, c_reason, c_cost, c_finish, c_best_finish, c_first,
            c_last, c_conflict, _ctypes.byref(raw_stats))
        if rc != 0:
            raise ChainOptError(f"query_batch failed with code {rc}")
        results = [
            QueryResult(c_status[i], c_reason[i], c_cost[i], c_finish[i],
                        c_best_finish[i], c_first[i], c_last[i], c_conflict[i])
            for i in range(n)
        ]
        if stats:
            return results, BatchStats(raw_stats)
        return results

    def explain(self, start: int, deadline: int):
        """Return the canonical chain as a list of global option ids.

        Returns ``[]`` for an empty work order and raises
        :class:`ChainOptError` when no chain satisfies the query.  This runs
        the DP once to check feasibility and once keeping history to
        reconstruct the chain; for repeated reconstruction of the same query
        prefer :meth:`explain_result`.
        """
        if self._num_ops == 0:
            return []
        # First make sure the query is feasible and learn the status.
        res = self.query(start, deadline)
        if not res.solved:
            raise ChainOptError(
                f"no chain for start={start} deadline={deadline}: "
                f"{res.status_name}/{res.reason_name}")
        capacity = self._num_ops
        arr = (ctypes_i32 * capacity)()
        out_len = ctypes_i64(0)
        rc = self._lib.co_explain(self._handle, start, deadline, arr,
                                  capacity, _ctypes.byref(out_len))
        if rc != 0:
            raise ChainOptError(f"explain failed with code {rc}")
        return [int(arr[i]) for i in range(out_len.value)]

    def explain_result(self, start: int, deadline: int):
        """Chain plus its :class:`QueryResult` in one call."""
        res = self.query(start, deadline)
        if not res.solved:
            return [], res
        return self.explain(start, deadline), res


def _buffer_text(buf) -> str:
    try:
        return buf.value.decode("utf-8", "replace")
    except Exception:
        return "unknown error"


ctypes_i64 = _ctypes.c_int64
ctypes_i32 = _ctypes.c_int32
ctypes_u8 = _ctypes.c_uint8
