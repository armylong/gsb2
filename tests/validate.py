#!/usr/bin/env python3
"""End-to-end verification for membrane-solver (stdlib only).

Checks, mapped to the task requirements:
  0. build (if needed) + `membrane-solver selftest` (C++ invariants)
  1. Navier double-sine analytic reference on a uniform window (req. 3 anchor)
  2. reciprocity H(p,q)==H(q,p) and exact phase/amplitude scaling, exercised
     through the per-frequency `sweep.entries` schema (req. 4)
  3. two symmetric coupled windows with two nearby peaks + valley and two
     loading directions; every probe vs a finer-grid reference <= 0.5%, with
     the same-frequency reference field max as scale for near-zero readings
     (req. 3); plus peak/valley, phase-reversal and mirror-symmetry checks
  4. independent finite-difference reference executable cross-check (reported)
  5. six windows x 60 freqs x 2 loads x 800 probes batch: exact row counts
     and peak RSS <= 512 MiB (req. 5)
  6. unsolvable frequencies are marked and later frequencies still run,
     including a mixed batch with one bad per-frequency load (req. 5)

Writes reports/validation_report.json and reports/validation_summary.md.
Exit code is 0 only when every hard check passes.
"""
from __future__ import annotations

import csv
import json
import math
import os
import platform
import shutil
import subprocess
import sys
import time
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BUILD = Path(os.environ.get("MEMBRANE_BUILD_DIR", str(ROOT / "build")))
BIN = BUILD / "membrane-solver"
REF_BIN = BUILD / "membrane-ref"
EX = ROOT / "examples"
REP = ROOT / "reports"
ART = REP / "artifacts"
GEN = REP / "generated"
LOGD = REP / "logs"
for d in (REP, ART, GEN, LOGD):
    d.mkdir(parents=True, exist_ok=True)

HARD_CHECKS: list[dict] = []
SOFT_CHECKS: list[dict] = []
METRICS: dict = {}


def record(name: str, ok: bool, detail: str = "", hard: bool = True, **extra):
    item = {"name": name, "ok": bool(ok), "detail": detail, **extra}
    (HARD_CHECKS if hard else SOFT_CHECKS).append(item)
    print(f"  [{'PASS' if ok else 'FAIL'}] {name}" + (f" -- {detail}" if detail else ""))
    return ok


def run_cmd(cmd, log_name: str | None = None, timeout: int = 900, cwd: Path | None = None):
    t0 = time.time()
    p = subprocess.run(cmd, cwd=str(cwd or ROOT), capture_output=True, text=True,
                       timeout=timeout)
    dt = time.time() - t0
    if log_name:
        (LOGD / f"{log_name}.stdout.log").write_text(p.stdout)
        (LOGD / f"{log_name}.stderr.log").write_text(p.stderr)
    return p, dt


def write_json(path: Path, obj):
    path.write_text(json.dumps(obj, indent=2, ensure_ascii=False) + "\n")


# ---------------------------------------------------------------------------
# CSV / metric helpers
# ---------------------------------------------------------------------------
def load_results_csv(path: Path) -> dict:
    out = {}
    with path.open(newline="") as fh:
        for r in csv.DictReader(fh):
            key = (float(r["freq_hz"]), r["case_id"], r["probe_id"])
            out[key] = complex(float(r["re"]), float(r["im"]))
    return out


def load_field_max(path: Path, column: str = "max_dof_amp") -> dict:
    out = {}
    with path.open(newline="") as fh:
        for r in csv.DictReader(fh):
            out[(float(r["freq_hz"]), r["case_id"])] = float(r[column])
    return out


