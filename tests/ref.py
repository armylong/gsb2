"""Straightforward Python reference for chainopt (the slow baseline).

Implements the same specified algorithm as the C++ engine, in plain Python,
with no reuse across queries, so it can be audited line by line and serves as
the "re-compare every query" baseline.  Documented semantics:

* One DP layer per operation.  A label is (finish, cost, machine, option id,
  first option id, parent rank).
* Dominance.  A label is dropped when another label in the same prune group
  finishes no later and costs no more.  The prune group is the whole layer
  with unrestricted transitions (the previous machine is irrelevant because
  every machine may follow every machine with gap 0) and the current machine
  when explicit transitions apply (the gap depends on the machine pair).
* Ties at equal (finish, cost) keep the lexicographically smallest sequence
  of global option ids.  A layer is stored in lexicographic rank order, so a
  label's slot index equals its rank and `parent` can store the parent rank.
* Final answer: among labels finishing within the deadline, minimise cost,
  then finish, then lexicographic rank.
"""

from __future__ import annotations


def option_usable(machines, machine, duration):
    period, windows = machines[machine]
    if period == 0:
        if not windows:
            return True
        a, b = windows[0]
        return duration <= b - a
    if not windows:
        return False
    return duration <= max(b - a for a, b in windows)


def next_start(machines, machine, ready, duration):
    """First start >= ready that fits inside an availability window."""
    period, windows = machines[machine]
    if ready < 0:
        ready = 0
    if period == 0:
        if not windows:
            return ready
        a, b = windows[0]
        s = ready if ready > a else a
        return s if s + duration <= b else None
    if not windows:
        return None
    q, r = divmod(ready, period)
    for a, b in windows:
        x = r if r > a else a
        if x + duration <= b:
            return q * period + x
    for a, b in windows:
        if b - a >= duration:
            return (q + 1) * period + a
    return None


def gap_between(transitions, explicit, from_machine, to_machine):
    if not explicit:
        return 0
    best = None
    for f, t, g in transitions:
        if f == from_machine and t == to_machine and (best is None or g < best):
            best = g
    return best


def structural(machines, ops, transitions, explicit):
    """Start-independent feasibility; returns (op, reason) or None."""
    if not ops:
        return None
    usable = [[option_usable(machines, m, d) for (m, d, _c) in options]
              for options in ops]
    for i, row in enumerate(usable):
        if not any(row):
            return (i, "no_usable_option")
    reach = {m for (m, _d, _c), ok in zip(ops[0], usable[0]) if ok}
    if not reach:
        return (0, "no_usable_option")
    for i in range(1, len(ops)):
        nxt = set()
        for (m, _d, _c), ok in zip(ops[i], usable[i]):
            if not ok:
                continue
            for a in reach:
                if gap_between(transitions, explicit, a, m) is not None:
                    nxt.add(m)
        if not nxt:
            return (i, "dependency_conflict")
        reach = nxt
    return None


def _prune(cands, cap=None):
    """Sort by (finish, cost, parent rank, option) and keep improving costs."""
    cands.sort(key=lambda c: (c[0], c[1], c[5], c[3]))
    out = []
    best = None
    for c in cands:
        if best is None or c[1] < best:
            out.append(c)
            best = c[1]
            if cap is not None and len(out) > cap:
                return None
    return out


def _build_layer(cand_per_machine, explicit, cap):
    """cand_per_machine: machine -> list of labels (see module docstring).

    Label layout: [finish, cost, machine, option, first, parent_rank].
    Returns the ranked layer (list, slot == rank) or None on cap overflow.
    """
    layer = []
    if not explicit:
        merged = []
        for v in cand_per_machine.values():
            merged.extend(v)
        pruned = _prune(merged, cap)
        if pruned is None:
            return None
        layer = pruned
    else:
        for m in sorted(cand_per_machine):
            pruned = _prune(cand_per_machine[m], cap)
            if pruned is None:
                return None
            layer.extend(pruned)
    layer.sort(key=lambda c: (c[5], c[3]))
    return layer


def solve(machines, ops, transitions, explicit, start, deadline,
          keep_chain=False, label_cap=None):
    """Solve one query.  Returns a dict with the documented fields."""
    n = len(ops)
    if n == 0:
        return dict(status="empty_chain", reason="none", cost=0,
                    finish=start, first=-1, last=-1, conflict_op=-1, chain=[])
    conflict = structural(machines, ops, transitions, explicit)
    if conflict is not None:
        return dict(status="no_feasible_chain", reason=conflict[1], cost=-1,
                    finish=-1, first=-1, last=-1, conflict_op=conflict[0],
                    chain=[])

    offsets = []
    acc = 0
    for options in ops:
        offsets.append(acc)
        acc += len(options)

    layers = []  # needed for chain reconstruction only

    cand = {}
    for opt_id, (m, d, c) in enumerate(ops[0]):
        s = next_start(machines, m, start, d)
        if s is None:
            continue
        fin = s + d
        if fin > deadline:
            continue
        cand.setdefault(m, []).append([fin, c, m, opt_id, opt_id, -1])
    layer = _build_layer(cand, explicit, label_cap)
    if layer is None:
        return dict(status="resource_limit", reason="none", cost=-1,
                    finish=-1, first=-1, last=-1, conflict_op=-1, chain=[])
    if not layer:
        return dict(status="no_path_in_window", reason="deadline", cost=-1,
                    finish=-1, first=-1, last=-1, conflict_op=-1, chain=[])
    if keep_chain:
        layers.append(layer)

    for i in range(1, n):
        cand = {}
        off = offsets[i]
        for opt_id, (m, d, c) in enumerate(ops[i]):
            bucket = cand.setdefault(m, [])
            for rank, lab in enumerate(layer):
                gap = gap_between(transitions, explicit, lab[2], m)
                if gap is None:
                    continue
                s = next_start(machines, m, lab[0] + gap, d)
                if s is None:
                    continue
                fin = s + d
                if fin > deadline:
                    continue
                bucket.append([fin, lab[1] + c, m, off + opt_id, lab[4], rank])
        layer = _build_layer(cand, explicit, label_cap)
        if layer is None:
            return dict(status="resource_limit", reason="none", cost=-1,
                        finish=-1, first=-1, last=-1, conflict_op=-1, chain=[])
        if not layer:
            return dict(status="no_path_in_window", reason="deadline", cost=-1,
                        finish=-1, first=-1, last=-1, conflict_op=-1, chain=[])
        if keep_chain:
            layers.append(layer)

    best = None
    for rank, lab in enumerate(layer):
        key = (lab[1], lab[0], rank)
        if best is None or key < best[0]:
            best = (key, rank, lab)
    _key, rank, lab = best
    chain = []
    if keep_chain:
        cur = rank
        for k in range(n - 1, -1, -1):
            lab_k = layers[k][cur]
            chain.append(lab_k[3])
            if k > 0:
                cur = lab_k[5]
        chain.reverse()
    return dict(status="ok", reason="none", cost=lab[1], finish=lab[0],
                first=lab[4], last=lab[3], conflict_op=-1, chain=chain)


def batch(machines, ops, transitions, explicit, starts, deadlines):
    return [solve(machines, ops, transitions, explicit, s, d)
            for s, d in zip(starts, deadlines)]
