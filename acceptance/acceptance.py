"""Correctness / determinism acceptance checks beyond the benchmark.

Produces ``acceptance/results/acceptance.json`` with:

* the exact reference cross-check on a reduced problem (every query answered
  by both implementations and compared field by field),
* batch-vs-single equivalence, thread-count independence and query-order
  invariance on the reduced problem,
* a resource-limit case, an explicit dependency conflict and an empty work
  order, each with the expected status/reason,
* a 192 MB peak-RSS check on the full 300k x 2,000 workload.
"""

from __future__ import annotations

import json
import os
import resource
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "python"))
sys.path.insert(0, os.path.join(ROOT, "tools"))
sys.path.insert(0, os.path.join(ROOT, "tests"))

import ref  # noqa: E402
from chainopt import (  # noqa: E402
    CO_NO_FEASIBLE_CHAIN,
    CO_NO_PATH_IN_WINDOW,
    CO_OK,
    CO_REASON_DEPENDENCY_CONFLICT,
    Machine,
    Option,
    ProblemBuilder,
    Solver,
    Transition,
)
import workload  # noqa: E402
from bench import parse_blob_for_ref  # noqa: E402


def reduced_problem(seed=2026, ops=2000, machines=6, queries=120,
                    tradeoff=False):
    """Small enough for the pure-Python reference, same shape as acceptance.

    ``tradeoff=False`` mirrors the acceptance workload (a fixed pass time per
    operation, machines differing in availability and rate).  ``tradeoff=True``
    adds speed classes, so the faster machine is shorter *and* pricier and the
    Pareto frontier is genuinely wide.
    """
    import random
    rng = random.Random(seed)
    b = ProblemBuilder()
    # Two shift phases per machine class, as in the acceptance workload.
    phases = [(m % 2) * 5 for m in range(machines)]
    ids = [b.add_machine(period=workload.DAY,
                         intervals=[(ph, ph + 400), (ph + 440, ph + 860),
                                    (ph + 900, ph + 1320)])
           for ph in phases]
    speeds = [1.0, 0.8, 0.65] if tradeoff else [1.0] * machines
    rates = [3, 4, 5, 6, 3, 4, 5, 6, 3, 4]
    for _ in range(ops):
        d = rng.randint(20, 60)
        chosen = rng.sample(range(machines), 3)
        opts = []
        for m in chosen:
            dur = max(5, int(round(d * speeds[m % len(speeds)])))
            opts.append(Option(ids[m], dur, rates[m % len(rates)] * dur))
        b.add_op(opts)
    blob = b.to_bytes()
    span = Solver(blob).earliest_finish
    starts, deadlines = workload.make_queries(
        seed=seed, queries=queries, span=span, tight_min=1.0, tight_max=1.15,
        infeasible_every=10)
    return blob, starts, deadlines


def reference_cross_check(tradeoff=False, **problem_kw):
    blob, starts, deadlines = reduced_problem(tradeoff=tradeoff, **problem_kw)
    solver = Solver(blob, threads=4)
    got = solver.query_batch(starts, deadlines)
    mach, ops, trans, flag = parse_blob_for_ref(blob)
    mismatches = []
    t0 = time.perf_counter()
    for i, (s, d) in enumerate(zip(starts, deadlines)):
        want = ref.solve(mach, ops, trans, flag, s, d)
        g = got[i]
        if want["status"] == "ok":
            same = (g.status == CO_OK and g.cost == want["cost"]
                    and g.finish == want["finish"])
        elif want["status"] == "empty_chain":
            same = g.empty
        elif want["status"] == "no_feasible_chain":
            same = g.status == CO_NO_FEASIBLE_CHAIN
        else:
            same = g.status == CO_NO_PATH_IN_WINDOW
        if not same:
            mismatches.append({"query": i, "start": s, "deadline": d,
                               "engine": g.as_dict(), "reference": want})
    ref_seconds = time.perf_counter() - t0
    return {
        "queries": len(starts),
        "ops": len(ops),
        "mismatches": len(mismatches),
        "details": mismatches[:3],
        "reference_seconds": round(ref_seconds, 3),
        "pass": not mismatches,
    }


