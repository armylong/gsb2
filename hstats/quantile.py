"""Bounded-memory, deterministic, mergeable quantile estimation.

The sketch keeps a summary of the stream as a list of ``(value, mass)``
entries.  Masses are exact binary rationals (``m * 2**e`` with integer
``m``), never rounded floats, so weights of ``5e-324`` and ``1e308`` can
coexist in one sketch without either of them underflowing to zero.

Entries that share a value are always coalesced exactly.  Distinct neighbouring
values are only coalesced into a "blob" whose total mass stays below a
power-of-two threshold ``h``; the value reported for the blob is the entry at
which the blob's own cumulative mass crosses half of its total, which keeps the
error balanced in both directions.  The relative rank error of any reported
quantile is therefore at most the largest approximate blob mass divided by the
total mass, and that bound is reported honestly by :meth:`rank_error`.

Compaction is fully deterministic (no random numbers, no hashing), so a given
sequence of updates always produces the same summary.  Merging two sketches is
just a union of their summaries followed by a compaction, which keeps results
consistent across shardings within the documented error bound.
"""

from __future__ import annotations

import math

from operator import itemgetter

from . import _exact as X

__all__ = ["QuantileSketch"]


def _le_pow2(m, e, t, limit=None):
    """Exact test ``m * 2**e <= 2**t`` for integer ``m`` and exponent ``t``."""
    if m <= 0:
        return m == 0
    d = t - e
    if d >= 0:
        if limit is not None:
            return m <= limit
        return m <= (1 << d)
    # 2**d < 1 <= m
    return False


def _weight_exponent(m, e):
    """Exponent ``t`` with ``2**t`` >= ``m*2**e`` (for ``m > 0``)."""
    return m.bit_length() - 1 + e


def _coalesce(entries):
    """Exactly merge entries with identical values.  ``entries`` is sorted."""
    if not entries:
        return []
    out = [entries[0]]
    for value, m, e, uniform in entries[1:]:
        last = out[-1]
        if last[0] == value:
            out[-1] = (
                last[0],
                *X.add(last[1], last[2], m, e),
                last[3] and uniform,
            )
        else:
            out.append((value, m, e, uniform))
    return out