def compare_to_reference(prod_csv: Path, ref_csv: Path, ref_field_max: Path,
                        gate: float = 0.005, max_column: str = "max_dof_amp"):
    """Return worst normalized complex error and per-(freq,case) maxima.

    Scale for every reading is the reference's maximum DOF displacement at
    the same frequency and load case (the clause's scale for near-zero
    readings); using it for all points is the strict form of the requirement.
    """
    prod = load_results_csv(prod_csv)
    ref = load_results_csv(ref_csv)
    scale = load_field_max(ref_field_max, column=max_column)
    keys = sorted(set(prod) & set(ref))
    worst = 0.0
    worst_key = None
    per_fc = {}
    for k in keys:
        f, c, p = k
        s = scale.get((f, c), 0.0)
        if not (s > 0):
            s = max((abs(v) for (ff, cc, _pp), v in ref.items() if ff == f and cc == c),
                    default=0.0)
        e = abs(prod[k] - ref[k]) / max(s, 1e-300)
        if e > worst:
            worst, worst_key = e, k
        cur = per_fc.get((f, c))
        if cur is None or e > cur[0]:
            per_fc[(f, c)] = (e, p, s)
    return {
        "n_points": len(keys),
        "worst_norm_error": worst,
        "worst_key": list(worst_key) if worst_key else None,
        "gate": gate,
        "passed": worst <= gate,
        "per_fc": {f"{f}|{c}": {"max_err": e, "probe": p, "scale": s}
                   for (f, c), (e, p, s) in sorted(per_fc.items())},
    }


def circular_phase_deg(w: complex) -> float:
    return math.degrees(math.atan2(w.imag, w.real))


def phase_delta(a_deg: float, b_deg: float) -> float:
    """Signed shortest difference b-a in (-180, 180]."""
    return (b_deg - a_deg + 180.0) % 360.0 - 180.0


def navier_uniform_pressure(W, H, T, mu, eta, pressure, f, x, y, odd_max=81):
    """Independent double-sine series for a clamped uniform window under
    uniform pressure, convention W=Re{W e^{-i wt}}, T_eff=T(1-i eta)."""
    om = 2.0 * math.pi * f
    total = 0j
    for m in range(1, odd_max + 1, 2):
        for n in range(1, odd_max + 1, 2):
            km = m * math.pi / W
            kn = n * math.pi / H
            lam = T * (km * km + kn * kn)
            denom = complex(lam - mu * om * om, -eta * lam)
            q_mn = 16.0 * pressure / (math.pi ** 2 * m * n)
            shape = math.sin(m * math.pi * x / W) * math.sin(n * math.pi * y / H)
            total += q_mn * shape / denom
    return total


# ---------------------------------------------------------------------------
# Steps
# ---------------------------------------------------------------------------
def ensure_build(skip_build: bool):
    if BIN.exists() and REF_BIN.exists():
        return True
    if skip_build:
        record("build", False, f"missing binaries in {BUILD} and --no-build given")
        return False
    cmake = shutil.which("cmake") or "cmake"
    print("  building (cmake configure + build)...")
    p1, _ = run_cmd([cmake, "-S", str(ROOT), "-B", str(BUILD),
                     "-DCMAKE_BUILD_TYPE=Release"], "build_configure", timeout=600)
    if p1.returncode != 0:
        record("cmake configure", False, p1.stderr[-800:])
        return False
    p2, _ = run_cmd([cmake, "--build", str(BUILD), "-j", str(os.cpu_count() or 4)],
                    "build_compile", timeout=900)
    if p2.returncode != 0:
        record("cmake build", False, p2.stderr[-1200:])
        return False
    record("build", True, f"binaries in {BUILD}")
    return BIN.exists() and REF_BIN.exists()


def step_selftest():
    p, dt = run_cmd([str(BIN), "selftest"], "selftest", timeout=300)
    (LOGD / "selftest.console.log").write_text(p.stdout + "\n[stderr]\n" + p.stderr)
    ok = p.returncode == 0 and "SELFTEST PASS" in p.stdout
    m = ""
    for line in p.stdout.splitlines():
        if "checks passed" in line:
            m = line.strip()
    record("c++ selftest (Navier/reciprocity/phase/singular isolation)", ok,
           f"{m}; rc={p.returncode}")
    METRICS["selftest_seconds"] = round(dt, 2)
    return ok


