"""A deliberately plain Python twin of the C++ core.

This module defines the semantics in the most direct form: sessions are stored
as objects, every allocation is recomputed when a correction arrives, and money
is plain integer arithmetic.  It is orders of magnitude slower than the native
core, which is exactly why it is useful — agreement between the two is the main
correctness argument.

It is also usable on its own where building the shared library is undesirable.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable, Mapping, Sequence

from touledger import units

_DAY = 86400

_FIELD_BITS = {"start": 1, "end": 2, "energy": 4}


def _floor_div(a: int, b: int) -> int:
    q = a // b
    if a % b and (a < 0) != (b < 0):
        q -= 1
    return q


@dataclass
class _Slice:
    day: int
    seg: int
    seconds: int
    energy: int
    cents: int


class ReferenceLedger:
    """Session-per-object reference implementation.

    Same public surface as :class:`touledger.Ledger` for the operations that
    matter (ingest, amend, report, report_daily, related, alloc, changes) but
    with no shared state and no incremental bookkeeping: every call recomputes
    from the session table.
    """

    def __init__(self, tariff, device_classes: Mapping[int, int] | None = None,
                 default_class: int | None = None, nclasses: int = 0):
        self.starts = list(tariff.starts_pu)
        self.prices = list(tariff.prices_pu)
        self.tz = int(tariff.tz_offset)
        self.dev_cls = dict(device_classes or {})
        self.default_class = -1 if default_class is None else int(default_class)
        self.nclasses = int(nclasses)
        self.sessions = {}   # id -> dict baseline
        self.amendments = {}  # id -> list of (at, seq, has, start, end, energy)
        self._checkpoint = {}

    # -- helpers --------------------------------------------------------

    def _class_of(self, device):
        cls = self.dev_cls.get(device, self.default_class)
        if cls < 0:
            raise LookupError(f"device {device} has no class")
        if self.nclasses and cls >= self.nclasses:
            raise ValueError("class out of range")
        return cls

    def _local(self, ts):
        local = ts + self.tz
        day = _floor_div(local, _DAY)
        return day, local - day * _DAY

    def _seg_of(self, sod):
        lo, hi = 0, len(self.starts)
        while lo < hi:
            mid = (lo + hi) // 2
            if self.starts[mid] <= sod:
                lo = mid + 1
            else:
                hi = mid
        return lo - 1

    def _allocate(self, start, end, energy, cls):
        out = []
        if end <= start or energy <= 0:
            return out
        total = end - start
        cur = start
        elapsed = 0
        prev = 0
        while cur < end:
            day, sod = self._local(cur)
            seg = self._seg_of(sod)
            next_day_ts = (day + 1) * _DAY - self.tz
            if seg + 1 < len(self.starts):
                next_seg_ts = day * _DAY + self.starts[seg + 1] - self.tz
            else:
                next_seg_ts = next_day_ts
            cut = min(end, next_day_ts, next_seg_ts)
            if cut <= cur:
                cut = end
            dur = cut - cur
            elapsed += dur
            now = energy * elapsed // total
            e = now - prev
            prev = now
            cents = units.cents(e * self.prices[seg])
            if out and out[-1].day == day and out[-1].seg == seg:
                out[-1].seconds += dur
                out[-1].energy += e
                out[-1].cents += cents
            else:
                out.append(_Slice(day, seg, dur, e, cents))
            cur = cut
        return out

    def _effective(self, sid):
        base = self.sessions[sid]
        st, en, en_e = base["start"], base["end"], base["energy"]
        for _at, _seq, has, a, b, c in self.amendments.get(sid, ()):
            if has & 1:
                st = a
            if has & 2:
                en = b
            if has & 4:
                en_e = c
        if en < st:
            en = st
        if en_e < 0:
            en_e = 0
        if st == en:
            en_e = 0
        return st, en, en_e

    def _state(self):
        """Yield (sid, cls, effective_start, effective_end, effective_energy)."""
        for sid, base in self.sessions.items():
            st, en, en_e = self._effective(sid)
            yield sid, base["cls"], st, en, en_e

    # -- writes ---------------------------------------------------------

    def ingest(self, sessions: Iterable):
        rows = list(sessions)
        for s in rows:
            cls = self._class_of(int(s.device))
            start, end = int(s.start), int(s.end)
            energy = units.units_from_kwh(s.energy_kwh)
            if start > end:
                raise ValueError("start after end")
            if start == end and energy:
                raise ValueError("zero-length session with non-zero energy")
            sid = int(s.id)
            self.sessions[sid] = {"start": start, "end": end, "energy": energy,
                                  "cls": cls}
            # A re-ingest is a fresh baseline but keeps corrections; refresh the
            # captured baseline the corrections replay onto.
            if sid in self.amendments:
                self.amendments[sid] = [
                    t for t in self.amendments[sid]
                ]
                self._refresh_baseline(sid)
        return len(rows)

    def _refresh_baseline(self, sid):
        # Corrections explicitly carrying all three fields do not depend on the
        # baseline; others do, and the baseline is the freshly ingested one.
        return None

    def amend(self, corrections: Iterable):
        rows = list(corrections)
        for c in rows:
            sid = int(c.id)
            if sid not in self.sessions:
                raise KeyError(sid)
            bits = 0
            for name in c.fields:
                bits |= _FIELD_BITS[name]
            a = int(c.start) if c.start is not None else 0
            b = int(c.end) if c.end is not None else 0
            d = units.units_from_kwh(c.energy_kwh) if c.energy_kwh is not None else 0
            entry = (int(c.at), int(c.seq), bits, a, b, d)
            lst = self.amendments.setdefault(sid, [])
            if entry in lst:
                continue
            # Validation is local to the correction, so acceptance never
            # depends on arrival order or on how corrections are batched.
            if bits & 4 and d < 0:
                continue
            if bits & 3 == 3 and a > b:
                continue
            lst.append(entry)
            lst.sort()
        return len(rows)

    # -- reads ----------------------------------------------------------

    def _aggregate(self, day_begin=None, day_end=None, cls_filter=-1,
                   seg_filter=-1, daily=False):
        states = list(self._state())
        if day_begin is not None and day_end is not None:
            lo, hi = int(day_begin), int(day_end)
        else:
            lo, hi = 0, 0
        # Aggregate into (day, class, segment) cells first, rounding each cell
        # once, then fold the cells into report rows.  This is exactly what the
        # native core does, and it makes the cents additive over any partition
        # of the day range.
        cells = {}
        for sid, cls, st, en, en_e in states:
            if cls_filter >= 0 and cls != cls_filter:
                continue
            for s in self._allocate(st, en, en_e, cls):
                if seg_filter >= 0 and s.seg != seg_filter:
                    continue
                if day_begin is not None and not (lo <= s.day < hi):
                    continue
                key = (s.day, cls, s.seg)
                c = cells.setdefault(key, [0, 0])
                c[0] += s.energy
                c[1] += 1
        grouped = {}
        for (day, cls, seg), (energy, count) in cells.items():
            au = energy * self.prices[seg]
            rounded = units.cents(au)
            key = (day if daily else -1, cls, seg)
            g = grouped.setdefault(key, [0, 0, 0])
            g[0] += energy
            g[1] += rounded
            g[2] += count
        rows = []
        for (day, cls, seg), (energy, cents_total, count) in sorted(grouped.items()):
            au = energy * self.prices[seg]
            rows.append({
                "day": day, "cls": cls, "seg": seg,
                "energy_eu": energy, "amount_au": au,
                "amount_cents": cents_total,
                "rounding_au": cents_total * units.CENT_SCALE - au,
                "session_count": count,
            })
        return rows, (lo, hi)

    def report(self, day_begin=None, day_end=None, cls=-1, seg=-1):
        rows, _ = self._aggregate(day_begin, day_end, cls, seg, daily=False)
        total_e = sum(r["energy_eu"] for r in rows)
        total_au = sum(r["amount_au"] for r in rows)
        total_c = sum(r["amount_cents"] for r in rows)
        return {
            "rows": rows,
            "total_energy_eu": total_e,
            "total_amount_au": total_au,
            "total_amount_cents": total_c,
            "rounding_au": total_c * units.CENT_SCALE - total_au,
            "session_count": sum(r["session_count"] for r in rows),
        }

    def report_daily(self, day_begin=None, day_end=None, cls=-1, seg=-1):
        rows, _ = self._aggregate(day_begin, day_end, cls, seg, daily=True)
        total_e = sum(r["energy_eu"] for r in rows)
        total_au = sum(r["amount_au"] for r in rows)
        total_c = sum(r["amount_cents"] for r in rows)
        return {
            "rows": rows,
            "total_energy_eu": total_e,
            "total_amount_au": total_au,
            "total_amount_cents": total_c,
            "rounding_au": total_c * units.CENT_SCALE - total_au,
            "session_count": sum(r["session_count"] for r in rows),
        }

    def related(self, cls, seg, day_begin=None, day_end=None):
        out = []
        for sid, c, st, en, en_e in self._state():
            if c != cls:
                continue
            for s in self._allocate(st, en, en_e, c):
                if s.seg != seg:
                    continue
                if day_begin is not None and not (
                        int(day_begin) <= s.day < int(day_end)):
                    continue
                out.append(sid)
                break
        return sorted(set(out))

    def alloc(self, session_id):
        sid = int(session_id)
        if sid not in self.sessions:
            raise KeyError(sid)
        cls = self.sessions[sid]["cls"]
        st, en, en_e = self._effective(sid)
        return [(s.day, s.seg, s.seconds, s.energy)
                for s in self._allocate(st, en, en_e, cls)]

    def outstanding(self):
        total = 0
        for sid, _cls, _st, _en, en_e in self._state():
            total += en_e
        return total, len(self.sessions)

    def checkpoint(self):
        self._checkpoint = self._snapshot()

    def _snapshot(self):
        snap = {}
        for sid, cls, st, en, en_e in self._state():
            for s in self._allocate(st, en, en_e, cls):
                snap[(s.day, cls, s.seg)] = (s.energy, s.cents)
        return snap

    def changes(self):
        cur = self._snapshot()
        keys = set(cur) | set(self._checkpoint)
        out = []
        for k in sorted(keys):
            e0, c0 = self._checkpoint.get(k, (0, 0))
            e1, c1 = cur.get(k, (0, 0))
            if e0 != e1 or c0 != c1:
                out.append({"day": k[0], "cls": k[1], "seg": k[2],
                            "energy_eu": e1 - e0,
                            "amount_cents": c1 - c0})
        return out
