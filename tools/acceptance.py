#!/usr/bin/env python3
"""Acceptance harness for the unilateral-contact beam solver.

Runs the compiled CLI over the bundled cases, re-derives the reference with an
independent Python flexibility solver (reference/reference.py), and checks the
requirements from the task statement:

  R1  linear-elastic beam, per-segment stiffness, movable one-sided supports;
      outputs displacement, moment and per-support reaction.
  R2  supports can only push: separated sections have a positive gap and zero
      reaction, contact does not cross the surface.
  R3  approaching a critical support height from either side gives matching
      forces and displacements; relocating the mesh does not shift the contact
      zone wholesale.
  R4  independent references for no contact, fixed contact and a reaction
      switch; every reported success satisfies global force/moment balance and
      local reaction checks.
  R5  for the prescribed input with two contact-critical crossings, refining
      the mesh gives probe displacement relative error < 0.5% and total reaction
      error < 0.1% of the total load.

Exit status is non-zero if any check fails.
"""
import json
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "reference"))
import reference  # noqa: E402

CLI = os.path.join(ROOT, "beam_solver")
failures = 0
checks = 0


def report(ok, label, detail=""):
    global failures, checks
    checks += 1
    status = "PASS" if ok else "FAIL"
    if not ok:
        failures += 1
    print(f"[{status}] {label}" + (f"  ({detail})" if detail else ""))


def run_cli(case_path, mesh=None):
    cmd = [CLI, "solve", case_path]
    if mesh is not None:
        cmd += ["--mesh", repr(mesh)]
    with tempfile.NamedTemporaryFile(suffix=".json", delete=False) as tf:
        out = tf.name
    try:
        proc = subprocess.run(cmd + ["--out", out], capture_output=True, text=True)
        if proc.returncode != 0:
            return None, proc.stderr.strip()
        with open(out) as f:
            return json.load(f), ""
    finally:
        os.unlink(out)


def load_case(name):
    with open(os.path.join(ROOT, "cases", name)) as f:
        text = f.read()
    return text, json.loads(text)


def solve_case(pb, mesh):
    # Persist the (possibly rescaled) problem for the CLI.
    fd, path = tempfile.mkstemp(suffix=".json")
    with os.fdopen(fd, "w") as f:
        json.dump(pb, f)
    try:
        return run_cli(path, mesh)
    finally:
        os.unlink(path)


def check_success_contract(sol, pb, label):
    report(sol is not None and sol.get("ok"), f"{label}: returns success")
    if not sol or not sol.get("ok"):
        return
    checks_all = all(c["passed"] for c in sol["checks"])
    report(checks_all, f"{label}: solver self-checks pass")
    load = sol["total_applied_load"]
    total = sol["total_reaction"]
    report(abs(total + load) <= 1e-6 * max(1.0, abs(load)),
           f"{label}: force balance", f"reaction={total:.9g} load={load:.9g}")


def test_regime(name, expect):
    _, pb = load_case(name)
    sol, err = solve_case(pb, None)
    if not sol:
        report(False, f"{name}: CLI ran", err)
        return
    check_success_contract(sol, pb, name)
    ref = reference.solve(pb)
    # Probe displacement and moment.
    max_dv = 0.0
    max_dM = 0.0
    for a, b in zip(sol["probes"], ref["probes"]):
        scale = max(abs(b["v"]), 1e-12)
        max_dv = max(max_dv, abs(a["v"] - b["v"]) / scale)
        max_dM = max(max_dM, abs(a["M"] - b["M"]))
    report(max_dv < 1e-4, f"{name}: probe displacement matches reference", f"rel={max_dv:.2e}")
    report(max_dM < 1e-2, f"{name}: probe moment matches reference", f"abs={max_dM:.2e}")
    # Reaction matches reference.
    max_dr = 0.0
    load = max(1.0, abs(sol["total_applied_load"]))
    for a, b in zip(sol["supports"], ref["supports"]):
        max_dr = max(max_dr, abs(a["reaction"] - b["reaction"]))
    report(max_dr < 1e-4 * load, f"{name}: support reactions match reference",
           f"abs={max_dr:.2e}")
    # Regime-specific expectations.
    if expect == "no_contact":
        report(all(abs(s["reaction"]) < 1e-9 for s in sol["supports"]),
               f"{name}: no support carries load")
        report(all(s["max_open_gap"] > 0 for s in sol["supports"]),
               f"{name}: separated supports report an open gap")
    elif expect == "fixed_contact":
        report(all(s["active_fraction"] > 0.999 for s in sol["supports"]),
               f"{name}: every support is fully in contact")
        report(all(s["reaction"] > 0 for s in sol["supports"]),
               f"{name}: contact supports carry positive load")
        report(all(s["penetration"] <= 1e-9 for s in sol["supports"]),
               f"{name}: no surface penetration")
    elif expect == "switch":
        report(sol["supports"][0]["reaction"] > 0,
               f"{name}: reaction switch support carries load")