def step_navier():
    out = ART / "navier"
    p, _ = run_cmd([str(BIN), "solve", str(EX / "navier_uniform.json"),
                    "--out", str(out)], "navier_run", timeout=300)
    if p.returncode != 0:
        record("Navier analytic reference run", False, p.stderr[-500:])
        return False
    cfg = json.loads((EX / "navier_uniform.json").read_text())
    res = load_results_csv(out / "results.csv")
    worst = 0.0
    worst_info = None
    for f in cfg["sweep"]["frequencies_hz"]:
        probes = cfg["probe_points"]
        refs = {pr["id"]: navier_uniform_pressure(
            cfg["patches"][0]["rect"][2] - cfg["patches"][0]["rect"][0],
            cfg["patches"][0]["rect"][3] - cfg["patches"][0]["rect"][1],
            cfg["patches"][0]["tension"], cfg["patches"][0]["mass"],
            cfg["patches"][0]["loss_factor"], 100.0, f, pr["x"], pr["y"])
            for pr in probes}
        scale = max(abs(w) for w in refs.values())
        for pr in probes:
            key = (float(f), "uniform_pressure", pr["id"])
            err = abs(res[key] - refs[pr["id"]]) / scale
            if err > worst:
                worst, worst_info = err, (f, pr["id"])
    METRICS["navier_worst_norm_error_pct"] = round(100 * worst, 4)
    record("uniform window vs Navier series <= 0.5%", worst <= 0.005,
           f"worst={worst * 100:.4f}% at {worst_info} (threshold 0.5%)")
    return worst <= 0.005


def _invariant_config(path: Path, freq, load_xy, phase_deg=0.0, amplitude=1.0,
                      probes=None):
    p_force, q_obs = (0.13, 0.09), (0.47, 0.31)
    cfg = {
        "schema": "membrane-solver/v1",
        "name": path.stem,
        "patches": [{"id": "W", "rect": [0.0, 0.0, 0.6, 0.4],
                     "tension": 900.0, "mass": 1.1, "loss_factor": 0.03}],
        "boundary": {"default": "outer_clamped"},
        "mesh": {"target_size": 0.01},
        # Explicit per-frequency entries: position and phase are given here.
        "sweep": {"entries": [{
            "f_hz": freq,
            "load_cases": [{"id": "A", "loads": [{
                "kind": "point", "x": load_xy[0], "y": load_xy[1],
                "amplitude": amplitude, "phase_deg": phase_deg}]}]}]},
        "probe_points": probes or [
            {"id": "q", "x": q_obs[0], "y": q_obs[1]},
            {"id": "p", "x": p_force[0], "y": p_force[1]}]
    }
    write_json(path, cfg)
    return cfg


def step_reciprocity_phase():
    d = GEN / "invariants"
    d.mkdir(parents=True, exist_ok=True)
    pf, qq = (0.13, 0.09), (0.47, 0.31)
    cfg_a = _invariant_config(d / "rec_a.json", 47.0, pf, 0.0)
    cfg_b = _invariant_config(d / "rec_b.json", 47.0, qq, 0.0)
    cfg_ph = _invariant_config(d / "phase37.json", 47.0, pf, 37.0)
    cfg_amp = _invariant_config(d / "amp2.json", 47.0, pf, 0.0, amplitude=2.0)
    dirs = {}
    for tag, cfgp in (("rec_a", d / "rec_a.json"), ("rec_b", d / "rec_b.json"),
                      ("phase37", d / "phase37.json"), ("amp2", d / "amp2.json")):
        out = ART / f"inv_{tag}"
        p, _ = run_cmd([str(BIN), "solve", str(cfgp), "--out", str(out)],
                       f"inv_{tag}", timeout=300)
        if p.returncode != 0:
            record(f"invariant run {tag}", False, p.stderr[-400:])
            return False
        dirs[tag] = load_results_csv(out / "results.csv")
    w_q_from_p = dirs["rec_a"][(47.0, "A", "q")]   # force at p, observe q
    w_p_from_q = dirs["rec_b"][(47.0, "A", "p")]  # force at q, observe p
    rec_rel = abs(w_q_from_p - w_p_from_q) / max(abs(w_q_from_p), 1e-300)
    record("reciprocity H(p,q) == H(q,p) on uniform window", rec_rel < 1e-8,
           f"relative complex difference={rec_rel:.3e}")
    w0 = dirs["rec_a"][(47.0, "A", "q")]
    w37 = dirs["phase37"][(47.0, "A", "q")]
    expect37 = w0 * complex(math.cos(math.radians(37)), math.sin(math.radians(37)))
    phase_err = abs(w37 - expect37) / max(abs(expect37), 1e-300)
    measured_shift = phase_delta(
        circular_phase_deg(w0), circular_phase_deg(w37))
    record("global force phase +37 deg rotates response exactly", phase_err < 1e-9,
           f"complex ratio error={phase_err:.3e}, measured shift={measured_shift:.6f} deg")
    w2 = dirs["amp2"][(47.0, "A", "q")]
    amp_err = abs(w2 - 2.0 * w0) / max(abs(2.0 * w0), 1e-300)
    record("force amplitude scaling is linear", amp_err < 1e-9,
           f"relative error={amp_err:.3e}")
    METRICS["reciprocity_rel_diff"] = rec_rel
    METRICS["phase_error"] = phase_err
    return rec_rel < 1e-8 and phase_err < 1e-9 and amp_err < 1e-9


