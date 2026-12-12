"""Builder for packed chainopt problem blobs.

The blob is a little-endian buffer with this layout (all integers are
little-endian; ``u32`` = unsigned 32-bit, ``i64`` = signed 64-bit)::

    u32   magic      0x504f4743  ("CGOP")
    u32   version    2
    i64   default_start
    i64   default_deadline
    u32   machine_count
    machine_count x {
        i64 period
        u32 window_count
        window_count x { i64 start, i64 end }
    }
    u32   operation_count
    operation_count x {
        u32 option_count
        option_count x { u32 machine, u32 duration, i64 cost }
    }
    u32   transitions_explicit   (0 or 1)
    u32   transition_count
    transition_count x { u32 from_machine, u32 to_machine, i64 gap }

Semantics
---------
* A machine with ``period > 0`` repeats its windows every ``period``
  minutes; each window must lie in ``[0, period)``.  ``period == 0`` means
  "no repetition": zero windows = always available, one window = available
  only inside that absolute window.
* An option that can never fit inside an availability window is unusable.
* ``transitions_explicit == 0`` allows every machine pair with gap 0.
  Otherwise only the listed (from, to, gap) pairs are allowed and any pair
  that is absent (or any boundary whose pair is absent) forbids the
  connection, which is how dependency conflicts are expressed.
* ``gap`` is the minimum idle time between the upstream finish and the
  downstream start.  Waiting and shift changes are therefore first-class.
"""

from __future__ import annotations

import struct
from dataclasses import dataclass, field
from typing import List, Sequence, Tuple

MAGIC = 0x504F4743
VERSION = 2

Window = Tuple[int, int]


@dataclass
class Machine:
    """Availability of one machine.

    ``intervals`` are half-open ``[start, end)`` windows in minutes.
    With ``period > 0`` they repeat; with ``period == 0`` an empty list means
    "always on" and a single interval means "only inside this interval".
    """

    period: int = 0
    intervals: List[Window] = field(default_factory=list)


@dataclass
class Option:
    machine: int
    duration: int
    cost: int


@dataclass
class Transition:
    """Allowed connection between consecutive operations."""

    from_machine: int
    to_machine: int
    gap: int = 0


class ProblemBuilder:
    """Accumulates a problem and serialises it to a packed blob."""

    def __init__(self) -> None:
        self.machines: List[Machine] = []
        self.ops: List[List[Option]] = []
        self.transitions: List[Transition] = []
        self.transitions_explicit = False
        self.default_start = 0
        self.default_deadline = 0

    # -- construction -----------------------------------------------------
    def add_machine(self, period: int = 0,
                    intervals: Sequence[Window] = ()) -> int:
        _check_int(period, "period", minimum=0)
        for a, b in intervals:
            _check_int(a, "window start", minimum=0)
            _check_int(b, "window end", minimum=0)
            if b <= a:
                raise ValueError(f"window ({a}, {b}) is empty or inverted")
            if period and b > period:
                raise ValueError(
                    f"window ({a}, {b}) exceeds machine period {period}")
        self.machines.append(Machine(period, [(int(a), int(b)) for a, b in intervals]))
        return len(self.machines) - 1

    def add_op(self, options: Sequence[Option]) -> int:
        if not options:
            raise ValueError("every operation needs at least one option")
        checked = []
        for opt in options:
            if opt.machine < 0 or opt.machine >= len(self.machines):
                raise ValueError(f"option references unknown machine {opt.machine}")
            _check_int(opt.duration, "duration", minimum=1)
            _check_int(opt.cost, "cost", minimum=0)
            checked.append(Option(int(opt.machine), int(opt.duration), int(opt.cost)))
        self.ops.append(checked)
        return len(self.ops) - 1

    def allow(self, from_machine: int, to_machine: int, gap: int = 0) -> None:
        _check_int(from_machine, "from_machine", minimum=0)
        _check_int(to_machine, "to_machine", minimum=0)
        _check_int(gap, "gap", minimum=0)
        self.transitions.append(Transition(from_machine, to_machine, gap))
        self.transitions_explicit = True

    def add_transition(self, transition: Transition) -> None:
        self.transitions.append(transition)
        self.transitions_explicit = True

    def allow_all(self) -> None:
        """Disable explicit transitions (every pair allowed, gap 0)."""
        self.transitions = []
        self.transitions_explicit = False

    # -- serialisation ----------------------------------------------------
    def to_bytes(self) -> bytes:
        if not self.machines:
            raise ValueError("at least one machine is required")
        out = bytearray()
        out += struct.pack("<II", MAGIC, VERSION)
        out += struct.pack("<qq", self.default_start, self.default_deadline)
        out += struct.pack("<I", len(self.machines))
        for m in self.machines:
            out += struct.pack("<qI", m.period, len(m.intervals))
            for a, b in m.intervals:
                out += struct.pack("<qq", a, b)
        out += struct.pack("<I", len(self.ops))
        for options in self.ops:
            out += struct.pack("<I", len(options))
            for opt in options:
                out += struct.pack("<IIq", opt.machine, opt.duration, opt.cost)
        out += struct.pack("<II", 1 if self.transitions_explicit else 0,
                           len(self.transitions))
        if self.transitions_explicit:
            nm = len(self.machines)
            for t in self.transitions:
                if t.from_machine >= nm or t.to_machine >= nm:
                    raise ValueError("transition references unknown machine")
                out += struct.pack("<IIq", t.from_machine, t.to_machine, t.gap)
        return bytes(out)

    # -- analysis ---------------------------------------------------------
    def earliest_option_finish(self) -> int:
        """Lower bound on the finish time (sum of minimum durations)."""
        total = 0
        for options in self.ops:
            total += min(o.duration for o in options)
        return self.default_start + total

    def min_possible_cost(self) -> int:
        return sum(min(o.cost for o in options) for options in self.ops)