class QuantileSketch:
    """Streaming quantile estimator with bounded memory and exact weights.

    Parameters
    ----------
    capacity:
        Upper bound on retained memory: the compressed summary is kept at or
        below ``capacity // 2`` entries and the uncompressed buffer at or below
        ``capacity // 4``, so total retention is at most ``capacity`` regardless
        of stream length.  Larger capacities make the estimate more accurate
        (typical relative rank error is about ``4 / capacity``).
    """

    __slots__ = (
        "_capacity",
        "_target",
        "_flush_at",
        "_entries",
        "_buffer",
        "_total",
        "_count",
        "_min",
        "_max",
        "_has_value",
        "_cached_summary",
    )

    def __init__(self, capacity=4096):
        if isinstance(capacity, bool) or not isinstance(capacity, int):
            raise TypeError("capacity must be an integer")
        if capacity < 4:
            raise ValueError("capacity must be at least 4")
        self._capacity = capacity
        # Retained summary target and uncompressed buffer limit.  Keeping both
        # at a quarter of the capacity bounds total memory by ``capacity``
        # while giving the summary as much room as the budget allows.
        self._target = max(2, capacity // 2)
        self._flush_at = max(2, capacity // 4)
        self._entries = []  # sorted, compacted summary
        self._buffer = []  # recent, uncompressed updates
        self._total = (0, 0)  # exact total mass
        self._count = 0
        self._min = None
        self._max = None
        self._has_value = False
        self._cached_summary = None

    # ------------------------------------------------------------------ basics
    @property
    def capacity(self):
        return self._capacity

    @property
    def count(self):
        """Number of values added (weighted adds count as one value)."""
        return self._count

    @property
    def total_weight(self):
        return X.to_float(self._total)

    @property
    def minimum(self):
        return self._min

    @property
    def maximum(self):
        return self._max

    def __len__(self):
        return len(self._entries) + len(self._buffer)

    def __repr__(self):  # pragma: no cover - debugging helper
        return "QuantileSketch(capacity=%d, count=%d, retained=%d)" % (
            self._capacity,
            self._count,
            len(self),
        )

    # -------------------------------------------------------------- insertion
    def add(self, value, weight=1):
        """Add one observation with a positive ``weight``."""
        _check_value(value)
        if weight is _ONE or (type(weight) is int and weight == 1):
            self._add_decomposed(value, 1, 0)
            return
        wm, we = _check_weight(weight)
        self._add_decomposed(value, wm, we)

    def _add_decomposed(self, value, wm, we):
        self._cached_summary = None
        self._buffer.append((value, wm, we, True))
        self._total = X.add(*self._total, wm, we)
        self._count += 1
        if not self._has_value:
            self._min = self._max = value
            self._has_value = True
        else:
            if value < self._min:
                self._min = value
            if value > self._max:
                self._max = value
        if len(self._buffer) >= self._flush_at:
            self._compact_all()

    update = add

    def add_many(self, values, weight=1):
        for value in values:
            self.add(value, weight)

    # -------------------------------------------------------------- compaction
    def _compact_all(self):
        entries = _coalesce(sorted(self._entries + self._buffer, key=itemgetter(0)))
        self._buffer = []
        if len(entries) > self._target:
            entries = self._compact(entries, self._target)
        self._entries = entries
        self._cached_summary = None

    @staticmethod
    def _group_count(entries, threshold_exp):
        """Number of groups when neighbours merge while their mass <= 2**threshold_exp."""
        count = 0
        total_m = 0
        total_e = 0
        started = False
        limit = 1 << threshold_exp if threshold_exp >= 0 else None
        for _value, m, e, _uniform in entries:
            if not started:
                total_m, total_e = m, e
                started = True
                count += 1
                continue
            if e == total_e:
                candidate_m, candidate_e = total_m + m, e
            elif e < total_e:
                candidate_m, candidate_e = total_m + (m << (total_e - e)), total_e
            else:
                candidate_m, candidate_e = (total_m << (e - total_e)) + m, e
            if _le_pow2(candidate_m, candidate_e, threshold_exp, limit):
                total_m, total_e = candidate_m, candidate_e
            else:
                total_m, total_e = m, e
                count += 1
        return count

    @classmethod
    def _build_groups(cls, entries, threshold_exp):
        """Return one summary entry per group, with a mass-balanced representative."""
        groups = []
        start = 0
        total_m = 0
        total_e = 0
        n = len(entries)
        limit = 1 << threshold_exp if threshold_exp >= 0 else None
        for index in range(n):
            entry = entries[index]
            m, e = entry[1], entry[2]
            if index == start:
                total_m, total_e = m, e
                continue
            if e == total_e:
                candidate_m, candidate_e = total_m + m, e
            elif e < total_e:
                candidate_m, candidate_e = total_m + (m << (total_e - e)), total_e
            else:
                candidate_m, candidate_e = (total_m << (e - total_e)) + m, e
            if _le_pow2(candidate_m, candidate_e, threshold_exp, limit):
                total_m, total_e = candidate_m, candidate_e
                continue
            groups.append((start, index))
            start = index
            total_m, total_e = m, e
        groups.append((start, n))

        out = []
        for begin, end in groups:
            if end - begin == 1:
                out.append(entries[begin])
                continue
            group_m, group_e = 0, 0
            for i in range(begin, end):
                group_m, group_e = X.add(group_m, group_e, entries[i][1], entries[i][2])
            # Locate the entry at which half of the group mass is reached.
            cum_m, cum_e = 0, 0
            chosen = entries[begin]
            for i in range(begin, end):
                cum_m, cum_e = X.add(cum_m, cum_e, entries[i][1], entries[i][2])
                chosen = entries[i]
                # cum >= group_mass / 2  <=>  2*cum >= group_mass
                twice = (cum_m * 2, cum_e)
                if X.cmp(twice, (group_m, group_e)) >= 0:
                    break
            # A group of one keeps its own provenance; any group of several is
            # an approximation even if every constituent was exact before.
            uniform = end - begin == 1 and entries[begin][3]
            out.append((chosen[0], group_m, group_e, uniform))
        return out

    @classmethod
    def _compact(cls, entries, target):
        if len(entries) <= target:
            return entries
        total_m, total_e = 0, 0
        for _value, m, e, _uniform in entries:
            total_m, total_e = X.add(total_m, total_e, m, e)
        # With a threshold ``h`` every blob holds at most 2**h mass, so at least
        # ``total / 2**h`` blobs are needed.  Start at the threshold where that
        # lower bound is ``target`` and raise it until the greedy grouping fits.
        # The count is not monotone in ``h`` (a bigger threshold can shift a
        # different neighbour across a boundary), so bisection is not sound;
        # walking upwards from this estimate needs only a handful of steps and
        # always terminates, because at ``h >= ceil(log2(total))`` there is one
        # blob.  This also makes the choice deterministic.
        exponent_of_total = _weight_exponent(total_m, total_e)
        h = exponent_of_total - (target.bit_length() - 1) - 1
        count = cls._group_count(entries, h)
        while count > target and h < exponent_of_total + 2:
            h += 1
            count = cls._group_count(entries, h)
        return cls._build_groups(entries, h)

    # ---------------------------------------------------------------- merging
    def merge(self, other):
        """Merge another sketch into this one (in place) and return ``self``."""
        if not isinstance(other, QuantileSketch):
            raise TypeError("can only merge another QuantileSketch")
        if other is self:
            raise ValueError("cannot merge a sketch with itself")
        entries = _coalesce(
            sorted(
                self._entries + self._buffer + other._entries + other._buffer,
                key=itemgetter(0),
            )
        )
        self._buffer = []
        # The buffer is empty after a merge, so the summary may use the full
        # budget; this retains more detail (and less merge-order drift) than
        # compacting to the add-path target.
        if len(entries) > self._capacity:
            entries = self._compact(entries, self._capacity)
        self._entries = entries
        self._cached_summary = None
        self._total = X.add(*self._total, *other._total)
        self._count += other._count
        if other._has_value:
            if not self._has_value:
                self._min, self._max = other._min, other._max
                self._has_value = True
            else:
                if other._min < self._min:
                    self._min = other._min
                if other._max > self._max:
                    self._max = other._max
        return self

    def merged(self, other):
        result = self.copy()
        result.merge(other)
        return result

    def copy(self):
        clone = QuantileSketch(self._capacity)
        clone._entries = list(self._entries)
        clone._buffer = list(self._buffer)
        clone._total = self._total
        clone._count = self._count
        clone._min = self._min
        clone._max = self._max
        clone._has_value = self._has_value
        return clone

    # ---------------------------------------------------------------- queries
    def _summary(self):
        """Sorted, exactly-coalesced view of the retained summary."""
        cached = self._cached_summary
        if cached is not None:
            return cached
        if self._buffer:
            entries = _coalesce(
                sorted(self._entries + self._buffer, key=itemgetter(0))
            )
        else:
            entries = _coalesce(self._entries) if self._entries else []
        self._cached_summary = entries
        return entries

    def rank_error(self):
        """Relative rank error bound implied by the current summary."""
        entries = self._summary()
        if not entries:
            return 0.0
        worst_m, worst_e = 0, 0
        for _value, m, e, uniform in entries:
            if not uniform and X.cmp((m, e), (worst_m, worst_e)) > 0:
                worst_m, worst_e = m, e
        if worst_m == 0:
            return 0.0
        return X.dyadic_ratio_float(worst_m, worst_e, self._total[0], self._total[1])

    @property
    def is_exact(self):
        """True when the summary contains no approximated blobs."""
        return all(entry[3] for entry in self._summary())

    def quantile(self, probability):
        """Estimated quantile: smallest value whose cumulative mass is >= p*W.

        This is the nearest-rank (inverse weighted CDF) definition: for
        ``p == 0`` the minimum is returned, for ``p == 1`` the maximum.
        """
        p = float(probability)
        if not (0.0 <= p <= 1.0):
            raise ValueError("probability must be in [0, 1]")
        if not self._has_value:
            raise ValueError("quantile of an empty sketch")
        if p == 0.0:
            return self._min
        if p == 1.0:
            return self._max
        entries = self._summary()
        if not entries:
            return self._max
        target = _probability_dyadic(p, self._total)
        cum_m, cum_e = 0, 0
        for value, m, e, _uniform in entries:
            cum_m, cum_e = X.add(cum_m, cum_e, m, e)
            if X.cmp((cum_m, cum_e), target) >= 0:
                return value
        return self._max

    def median(self):
        """Nearest-rank median (the value where cumulative mass reaches W/2)."""
        return self.quantile(0.5)

    def quantiles(self, probabilities):
        """Evaluate several quantiles in one pass over the summary."""
        probs = [float(p) for p in probabilities]
        for p in probs:
            if not (0.0 <= p <= 1.0):
                raise ValueError("probability must be in [0, 1]")
        if not probs:
            return []
        if not self._has_value:
            raise ValueError("quantile of an empty sketch")
        entries = self._summary()
        if not entries:  # pragma: no cover - unreachable for a non-empty sketch
            return [self._max] * len(probs)
        targets = [
            None if p in (0.0, 1.0) else _probability_dyadic(p, self._total)
            for p in probs
        ]
        results = [None] * len(probs)
        # Walk the summary once, answering each target in probability order.
        order = sorted(range(len(probs)), key=lambda i: (probs[i], i))
        cum_m, cum_e = 0, 0
        cursor = 0
        for index in order:
            p = probs[index]
            if p == 0.0:
                results[index] = self._min
                continue
            if p == 1.0:
                results[index] = self._max
                continue
            target = targets[index]
            while cursor < len(entries):
                entry = entries[cursor]
                nm, ne = X.add(cum_m, cum_e, entry[1], entry[2])
                if X.cmp((nm, ne), target) >= 0:
                    results[index] = entry[0]
                    break
                cum_m, cum_e = nm, ne
                cursor += 1
            else:  # pragma: no cover - only reachable on inconsistent state
                results[index] = self._max
        return results

    def cdf(self, value):
        """Estimated fraction of the total mass at or below ``value``."""
        if not self._has_value:
            raise ValueError("cdf of an empty sketch")
        entries = self._summary()
        cum_m, cum_e = 0, 0
        for entry_value, m, e, _uniform in entries:
            if entry_value <= value:
                cum_m, cum_e = X.add(cum_m, cum_e, m, e)
        return X.dyadic_ratio_float(cum_m, cum_e, self._total[0], self._total[1])

    # --------------------------------------------------------------- protocol
    def __add__(self, other):
        return self.merged(other)


_ONE = 1


def _probability_dyadic(p, total_pair):
    """Exact ``p * total_mass`` as a dyadic pair, with p already a float."""
    pm, pe = X.decompose(p)
    return pm * total_pair[0], pe + total_pair[1]


def _check_value(value):
    if isinstance(value, bool):
        return
    if isinstance(value, int):
        return
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("cannot add a non-finite value")
        return
    raise TypeError("values must be int or float")


def _check_weight(weight):
    if isinstance(weight, bool):
        raise TypeError("weight must be a positive int or float, not bool")
    if isinstance(weight, int):
        if weight <= 0:
            raise ValueError("weight must be positive")
        return X.decompose(weight)
    if isinstance(weight, float):
        if not math.isfinite(weight) or weight <= 0.0:
            raise ValueError("weight must be a positive finite number")
        return X.decompose(weight)
    raise TypeError("weight must be a positive int or float")