def test_two_sided_approach():
    """An elastic support is driven into the beam and then withdrawn across the
    height at which it first carries load. The force and displacement measured
    just below and just above that height must agree (continuity of the
    reaction switch), approached from both sides with a tiny step."""
    _, pb = load_case("switching.json")
    free = json.loads(json.dumps(pb))
    free["supports"] = []
    fsol, _ = solve_case(free, None)
    vcrit = next(p["v"] for p in fsol["probes"] if p["name"] == "lift_station")

    def at_height(h):
        q = json.loads(json.dumps(pb))
        q["supports"][0]["h"] = h
        sol, err = solve_case(q, None)
        return sol, err

    # Below the critical height the surface is above the free deflection and
    # pushes; just above it the support separates.
    eps = 1e-7
    below, e1 = at_height(vcrit + eps)   # surface above -> contact
    above, e2 = at_height(vcrit - eps)   # surface below -> separated
    if not (below and above and below.get("ok") and above.get("ok")):
        report(False, "two-sided: both sides solve", f"{e1} {e2}")
        return
    r_below = below["supports"][0]["reaction"]
    r_above = above["supports"][0]["reaction"]
    report(r_below > 0, "two-sided: approaching from above engages the support",
           f"R={r_below:.3e}")
    report(r_above == 0, "two-sided: approaching from below leaves it separated",
           f"R={r_above:.3e}")
    dv = abs(below["probes"][0]["v"] - above["probes"][0]["v"])
    scale = max(abs(below["probes"][0]["v"]), 1e-12)
    report(dv / scale < 1e-4, "two-sided: displacement is continuous at the switch",
           f"rel={dv/scale:.2e}")
    # The force must tend to zero as the support is withdrawn: halving the
    # penetration should roughly halve the reaction.
    half, _ = at_height(vcrit + 0.5 * eps)
    if half and half.get("ok"):
        report(abs(half["supports"][0]["reaction"] - 0.5 * r_below) < 0.05 * r_below,
               "two-sided: reaction scales linearly with penetration near onset",
               f"{half['supports'][0]['reaction']:.3e} vs {0.5*r_below:.3e}")

def test_mesh_relocation():
    # Re-run the two-crossing case on meshes that are not multiples of each
    # other; the active contact fraction and reactions must not shift wholesale.
    _, pb = load_case("two_crossings.json")
    a, _ = solve_case(pb, 0.0043)
    b, _ = solve_case(pb, 0.0061)
    if not (a and b and a.get("ok") and b.get("ok")):
        report(False, "relocation: both meshes solve")
        return
    for pa, pb_ in zip(a["probes"], b["probes"]):
        rel = abs(pa["v"] - pb_["v"]) / max(abs(pa["v"]), 1e-12)
        report(rel < 5e-3, f"relocation: probe {pa['name']} stable under mesh change",
               f"rel={rel:.2e}")
    for sa, sb in zip(a["supports"], b["supports"]):
        report(abs(sa["active_fraction"] - sb["active_fraction"]) < 0.05,
               f"relocation: support {sa['index']} contact fraction stable",
               f"{sa['active_fraction']:.3f} vs {sb['active_fraction']:.3f}")


def test_two_crossings_convergence():
    """R5: the prescribed two-crossing input is solved on a sequence of meshes.
    Refining the mesh must bring probe displacements within 0.5% of the
    converged field and the summed support reaction within 0.1% of the total
    load."""
    _, pb = load_case("two_crossings.json")
    total_load = 516.0  # abs sum of the prescribed loads
    fine, _ = solve_case(pb, 0.0005)
    if not (fine and fine.get("ok")):
        report(False, "two-crossings: fine reference solves")
        return
    # Both supports must actually be engaged under this input: two distinct
    # contact regions, one of them at a partial (edge) contact -- the two
    # critical crossings.
    engaged = [s for s in fine["supports"] if s["reaction"] > 1e-6]
    report(len(engaged) == 2, "two-crossings: two contact regions are loaded",
           f"engaged={len(engaged)}")

    print("      mesh     max|dv|/|v|     support-sum err / total load")
    refined_ok = False
    last_reported = None
    for mesh in (0.08, 0.04, 0.02, 0.01, 0.005, 0.0025):
        sol, err = solve_case(pb, mesh)
        if not sol or not sol.get("ok"):
            report(False, f"two-crossings: mesh {mesh} solves", err)
            continue
        max_rel = max(abs(a["v"] - b["v"]) / max(abs(b["v"]), 1e-12)
                      for a, b in zip(sol["probes"], fine["probes"]))
        sum_sup = sum(s["reaction"] for s in sol["supports"])
        sum_ref = sum(s["reaction"] for s in fine["supports"])
        d_sum = abs(sum_sup - sum_ref) / total_load
        print(f"      {mesh:<8g} {max_rel:<15.4e} {d_sum:.4e}")
        last_reported = (mesh, max_rel, d_sum)
        if mesh <= 0.02 and max_rel < 5e-3 and d_sum < 1e-3:
            refined_ok = True
    report(refined_ok, "two-crossings: refined mesh meets 0.5% displacement / 0.1% load targets",
           f"last mesh={last_reported[0]:g} dv={last_reported[1]:.2e} dR={last_reported[2]:.2e}")

    # Cross-check the converged result against the independent reference.
    ref = reference.solve(pb, mesh=0.0005)
    max_dv = max(abs(a["v"] - b["v"]) / max(abs(b["v"]), 1e-12)
                 for a, b in zip(fine["probes"], ref["probes"]))
    report(max_dv < 1e-4, "two-crossings: converged result matches independent reference",
           f"rel={max_dv:.2e}")


def main():
    if not os.path.exists(CLI):
        print(f"error: {CLI} not found; build with `make beam_solver` first")
        return 2
    print("== reference regimes ==")
    test_regime("no_contact.json", "no_contact")
    test_regime("fixed_contact.json", "fixed_contact")
    test_regime("switching.json", "switch")
    print("== continuity and relocation ==")
    test_two_sided_approach()
    test_mesh_relocation()
    print("== two contact-critical crossings ==")
    test_two_crossings_convergence()
    print()
    print(f"{checks} checks, {failures} failures")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