def step_two_peak():
    example = EX / "two_peak.json"
    prod_out = ART / "two_peak_prod"
    t0 = time.time()
    p, _ = run_cmd([str(BIN), "solve", str(example), "--out", str(prod_out)],
                   "two_peak_prod", timeout=300)
    if p.returncode != 0:
        record("two-peak production run", False, p.stderr[-600:])
        return False
    prod_sec = time.time() - t0

    cfg = json.loads(example.read_text())
    # Fine-grid reference: same case, 2x finer target spacing.
    fine_cfg = json.loads(example.read_text())
    fine_cfg["name"] = "two_peak_fine_reference"
    fine_cfg["mesh"]["target_size"] = 0.001
    fine_path = GEN / "two_peak_fine.json"
    write_json(fine_path, fine_cfg)
    fine_out = ART / "two_peak_fine"
    t0 = time.time()
    pf, _ = run_cmd([str(BIN), "solve", str(fine_path), "--out", str(fine_out)],
                    "two_peak_fine", timeout=900)
    fine_sec = time.time() - t0
    if pf.returncode != 0:
        record("two-peak fine reference run", False, pf.stderr[-600:])
        return False

    cmp = compare_to_reference(prod_out / "results.csv",
                               fine_out / "results.csv",
                               fine_out / "field_max.csv", gate=0.005)
    METRICS["two_peak_gate"] = {k: v for k, v in cmp.items() if k != "per_fc"}
    METRICS["two_peak_prod_seconds"] = round(prod_sec, 1)
    METRICS["two_peak_fine_seconds"] = round(fine_sec, 1)
    record("two-peak probes vs fine grid <= 0.5% (field-max scale)",
           cmp["passed"],
           f"worst={cmp['worst_norm_error'] * 100:.4f}% at {cmp['worst_key']} "
           f"over {cmp['n_points']} values")

    res = load_results_csv(prod_out / "results.csv")
    freqs = cfg["sweep"]["frequencies_hz"]

    def w(f, case, pid):
        return res[(float(f), case, pid)]

    # Peak / valley structure on the driven-window sensor s1 (load_left).
    a_p1 = abs(w(57.3, "load_left", "s1"))
    a_val = abs(w(60.0, "load_left", "s1"))
    a_p2 = abs(w(62.7, "load_left", "s1"))
    peaks_ok = a_p1 > 1.25 * a_val and a_p2 > 1.25 * a_val and \
        0.55 < a_p1 / max(a_p2, 1e-300) < 1.8
    record("two nearby peaks (57.3/62.7 Hz) with valley (60.0 Hz)", peaks_ok,
           f"|W(s1)| peak1={a_p1:.4e} valley={a_val:.4e} peak2={a_p2:.4e} "
           f"(peak/valley {a_p1 / a_val:.2f}/{a_p2 / a_val:.2f})")
    METRICS["two_peak_amplitudes"] = {"peak1": a_p1, "valley": a_val, "peak2": a_p2}

    # Phase reversal at the far edge connector sensor between the two peaks.
    ph_ce2_p1 = circular_phase_deg(w(57.3, "load_left", "ce2"))
    ph_ce2_p2 = circular_phase_deg(w(62.7, "load_left", "ce2"))
    rev = abs(phase_delta(ph_ce2_p1, ph_ce2_p2))
    record("edge sensor phase reverses between the two peaks (>90 deg)",
           rev > 90.0,
           f"ce2 phase {ph_ce2_p1:.1f}deg -> {ph_ce2_p2:.1f}deg "
           f"(shortest delta {rev:.1f}deg)")
    # Opposite-phase sides across the two windows at the valley frequency.
    d_cross = abs(phase_delta(circular_phase_deg(w(60.0, "load_left", "s1")),
                               circular_phase_deg(w(60.0, "load_left", "s2"))))
    record("opposite-phase readings across adjacent windows at valley",
           d_cross > 90.0, f"s1-vs-s2 phase separation={d_cross:.1f} deg")
    METRICS["phase_reversal_deg"] = rev
    METRICS["cross_window_phase_at_valley_deg"] = d_cross

    # Mirror symmetry between the two loading directions (geometry is x-mirrored).
    mirror = {"s1": "s2", "a1": "b1", "a2": "b2", "a3": "b3", "a4": "b4",
              "ce1": "ce2", "ce1u": "ce2u", "ce1d": "ce2d", "o1": "o2", "o3": "o4"}
    worst_m = 0.0
    for f in freqs:
        for p, q in mirror.items():
            a = w(f, "load_left", p)
            b = w(f, "load_right", q)
            worst_m = max(worst_m, abs(a - b) / max(abs(a), 1e-300))
    record("two load directions are mirror-equivalent (independent loading)",
           worst_m < 1e-8, f"worst mirrored complex rel difference={worst_m:.3e}")
    METRICS["mirror_symmetry_rel"] = worst_m

    # Independent finite-difference reference (different discretization).
    fd_csv = ART / "two_peak_fd.csv"
    fd_max = ART / "two_peak_fd_max.csv"
    pfd, _ = run_cmd([str(REF_BIN), "--config", str(example), "--h", "0.0025",
                      "--out", str(fd_csv), "--max-out", str(fd_max)],
                     "two_peak_fd", timeout=600)
    if pfd.returncode == 0:
        fdcmp = compare_to_reference(prod_out / "results.csv", fd_csv, fd_max,
                                    gate=1.0, max_column="max_amp")
        METRICS["fd_cross_check"] = {
            "worst_norm_error_pct": round(100 * fdcmp["worst_norm_error"], 4),
            "n_points": fdcmp["n_points"]}
        # Multi-material interface + sharp peaks make this looser than the
        # same-element fine-grid gate; it guards against gross method errors.
        record("independent FD reference cross-check (multi-material)",
               fdcmp["worst_norm_error"] <= 0.06,
               f"worst normalized vs FD h=0.0025 = "
               f"{fdcmp['worst_norm_error'] * 100:.2f}% (informational gate 6%)",
               hard=False)
    else:
        record("independent FD reference run", False, pfd.stderr[-500:], hard=False)

    return cmp["passed"] and peaks_ok and rev > 90.0 and d_cross > 90.0 and worst_m < 1e-8