def determinism_checks():
    blob, starts, deadlines = reduced_problem(seed=77, ops=800, queries=200)
    base = Solver(blob, threads=1).query_batch(starts, deadlines)

    single_bad = 0
    for s, d, want in zip(starts[:60], deadlines[:60], base[:60]):
        if Solver(blob, threads=1).query(s, d) != want:
            single_bad += 1

    thread_bad = 0
    for threads in (2, 3, 8):
        if Solver(blob, threads=threads).query_batch(starts, deadlines) != base:
            thread_bad += 1

    order_bad = 0
    order = list(range(len(starts)))[::-1]
    rev = Solver(blob, threads=3).query_batch([starts[i] for i in order],
                                              [deadlines[i] for i in order])
    for slot, i in enumerate(order):
        if rev[slot] != base[i]:
            order_bad += 1

    repeat_bad = 0
    solver = Solver(blob, threads=4)
    first = solver.query_batch(starts, deadlines)
    for _ in range(3):
        if solver.query_batch(starts, deadlines) != first:
            repeat_bad += 1

    return {
        "batch_vs_single_mismatches": single_bad,
        "thread_count_mismatches": thread_bad,
        "query_order_mismatches": order_bad,
        "repeat_mismatches": repeat_bad,
        "pass": single_bad == 0 and thread_bad == 0 and order_bad == 0
                and repeat_bad == 0,
    }


def edge_case_checks():
    out = {}

    # Empty work order.
    b = ProblemBuilder()
    b.add_machine()
    s = Solver(b.to_bytes())
    r = s.query(10, 10)
    out["empty_chain"] = {"status": r.status_name, "cost": r.cost,
                          "finish": r.finish, "pass": r.empty and r.cost == 0}

    # Dependency conflict between two operations.
    b = ProblemBuilder()
    b.add_machine()
    b.add_machine()
    b.add_op([Option(0, 5, 1)])
    b.add_op([Option(1, 5, 1)])
    b.transitions = [Transition(1, 0, 0)]
    b.transitions_explicit = True
    s = Solver(b.to_bytes())
    r = s.query(0, 100)
    out["dependency_conflict"] = {
        "status": r.status_name, "reason": r.reason_name,
        "conflict_op": r.conflict_op,
        "pass": (r.status == CO_NO_FEASIBLE_CHAIN
                 and r.reason == CO_REASON_DEPENDENCY_CONFLICT
                 and r.conflict_op == 1),
    }

    # Machine unavailable for the whole horizon.
    b = ProblemBuilder()
    b.add_machine(period=60, intervals=[])
    b.add_op([Option(0, 5, 1)])
    s = Solver(b.to_bytes())
    r = s.query(0, 100)
    out["no_usable_option"] = {
        "status": r.status_name, "reason": r.reason_name,
        "conflict_op": r.conflict_op,
        "pass": r.status == CO_NO_FEASIBLE_CHAIN and r.conflict_op == 0,
    }

    # Resource limit: a frontier above the label cap.
    b = ProblemBuilder()
    b.add_machine()
    b.add_op([Option(0, 1 + i, 4000 - i) for i in range(2000)])
    s = Solver(b.to_bytes(), memory_budget=50_000)
    r = s.query(0, 1_000_000)
    out["resource_limit"] = {"status": r.status_name,
                             "pass": r.status_name == "resource_limit"}

    # Deadline edge: an operation that ends exactly at a window boundary.
    b = ProblemBuilder()
    b.machines = [Machine(0, [(0, 50)])]
    b.add_op([Option(0, 10, 1)])
    s = Solver(b.to_bytes())
    ok = s.query(40, 100)
    bad = s.query(41, 100)
    out["window_edge"] = {
        "ok_status": ok.status_name, "ok_finish": ok.finish,
        "bad_status": bad.status_name,
        "pass": ok.ok and ok.finish == 50 and bad.status == CO_NO_PATH_IN_WINDOW,
    }

    out["pass"] = all(v["pass"] for k, v in out.items() if k != "pass")
    return out


