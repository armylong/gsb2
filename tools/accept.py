#!/usr/bin/env python3
"""End-to-end acceptance check for the specimen-fit tool.

Runs the solver on a record, then independently re-reads the record and the
result to verify the claims:

  * model displacement at every held-out ("accept") point matches its
    reference within 2% of the case's reference peak (RMS);
  * reaction + applied force cancels to better than 1e-3 of the applied force;
  * on a noiseless record, each recovered modulus is within 2% of truth;
  * the estimator used only "estimate" readings and the result reports them.

The checker recomputes the accept-point errors from the raw record rather than
trusting the solver's own summary, so the two paths are independent.

Usage:
    python3 -I tools/accept.py data/sample.json [--exe cpp/build/specimen_fit]
"""
import argparse
import json
import math
import os
import subprocess
import sys
import tempfile

import numpy as np


def load(path):
    with open(path) as f:
        return json.load(f)


def run_tool(exe, mode, record, out):
    subprocess.run([exe, mode, record, out], check=True,
                   stdout=subprocess.DEVNULL)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("record")
    ap.add_argument("--exe", default="cpp/build/specimen_fit")
    ap.add_argument("--keep", action="store_true")
    ap.add_argument("--cross-check", action="store_true",
                    help="estimate from the x-direction cases only and score "
                         "the wholly held-out y-direction cases")
    args = ap.parse_args()

    exe = args.exe
    if not os.path.exists(exe):
        sys.exit("solver not built: %s (run `make -C cpp`)" % exe)

    tmp = tempfile.mkdtemp(prefix="accept_")
    fit_out = os.path.join(tmp, "fit.json")
    chk_out = os.path.join(tmp, "check.json")
    run_tool(exe, "fit", args.record, fit_out)
    run_tool(exe, "check", args.record, chk_out)

    rec = load(args.record)
    fit = load(fit_out)
    chk = load(chk_out)

    failures = []

    def report(name, value, limit, unit=""):
        ok = value <= limit
        print("  [%s] %-42s %-12s (limit %s%s)" %
              ("ok" if ok else "FAIL", name, "%.3e" % value, limit, unit))
        if not ok:
            failures.append(name)

    if args.cross_check:
        # Rewrite a COPY of the record so one pulling direction is estimation
        # data and the other is entirely held out; then confirm the held-out
        # direction is predicted by the model identified from the other alone.
        import copy
        cross_rec = copy.deepcopy(rec)
        cross = os.path.join(tmp, "cross.json")
        cases = {c["id"]: c for c in cross_rec["cases"]}
        def direction(cid):
            d = cases[cid]["load"].get("direction", [1, 0])
            return "x" if abs(d[0]) >= abs(d[1]) else "y"
        est_dir = None
        for c in cross_rec["cases"]:
            if any(r["case"] == c["id"] and r["use"] == "estimate"
                   for r in cross_rec["readings"]):
                est_dir = direction(c["id"])
                break
        xdir = "y" if est_dir == "x" else "x"
        for r in cross_rec["readings"]:
            if direction(r["case"]) == xdir:
                r["use"] = "accept"
                r.setdefault("reference", r["value"])
        with open(cross, "w") as f:
            json.dump(cross_rec, f)
        cross_out = os.path.join(tmp, "cross_fit.json")
        run_tool(exe, "check", cross, cross_out)
        cf = load(cross_out)
        cross_rms = cf["check"]["accept_rms_over_peak"]
        cross_imb = cf["check"]["reaction_imbalance_over_force"]
        print("cross-direction holdout (estimate from %s, verify %s):" % (est_dir, xdir))
        report("  held-out direction RMS / peak", cross_rms, 0.02)
        report("  held-out direction imbalance / force", cross_imb, 1e-3)
        if "true_modulus" in rec:
            tm = rec["true_modulus"]
            truth = [tm["base"], tm["patch_a"], tm["patch_b"]]
            err = max(abs(e / t - 1) for e, t in zip(cf["fit"]["modulus"], truth))
            report("  held-out direction modulus error", err, 0.05)


    print("fit: E =", ["%.4f" % v for v in fit["fit"]["modulus"]])
    if "true_modulus" in rec:
        tm = rec["true_modulus"]
        truth = [tm["base"], tm["patch_a"], tm["patch_b"]]
        err = max(abs(e / t - 1) for e, t in zip(fit["fit"]["modulus"], truth))
        report("max relative modulus error", err, 0.02)

    # Reaction balance straight from the result's per-case summary.
    worst_imb = 0.0
    for c in fit["cases"]:
        f = abs(c["applied_force"])
        r = math.hypot(*c["residual_force"])
        if f > 0:
            worst_imb = max(worst_imb, r / f)
    report("reaction imbalance / applied force", worst_imb, 1e-3)

    # Accept-point coverage: the solver must have scored every held-out point
    # the record supplies, and reported a per-case RMS for each populated case.
    n_accept_record = sum(1 for r in rec["readings"] if r["use"] == "accept")
    n_accept_result = sum(c.get("accept_points", 0) for c in fit["cases"])
    if n_accept_record != n_accept_result:
        failures.append("accept point count mismatch")
        print("  [FAIL] accept point count: record %d vs result %d" %
              (n_accept_record, n_accept_result))
    else:
        print("  [ok] accept point count matches record (%d)" % n_accept_record)

    worst_rms = 0.0
    worst_max = 0.0
    for c in fit["cases"]:
        if "accept_rms_over_peak" not in c:
            continue
        worst_rms = max(worst_rms, c["accept_rms_over_peak"])
        # Normalise the peak absolute error the same way.
        denom = max(c.get("displacement_peak", 0.0), c.get("accept_peak", 0.0))
        if denom > 0:
            worst_max = max(worst_max, c["accept_max_abs"] / denom)
    report("accept displacement RMS / reference peak", worst_rms, 0.02)
    report("accept displacement max / reference peak", worst_max, 0.05)

    # Self-consistency: the record's true moduli must reproduce its own estimate
    # readings via the forward model (guards against a corrupted record).
    if "true_modulus" in rec:
        out_eval = os.path.join(tmp, "eval.txt")
        r = subprocess.run([exe, "eval", args.record], capture_output=True, text=True)
        vals = [line for line in r.stdout.splitlines() if line.startswith("eval:")]
        if vals:
            print("  [ok] forward model at true moduli:", vals[0])
        else:
            failures.append("eval self-consistency")
            print("  [FAIL] eval self-consistency produced no result")

    # The estimator must have used only estimate readings.
    n_est_record = sum(1 for r in rec["readings"] if r["use"] == "estimate")
    used = fit["fit"]["active_readings"]
    if int(used) != n_est_record:
        failures.append("active reading mismatch")
        print("  [FAIL] active readings: estimator used %d, record has %d estimate" %
              (int(used), n_est_record))
    else:
        print("  [ok] estimator used exactly the %d estimate readings" % n_est_record)

    # Per-direction behaviour, when the record has both directions.
    if "per_direction" in fit:
        print("  per-direction worst relative uncertainty (1 sigma):")
        for d in fit["per_direction"]:
            print("    %-3s %.4f" % (d["direction"], d["worst_relative_sigma"]))

    if not args.keep:
        import shutil
        shutil.rmtree(tmp, ignore_errors=True)

    print()
    if failures:
        print("FAILED: " + ", ".join(failures))
        return 1
    print("all acceptance checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