def _run_batch_with_memory(config_path: Path, out: Path, log_name: str):
    """Run the batch, preferring /usr/bin/time -l for an external RSS number."""
    cmd = [str(BIN), "solve", str(config_path), "--out", str(out)]
    rss_external = None
    time_bin = shutil.which("time") if sys.platform != "darwin" else "/usr/bin/time"
    if sys.platform == "darwin" and Path("/usr/bin/time").exists():
        cmd = ["/usr/bin/time", "-l"] + cmd
    t0 = time.time()
    p = subprocess.run(cmd, cwd=str(ROOT), capture_output=True, text=True, timeout=900)
    dt = time.time() - t0
    (LOGD / f"{log_name}.stdout.log").write_text(p.stdout)
    (LOGD / f"{log_name}.stderr.log").write_text(p.stderr)
    if sys.platform == "darwin":
        for line in p.stderr.splitlines():
            if "peak memory footprint" in line:
                try:
                    rss_external = int(line.split()[0]) / (1024 ** 2)
                except ValueError:
                    pass
            elif "maximum resident set size" in line and rss_external is None:
                try:
                    rss_external = int(line.split()[0]) / (1024 ** 2)
                except ValueError:
                    pass
    return p, dt, rss_external


def step_six_batch():
    cfg_path = EX / "six_windows_batch.json"
    out = ART / "six_batch"
    p, dt, rss_ext = _run_batch_with_memory(cfg_path, out, "six_batch")
    if p.returncode != 0:
        record("six-window batch run", False, p.stderr[-600:])
        return False
    summary = json.loads((out / "summary.json").read_text())
    n_rows = sum(1 for _ in csv.DictReader(open(out / "results.csv")))
    n_pair = sum(1 for _ in csv.DictReader(open(out / "pair_motion.csv")))
    expected_rows = 60 * 2 * 800
    counts_ok = (summary["n_frequencies"] == 60 and summary["n_ok"] == 60 and
                 summary["n_failed"] == 0 and summary["n_probes"] == 800 and
                 summary["n_cases_max"] == 2 and n_rows == expected_rows and
                 n_pair == 60 * 2 * 5)
    record("six-window batch counts 60x2x800 = 96000 rows + 600 pair rows",
           counts_ok,
           f"summary freqs={summary['n_frequencies']} ok={summary['n_ok']} "
           f"failed={summary['n_failed']} rows={n_rows} pairs={n_pair}")
    rss_self = summary["peak_rss_mib"]
    rss_ok = rss_self <= 512.0 and (rss_ext is None or rss_ext <= 512.0)
    record("six-window batch peak RSS <= 512 MiB", rss_ok,
           f"self-reported={rss_self:.1f} MiB"
           + (f", /usr/bin/time={rss_ext:.1f} MiB" if rss_ext else "")
           + f", elapsed={dt:.1f}s, nDof={summary['mesh']['n_dof']}")
    METRICS["six_batch"] = {
        "rows": n_rows, "pair_rows": n_pair, "elapsed_sec": round(dt, 1),
        "peak_rss_mib_self": round(rss_self, 1),
        "peak_rss_mib_external": round(rss_ext, 1) if rss_ext else None,
        "n_dof": summary["mesh"]["n_dof"]}
    return counts_ok and rss_ok