def _check_int(value, what: str, minimum: int) -> None:
    if not isinstance(value, int) or isinstance(value, bool):
        raise TypeError(f"{what} must be an int, got {type(value).__name__}")
    if value < minimum:
        raise ValueError(f"{what} must be >= {minimum}, got {value}")


def pack_problem(machines, ops, transitions=(), transitions_explicit=False,
                 default_start=0, default_deadline=0) -> bytes:
    """Fast path for large problems: pack straight into a bytes buffer.

    ``machines`` is a sequence of ``(period, [(start, end), ...])`` tuples and
    ``ops`` a sequence of option sequences, each option either an ``Option``
    or a ``(machine, duration, cost)`` tuple.  This avoids building hundreds
    of thousands of Python objects for large instances.
    """
    import struct
    out = bytearray()
    out += struct.pack("<IIqqI", MAGIC, VERSION, int(default_start),
                       int(default_deadline), len(machines))
    for period, windows in machines:
        out += struct.pack("<qI", int(period), len(windows))
        for a, b in windows:
            out += struct.pack("<qq", int(a), int(b))
    out += struct.pack("<I", len(ops))
    for options in ops:
        out += struct.pack("<I", len(options))
        for opt in options:
            if isinstance(opt, Option):
                m, d, c = opt.machine, opt.duration, opt.cost
            else:
                m, d, c = opt
            out += struct.pack("<IIq", int(m), int(d), int(c))
    out += struct.pack("<II", 1 if transitions_explicit else 0,
                       len(transitions))
    for t in transitions:
        if isinstance(t, Transition):
            out += struct.pack("<IIq", int(t.from_machine), int(t.to_machine),
                               int(t.gap))
        else:
            a, b, g = t
            out += struct.pack("<IIq", int(a), int(b), int(g))
    return bytes(out)


def build_blob(machines: Sequence[Machine],
               ops: Sequence[Sequence[Option]],
               transitions: Sequence[Transition] = (),
               transitions_explicit: bool = False,
               default_start: int = 0,
               default_deadline: int = 0) -> bytes:
    """Convenience one-shot builder."""
    b = ProblemBuilder()
    b.machines = [Machine(m.period, list(m.intervals)) for m in machines]
    b.ops = [[Option(o.machine, o.duration, o.cost) for o in options]
             for options in ops]
    b.transitions = list(transitions)
    b.transitions_explicit = transitions_explicit
    b.default_start = default_start
    b.default_deadline = default_deadline
    return b.to_bytes()