def memory_check():
    """Run the peak-RSS measurement in a fresh subprocess.

    Measuring in-process would include the harness's own allocations (the
    reference cross-check keeps whole Python problem graphs alive), which
    makes the absolute peak misleading.  The subprocess starts from a clean
    interpreter and does only what an application would: build, warm up,
    answer.
    """
    import subprocess

    script = os.path.join(HERE, "memcheck.py")
    env = dict(os.environ)
    env["PYTHONPATH"] = os.pathsep.join(
        [os.path.join(ROOT, "python"), os.path.join(ROOT, "tools")]
        + [p for p in env.get("PYTHONPATH", "").split(os.pathsep) if p])
    out = subprocess.run([sys.executable, "-I", script], env=env,
                         capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


def pareto_stress():
    """A wide Pareto frontier where the cheapest machine is slow and scarce.

    Two machine classes with staggered shift windows: the cheap class is
    always available for fewer minutes, the dear class has a longer window.
    At 20k operations the frontier reaches a few hundred labels, so this
    exercises the pruning path that a tie-heavy workload does not.  (At 100k
    the frontier passes a thousand labels; chain reconstruction then reports
    `resource_limit` because the per-layer history no longer fits the default
    budget, which is verified separately in the edge cases.)
    Chains produced here are replayed from the blob and their cost/finish
    recomputed independently.
    """
    import random
    import struct
    from chainopt import pack_problem

    cheap = [(0, 420), (470, 890), (940, 1390)]
    dear = [(5, 430), (480, 900), (950, 1400)]
    machines = [(workload.DAY, cheap if m % 2 == 0 else dear) for m in range(10)]
    rng = random.Random(9)
    rows = []
    for _ in range(20000):
        d = rng.randint(20, 60)
        chosen = rng.sample(range(10), 3)
        rows.append([(m, d, (3 if m % 2 == 0 else 4) * d) for m in chosen])
    blob = pack_problem(machines, rows)

    solver = Solver(blob, threads=4)
    span = solver.earliest_finish
    starts = [0, 300, 900, 1200]
    deadlines = [s + span + 2 * workload.DAY for s in starts]
    t0 = time.perf_counter()
    results, stats = solver.query_batch(starts, deadlines, stats=True)
    elapsed = time.perf_counter() - t0

    # Replay every returned chain from the raw blob.
    parsed = _parse_for_replay(blob)
    bad = 0
    for s, d, r in zip(starts, deadlines, results):
        if not r.ok:
            continue
        chain = solver.explain(s, d)
        cost, finish = _replay(parsed, chain, s)
        if cost != r.cost or finish != r.finish or finish > d:
            bad += 1

    return {
        "ops": 20000,
        "queries": len(starts),
        "max_frontier": stats.max_frontier,
        "layers": stats.layers,
        "elapsed_seconds": round(elapsed, 2),
        "replay_mismatches": bad,
        "pass": bad == 0 and stats.max_frontier > 100,
    }


def _parse_for_replay(blob):
    import struct

    off = 24
    (nm,) = struct.unpack_from("<I", blob, off)
    off += 4
    machines = []
    for _ in range(nm):
        period = struct.unpack_from("<q", blob, off)[0]
        nw = struct.unpack_from("<I", blob, off + 8)[0]
        off += 12
        wins = []
        for _ in range(nw):
            a, b = struct.unpack_from("<qq", blob, off)
            off += 16
            wins.append((a, b))
        machines.append((period, wins))
    (nops,) = struct.unpack_from("<I", blob, off)
    off += 4
    ops = []
    for _ in range(nops):
        (no,) = struct.unpack_from("<I", blob, off)
        off += 4
        row = []
        for _ in range(no):
            m, d, c = struct.unpack_from("<IIq", blob, off)
            off += 16
            row.append((m, d, c))
        ops.append(row)
    return machines, ops


def _replay(parsed, chain, start):
    machines, ops = parsed
    offsets = []
    acc = 0
    for row in ops:
        offsets.append(acc)
        acc += len(row)
    t = start
    total = 0
    for k, oid in enumerate(chain):
        m, dur, cost = ops[k][oid - offsets[k]]
        period, wins = machines[m]
        q, r = divmod(t, period)
        nxt = None
        for a, b in wins:
            x = max(r, a)
            if x + dur <= b:
                nxt = q * period + x
                break
        if nxt is None:
            for a, b in wins:
                if b - a >= dur:
                    nxt = (q + 1) * period + a
                    break
        if nxt is None:
            return -1, -1
        t = nxt + dur
        total += cost
    return total, t


def peak_rss_mb() -> float:
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (1024.0 * 1024.0)


def main() -> int:
    tie_check = reference_cross_check(tradeoff=False)
    trade_check = reference_cross_check(seed=31, ops=600, machines=6,
                                        queries=80, tradeoff=True)
    result = {
        "schema": 1,
        "reference_cross_check": tie_check,
        "reference_cross_check_tradeoff": trade_check,
        "determinism": determinism_checks(),
        "edge_cases": edge_case_checks(),
        "pareto_stress": pareto_stress(),
        "memory": memory_check(),
    }
    result["pass"] = (result["reference_cross_check"]["pass"]
                      and result["reference_cross_check_tradeoff"]["pass"]
                      and result["determinism"]["pass"]
                      and result["edge_cases"]["pass"]
                      and result["pareto_stress"]["pass"]
                      and result["memory"]["pass"])
    out_dir = os.path.join(HERE, "results")
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(out_dir, "acceptance.json"), "w") as fh:
        json.dump(result, fh, indent=2)
        fh.write("\n")
    print(json.dumps(result, indent=2))
    return 0 if result["pass"] else 1


if __name__ == "__main__":
    sys.exit(main())