def step_resilience():
    # All-failed deterministic case through the CLI; default exit 0.
    out = ART / "resilience"
    p, _ = run_cmd([str(BIN), "solve", str(EX / "resilience_demo.json"),
                    "--out", str(out)], "resilience", timeout=300)
    s = json.loads((out / "summary.json").read_text())
    rows = sum(1 for _ in csv.DictReader(open(out / "results.csv")))
    ok_all = (p.returncode == 0 and s["n_frequencies"] == 3 and
              s["n_failed"] == 3 and s["n_ok"] == 0 and rows == 0 and
              all(f["status"] != "ok" for f in s["frequencies"]))
    record("unsolvable frequencies marked, batch completes (exit 0)", ok_all,
           f"rc={p.returncode}, statuses={[f['status'] for f in s['frequencies']]}")
    # --strict must surface failure with a distinct exit code.
    ps, _ = run_cmd([str(BIN), "solve", str(EX / "resilience_demo.json"),
                     "--out", str(ART / "resilience_strict"), "--strict"],
                    "resilience_strict", timeout=300)
    record("--strict returns exit code 3 when frequencies failed",
           ps.returncode == 3, f"rc={ps.returncode}")

    # Mixed batch via per-frequency entries: the middle frequency has a load
    # point outside the membrane and must fail without stopping later freqs.
    mixed = {
        "schema": "membrane-solver/v1", "name": "resilience-mixed",
        "patches": [{"id": "W", "rect": [0.0, 0.0, 0.4, 0.3],
                     "tension": 1000.0, "mass": 0.8, "loss_factor": 0.02}],
        "boundary": {"default": "outer_clamped"},
        "mesh": {"target_size": 0.05},
        "sweep": {"entries": [
            {"f_hz": 50.0, "load_cases": [{"id": "A", "loads": [
                {"kind": "point", "x": 0.2, "y": 0.15}]}]},
            {"f_hz": 100.0, "load_cases": [{"id": "A", "loads": [
                {"kind": "point", "x": 0.9, "y": 0.9}]}]},
            {"f_hz": 150.0, "load_cases": [{"id": "A", "loads": [
                {"kind": "point", "x": 0.2, "y": 0.15}]}]},
        ]},
        "probe_points": [{"id": "c", "x": 0.2, "y": 0.15}]
    }
    mp = GEN / "resilience_mixed.json"
    write_json(mp, mixed)
    mout = ART / "resilience_mixed"
    pm, _ = run_cmd([str(BIN), "solve", str(mp), "--out", str(mout)],
                    "resilience_mixed", timeout=300)
    sm = json.loads((mout / "summary.json").read_text())
    mrows = sum(1 for _ in csv.DictReader(open(mout / "results.csv")))
    statuses = [f["status"] for f in sm["frequencies"]]
    ok_mix = (pm.returncode == 0 and sm["n_ok"] == 2 and sm["n_failed"] == 1 and
              statuses == ["ok", "exception", "ok"] and mrows == 2)
    record("one bad frequency is isolated; later frequencies still solved", ok_mix,
           f"statuses={statuses}, rows={mrows}")
    return ok_all and ps.returncode == 3 and ok_mix


