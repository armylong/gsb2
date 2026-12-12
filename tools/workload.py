"""Workload generator shared by the acceptance benchmark and the report.

Everything is deterministic from a seed: the same seed produces the same
blob, the same queries and therefore the same answers.

Shape of the acceptance workload (requirement 4):

* 300,000 operations ("welding passes"), each with three machine choices.
* 10 machines in four rate classes: 3, 4, 5 and 6 cost units per minute, so
  the faster machine is the more expensive one and the cost/time trade-off
  is real.
* A factory-wide three-shift calendar repeats every 1,440 minutes.  Every
  machine is available during the same shifts, so a chain crossing a shift
  boundary must wait for the next shift, and waiting is part of every
  candidate.  Which machines an operation offers expresses the per-operation
  capability constraint.
* 2,000 delivery-deadline queries, each with its own start time and slack.
  Because the calendar is periodic, the answer only depends on
  ``start mod 1440``; the engine reuses one DP run across queries that share
  a residue.

Query deadlines are calibrated against the chain's own minimum span (the
engine's ``earliest_finish`` for the same blob), so the benchmark is about
choosing among real, tight alternatives rather than trivially rejecting every
query.  One query in ten is deliberately infeasible.
"""

from __future__ import annotations

import hashlib
import random
import struct
from dataclasses import dataclass

from chainopt import Solver

DAY = 1440

# Three shifts a day: 00:00-07:40, 08:30-15:40, 16:30-23:20.
SHIFTS = [(0, 460), (510, 940), (990, 1400)]


@dataclass
class Workload:
    blob: bytes
    starts: list
    deadlines: list
    machines: int
    ops: int
    options: int
    seed: int
    span: int = 0

    def digest(self) -> str:
        h = hashlib.sha256()
        h.update(self.blob)
        for s, d in zip(self.starts, self.deadlines):
            h.update(int(s).to_bytes(8, "little", signed=True))
            h.update(int(d).to_bytes(8, "little", signed=True))
        return h.hexdigest()


def build_problem(*, seed: int = 71149, ops: int = 300000,
                  machines: int = 10) -> bytes:
    """Pack the acceptance problem directly into a bytes buffer.

    Materialising 300k option rows and then packing them would cost the
    harness about 100 MB of Python objects, which would pollute the memory
    measurement.  Streaming struct.pack into one bytearray keeps the
    generator at the blob's own size (~16 MB).
    """
    import struct

    rng = random.Random(seed)
    # Two rate classes of equal size: an operation that draws two machines
    # from the same class gets two options with identical (duration, cost),
    # i.e. a genuine tie.  Ties are common on purpose: the point of the
    # exercise is that equal-quality chains must resolve stably.
    rates = [3 + 2 * (m % 2) for m in range(machines)]
    out = bytearray()
    out += struct.pack("<IIqqI", 0x504F4743, 2, 0, 0, machines)
    for _ in range(machines):
        out += struct.pack("<qI", DAY, len(SHIFTS))
        for a, b in SHIFTS:
            out += struct.pack("<qq", a, b)
    out += struct.pack("<I", ops)
    pack = struct.pack
    sample = rng.sample
    randint = rng.randint
    extend = out.extend
    for _ in range(ops):
        duration = randint(20, 60)
        chosen = sample(range(machines), min(3, machines))
        extend(pack("<I", len(chosen)))
        for m in chosen:
            extend(pack("<IIq", m, duration, rates[m] * duration))
    extend(pack("<II", 0, 0))  # unrestricted transitions, none listed
    return bytes(out)


def make_queries(*, seed: int = 71149, queries: int = 2000, span: int,
                 start_span_days: int = 400, tight_min: float = 1.02,
                 tight_max: float = 1.35, infeasible_every: int = 10):
    """Return (starts, deadlines) calibrated to a chain span of ``span``."""
    rng = random.Random(seed ^ 0x5EED)
    starts = []
    deadlines = []
    for q in range(queries):
        start = rng.randrange(0, start_span_days * DAY)
        starts.append(start)
        if infeasible_every and q % infeasible_every == infeasible_every - 1:
            deadlines.append(start + max(1, span * 97 // 100))
        else:
            factor = tight_min + rng.random() * (tight_max - tight_min)
            deadlines.append(start + int(span * factor))
    return starts, deadlines


def make_workload(*, seed: int = 71149, ops: int = 300000,
                  machines: int = 10, queries: int = 2000,
                  span: int | None = None, start_span_days: int = 400,
                  tight_min: float = 1.02, tight_max: float = 1.35,
                  infeasible_every: int = 10) -> Workload:
    blob = build_problem(seed=seed, ops=ops, machines=machines)
    if span is None:
        # Use the engine's own earliest finish as the reference span: it
        # includes shift waits, which the raw duration sum does not.
        span = Solver(blob).earliest_finish
    starts, deadlines = make_queries(
        seed=seed, queries=queries, span=span,
        start_span_days=start_span_days, tight_min=tight_min,
        tight_max=tight_max, infeasible_every=infeasible_every)
    return Workload(blob=blob, starts=starts, deadlines=deadlines,
                    machines=machines, ops=ops, options=3 * ops, seed=seed,
                    span=span)


def make_small_workload(**kw) -> Workload:
    kw.setdefault("ops", 6)
    kw.setdefault("machines", 3)
    kw.setdefault("queries", 8)
    kw.setdefault("tight_min", 1.0)
    kw.setdefault("tight_max", 2.0)
    return make_workload(**kw)