def step_eigen_smoke():
    p, _ = run_cmd([str(BIN), "eigen", str(EX / "navier_uniform.json"),
                    "--modes", "4"], "eigen_smoke", timeout=300)
    ok = p.returncode == 0 and "Eigenmodes" in p.stdout
    first = ""
    for line in p.stdout.splitlines():
        if line.strip().startswith("1") and "Hz" in line:
            first = line.strip()
            break
    record("eigen subcommand lists modes (extra sweep-analysis tool)", ok, first)
    return ok


def write_reports(all_hard_ok: bool):
    report = {
        "generated_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "platform": {"system": platform.system(), "release": platform.release(),
                     "machine": platform.machine(), "python": sys.version.split()[0]},
        "binaries": {"solver": str(BIN), "reference": str(REF_BIN)},
        "metrics": METRICS,
        "hard_checks": HARD_CHECKS,
        "soft_checks": SOFT_CHECKS,
        "all_hard_checks_passed": all_hard_ok,
    }
    write_json(REP / "validation_report.json", report)

    lines = ["# membrane-solver 验证报告", "",
             f"生成时间(UTC): {report['generated_utc']}",
             f"平台: {platform.system()} {platform.release()} ({platform.machine()})",
             "", "## 硬检查", ""]
    for c in HARD_CHECKS:
        lines.append(f"- {'✅' if c['ok'] else '❌'} **{c['name']}** — {c['detail']}")
    if SOFT_CHECKS:
        lines += ["", "## 旁证/软检查", ""]
        for c in SOFT_CHECKS:
            lines.append(f"- {'✅' if c['ok'] else '⚠️'} {c['name']} — {c['detail']}")
    m = METRICS
    lines += ["", "## 关键数值", ""]
    if "navier_worst_norm_error_pct" in m:
        lines.append(f"- Navier 解析对照最坏归一化偏差: {m['navier_worst_norm_error_pct']}%")
    if "two_peak_gate" in m:
        g = m["two_peak_gate"]
        lines.append(f"- 双峰样本 vs 细网格参考: 最坏 {g['worst_norm_error'] * 100:.4f}% "
                     f"(闸门 {g['gate'] * 100:.1f}%, {g['n_points']} 个复位移值)")
    if "fd_cross_check" in m:
        lines.append(f"- 独立 FD 参考跨方法对照: 最坏 {m['fd_cross_check']['worst_norm_error_pct']}%")
    if "six_batch" in m:
        b = m["six_batch"]
        lines.append(f"- 六窗批次: {b['rows']} 行结果 + {b['pair_rows']} 对读数, "
                     f"峰值 RSS {b['peak_rss_mib_self']} MiB "
                     f"(外部测量 {b['peak_rss_mib_external']} MiB), {b['elapsed_sec']} s, "
                     f"{b['n_dof']} DOF")
    if "reciprocity_rel_diff" in m:
        lines.append(f"- 互易相对差: {m['reciprocity_rel_diff']:.2e}; "
                     f"相位误差: {m['phase_error']:.2e}")
    lines.append("")
    (REP / "validation_summary.md").write_text("\n".join(lines))


def main():
    skip_build = "--no-build" in sys.argv
    try:
        return _main(skip_build)
    except Exception as exc:  # never leave the report unwritten on a harness bug
        import traceback
        traceback.print_exc()
        record("validation harness internal error", False, repr(exc))
        write_reports(False)
        return 1


def _main(skip_build: bool):
    quick = "--quick" in sys.argv
    print("=== membrane-solver tests/validate.py ===")
    if not ensure_build(skip_build):
        write_reports(False)
        return 1
    ok = True
    ok &= step_selftest()
    ok &= step_navier()
    ok &= step_reciprocity_phase()
    ok &= step_two_peak()
    ok &= step_six_batch()
    ok &= step_resilience()
    ok &= step_eigen_smoke()
    write_reports(bool(ok))
    print("\n=== summary ===")
    n_pass = sum(1 for c in HARD_CHECKS if c["ok"])
    print(f"hard checks: {n_pass}/{len(HARD_CHECKS)} passed")
    print(f"report: {REP / 'validation_report.json'}")
    print(f"summary: {REP / 'validation_summary.md'}")
    if not ok:
        print("VALIDATION FAILED")
        return 1
    print("ALL VALIDATION CHECKS PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
