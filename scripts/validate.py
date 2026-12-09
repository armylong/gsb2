#!/usr/bin/env python3
"""Monte-Carlo invariant validation for the abstats engine.

Runs deterministic-seed simulation campaigns that exercise the exact failure
modes called out in the task brief:

  1. Repeated early peeking under a true null must not inflate the overall
     false-positive rate beyond nominal alpha (anytime-valid e-process,
     Ville bound), including rare baselines and extreme traffic ratios.
     The naive repeated fixed-z procedure is measured as the broken
     baseline for contrast.
  2. Rate / difference confidence intervals must stay inside [0,1] / [-1,1]
     for every sample (zero conversions, extreme imbalance) and must have
     near-nominal coverage.
  3. Correlated repeated events must not be treated as independent: naive
     event-level tests inflate FPR; cluster-robust / permutation tests do not.
  4. Stratified analysis recovers the correct standardized direction and
     CMH calibration (including a Simpson-paradox fixture).
  5. Serialization round-trips, seed reproducibility and large-sample speed.

Usage:
    python3 scripts/validate.py            # full campaign (few minutes)
    python3 scripts/validate.py --quick    # small Monte Carlo counts (~30s)
"""

from __future__ import annotations

import argparse
import json
import math
import os
import random
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from abstats.intervals import (  # noqa: E402
    wilson_ci, jeffreys_ci, clopper_pearson_ci, newcombe_diff_ci,
)
from abstats.fixed import compare_proportions, two_proportion_z_test  # noqa: E402
from abstats.sequential import AlwaysValidSequential, GroupSequentialTest  # noqa: E402
from abstats.cluster import (  # noqa: E402
    clusters_from_records, cluster_robust_test, cluster_permutation_test,
    naive_event_test, icc_and_design_effect,
)
from abstats.stratified import stratified_analysis  # noqa: E402
from abstats.engine import analyze_experiment  # noqa: E402
from abstats.mathx import beta_ppf  # noqa: E402

ALPHA = 0.05
LINES: list[str] = []
CHECKS: list[tuple[str, bool, str]] = []


def log(msg: str = "") -> None:
    print(msg, flush=True)
    LINES.append(msg)


def check(name: str, ok: bool, detail: str = "") -> None:
    CHECKS.append((name, bool(ok), detail))
    log(f"  [{'PASS' if ok else 'FAIL'}] {name} {detail}")


def binom_upper95(k: int, n: int) -> float:
    """One-sided 95% upper confidence bound for a binomial proportion."""
    if n == 0:
        return 1.0
    if k >= n:
        return 1.0
    return beta_ppf(0.95, float(k + 1), float(n - k))


def fpr_summary(rej: int, reps: int) -> tuple[float, float]:
    rate = rej / reps
    return rate, binom_upper95(rej, reps)


# ---------------------------------------------------------------------------
# Scenario generators
# ---------------------------------------------------------------------------

def gen_null_users(seed: int, n: int, p: float, ratio=(1, 1)) -> list[tuple]:
    """Generate n user records under H0 with a fixed arm ratio pattern."""
    rng = random.Random(seed)
    uc, ut = ratio
    block = uc + ut
    arms: list[int] = []
    while len(arms) < n:
        arms.extend([0] * uc + [1] * ut)
    arms = arms[:n]
    return [("control" if a == 0 else "treatment", 1 if rng.random() < p else 0)
            for a in arms]


def gen_clustered_records(seed, k_per_arm, events_per_cluster, p_c, p_t,
                           spread=0.18):
    rng = random.Random(seed)
    records = []
    for arm, p in (("control", p_c), ("treatment", p_t)):
        for u in range(k_per_arm):
            uid = f"{arm}-{u}"
            latent = min(0.95, max(0.005, rng.gauss(p, spread)))
            for _e in range(events_per_cluster):
                y = 1 if rng.random() < latent else 0
                records.append({"user_id": uid, "arm": arm, "converted": y})
    return records


# ---------------------------------------------------------------------------
# Campaign 1: repeated peeking under H0
# ---------------------------------------------------------------------------

def campaign_peeking(quick: bool) -> None:
    log("\n=== 1. Repeated-look false-positive control (requirement 2) ===")
    reps = 300 if quick else 1000

    scenarios = [
        ("balanced p=0.50", 8000, 0.50, (1, 1)),
        ("common p=0.10", 8000, 0.10, (1, 1)),
        ("rare p=0.010", 12000, 0.010, (1, 1)),
        ("very rare p=0.002", 20000, 0.002, (1, 1)),
        ("imbalanced 9:1 p=0.01", 9000, 0.010, (9, 1)),
        ("extreme 99:1 p=0.02", 19800, 0.020, (99, 1)),
    ]
    log(f"  AnyTimeValid e-process, R={reps} null replications per scenario, "
        f"alpha={ALPHA} (Ville threshold E>=20)")
    for si, (name, n, p, ratio) in enumerate(scenarios):
        rej = 0
        t0 = time.time()
        for r in range(reps):
            seq = AlwaysValidSequential(alpha=ALPHA, side="two-sided",
                                        ratio=ratio, n_lambda_mag=16)
            seq.feed_records(gen_null_users(10_000 + si * 100_000 + r * 7,
                                            n, p, ratio))
            v = seq.verdict()
            if v.reject:
                rej += 1
        rate, upper = fpr_summary(rej, reps)
        log(f"  - {name:<26s} FPR={rate:.4f} ({rej}/{reps}) "
            f"one-sided95UCB={upper:.4f} [{time.time()-t0:.0f}s]")
        # The theorem guarantees <= alpha; Monte Carlo upper bound may exceed
        # alpha by sampling noise, so require the point estimate comfortably
        # below alpha and the 95% UCB within alpha + 0.02.
        check(f"anytime FPR controlled: {name}",
              rate <= ALPHA and upper <= ALPHA + 0.02,
              f"rate={rate:.4f} ucb95={upper:.4f}")

    # Naive repeated fixed-z peeking (the broken behavior from the complaint).
    log("  Naive pooled z checked at 10 cumulative looks (no correction):")
    n_naive = 400 if quick else 1000
    for p in (0.10, 0.50):
        fp = 0
        n_per_arm = 4000
        for r in range(n_naive):
            rng = random.Random(90_000 + r)
            c = [1 if rng.random() < p else 0 for _ in range(n_per_arm)]
            t = [1 if rng.random() < p else 0 for _ in range(n_per_arm)]
            hit = False
            for look in range(1, 11):
                k = n_per_arm * look // 10
                _z, pv = two_proportion_z_test(sum(c[:k]), k, sum(t[:k]), k)
                if pv < ALPHA:
                    hit = True
                    break
            fp += int(hit)
        rate = fp / n_naive
        log(f"  - naive 10-look peeking p={p:<4}: FPR={rate:.4f} "
            f"({fp}/{n_naive})  <- inflated as reported")
        check(f"naive peeking is demonstrably inflated (p={p})", rate > 0.10,
              f"FPR={rate:.3f}")

    # Planned group-sequential alpha spending (near-nominal calibration).
    log("  GroupSequential Lan-DeMets boundaries, 5 planned equal looks:")
    gs_reps = 120 if quick else 400
    for spending in ("obf", "pocock"):
        for p in (0.10, 0.01):
            fp = 0
            for r in range(gs_reps):
                rng = random.Random(70_000 + r)
                gs = GroupSequentialTest(alpha=ALPHA, spending=spending,
                                         k_looks=5, grid_step=0.02)
                nc = nt = xc = xt = 0
                for _look in range(5):
                    for _ in range(400):
                        nc += 1
                        xc += 1 if rng.random() < p else 0
                        nt += 1
                        xt += 1 if rng.random() < p else 0
                    gs.add_look(nc, xc, nt, xt)
                fp += int(gs.reject)
            rate, upper = fpr_summary(fp, gs_reps)
            log(f"  - {spending:<6s} p={p:<4} FPR={rate:.4f} "
                f"({fp}/{gs_reps}) ucb95={upper:.4f}")
            check(f"group-seq {spending} p={p} near nominal",
                  rate <= 0.09 and upper <= 0.12, f"rate={rate:.3f}")


# ---------------------------------------------------------------------------
# Campaign 2: CI bounds and coverage
# ---------------------------------------------------------------------------

def campaign_intervals(quick: bool) -> None:
    log("\n=== 2. Rare-event / boundary confidence intervals (requirement 3) ===")
    rng = random.Random(20261210)
    reps = 300 if quick else 2000

    # 2a. Hard bounds fuzz across the boundary grid, including all-zero.
    violations = 0
    exceptions = 0
    zero_cases = [(0, 1), (0, 10), (0, 100), (0, 1000), (0, 100000),
                  (1, 1), (1, 10), (1, 1000000), (2, 3), (5, 7)]
    for x, n in zero_cases:
        for fn in (wilson_ci, jeffreys_ci, clopper_pearson_ci):
            try:
                ci = fn(x, n, ALPHA)
                if not (0.0 <= ci.lower <= ci.upper <= 1.0):
                    violations += 1
                    log(f"    BOUND VIOLATION {fn.__name__} x={x} n={n}: {ci}")
            except Exception as exc:  # noqa: BLE001
                exceptions += 1
                log(f"    EXCEPTION {fn.__name__} x={x} n={n}: {exc}")
    # Random binomial fuzz.
    for _ in range(reps):
        n = rng.choice([1, 2, 5, 20, 200, 5000, 1_000_000])
        p = rng.choice([0.0, 1e-4, 0.001, 0.01, 0.1, 0.5, 0.999])
        x = rng.randint(0, n) if p == "random" else min(n, round(rng.gauss(p * n,
                                                                          math.sqrt(p * (1 - p) * n) + 1)))
        x = max(0, min(n, x))
        for fn in (wilson_ci, jeffreys_ci, clopper_pearson_ci):
            ci = fn(x, n, ALPHA)
            if not (0.0 <= ci.lower <= ci.upper <= 1.0):
                violations += 1
        dci = newcombe_diff_ci(x, n, rng.randint(0, n), n, ALPHA)
        if not (-1.0 <= dci.lower <= dci.upper <= 1.0):
            violations += 1
    check("all rate CIs within [0,1] and no exceptions",
          violations == 0 and exceptions == 0,
          f"violations={violations} exceptions={exceptions}")

    # Explicit all-zero exact interval sanity.
    cp0 = clopper_pearson_ci(0, 100, ALPHA)
    expected_upper = 1 - 0.025 ** 0.01
    check("CP zero-events upper matches exact binomial inversion",
          abs(cp0.upper - expected_upper) < 1e-8 and cp0.lower == 0.0,
          f"upper={cp0.upper:.6f} expected={expected_upper:.6f}")
    w0 = wilson_ci(0, 100, ALPHA)
    check("Wilson zero-events interval bounded and positive upper",
          w0.lower == 0.0 and 0 < w0.upper < 1.0, f"upper={w0.upper:.5f}")

    # 2b. Coverage under repeated sampling.
    cov_reps = 200 if quick else 1500
    scenarios = [(0.002, 2000), (0.01, 500), (0.01, 5000),
                 (0.05, 200), (0.20, 200), (0.50, 100)]
    log(f"  Coverage over R={cov_reps} binomial samples per (p,n), nominal 0.95:")
    for p, n in scenarios:
        counts = {"wilson": 0, "jeffreys": 0, "cp": 0}
        for r in range(cov_reps):
            x = sum(1 for _ in range(n) if rng.random() < p)
            for key, fn in (("wilson", wilson_ci), ("jeffreys", jeffreys_ci),
                            ("cp", clopper_pearson_ci)):
                ci = fn(x, n, ALPHA)
                if ci.lower <= p <= ci.upper + 1e-12:
                    counts[key] += 1
        cov = {k: v / cov_reps for k, v in counts.items()}
        log(f"  - p={p:<6} n={n:<6} Wilson={cov['wilson']:.3f} "
            f"Jeffreys={cov['jeffreys']:.3f} CP={cov['cp']:.3f}")
        # Monte Carlo tolerance around the nominal 0.95 (discrete binomial
        # coverage oscillates); all three must stay in the good-coverage band.
        check(f"coverage p={p},n={n}: W/J >=0.90, CP >=0.93",
              cov["wilson"] >= 0.90 and cov["jeffreys"] >= 0.90
              and cov["cp"] >= 0.93,
              f"W={cov['wilson']:.3f} J={cov['jeffreys']:.3f} CP={cov['cp']:.3f}")

    # 2c. Difference CI coverage under extreme imbalance / rarity.
    diff_scenarios = [
        (0.01, 20000, 0.01, 2000),    # 10:1 imbalance, rare
        (0.002, 100000, 0.002, 10000),
        (0.10, 5000, 0.10, 5000),
    ]
    d_reps = 200 if quick else 1000
    for pc, nc, pt, nt in diff_scenarios:
        cover = 0
        for r in range(d_reps):
            xc = sum(1 for _ in range(nc) if rng.random() < pc)
            xt = sum(1 for _ in range(nt) if rng.random() < pt)
            dci = newcombe_diff_ci(xt, nt, xc, nc, ALPHA)
            true_d = pt - pc
            if dci.lower <= true_d <= dci.upper:
                cover += 1
        rate = cover / d_reps
        log(f"  Newcombe diff coverage pc={pc},nc={nc} pt={pt},nt={nt}: "
            f"{rate:.3f}")
        check(f"difference CI coverage {pc}/{nc} vs {pt}/{nt}", rate >= 0.92,
              f"coverage={rate:.3f}")


# ---------------------------------------------------------------------------
# Campaign 3: clustered / correlated observations
# ---------------------------------------------------------------------------

def campaign_cluster(quick: bool) -> None:
    log("\n=== 3. Cluster-correlated analysis (requirement 4a) ===")
    reps = 60 if quick else 300
    k = 60 if quick else 120
    m = 8 if quick else 12

    naive_fp = robust_fp = perm_fp = 0
    for r in range(reps):
        records = gen_clustered_records(50_000 + r, k_per_arm=k,
                                        events_per_cluster=m, p_c=0.10, p_t=0.10)
        clusters = clusters_from_records(records, aggregate="sum")
        naive = naive_event_test(clusters)
        robust = cluster_robust_test(clusters, ALPHA)
        perm = cluster_permutation_test(clusters, n_perm=300 if quick else 1000,
                                        seed=10_000 + r)
        naive_fp += int(naive.significant)
        robust_fp += int(robust.significant)
        perm_fp += int(perm.significant)
    log(f"  Null clustered campaign R={reps} (k={k} users/arm, {m} events/user, "
        "strong latent correlation):")
    log(f"  - naive event-level FPR      = {naive_fp/reps:.3f}")
    log(f"  - cluster-robust sandwich FPR= {robust_fp/reps:.3f}")
    log(f"  - cluster permutation FPR    = {perm_fp/reps:.3f}")
    check("naive event test is anti-conservative under clustering",
          naive_fp / reps > 0.20, f"naive FPR={naive_fp/reps:.3f}")
    check("cluster-robust test controls FPR", robust_fp / reps <= 0.12,
          f"robust FPR={robust_fp/reps:.3f}")
    check("cluster permutation controls FPR", perm_fp / reps <= 0.12,
          f"perm FPR={perm_fp/reps:.3f}")

    # Real effect: direction accuracy and power of cluster-robust test.
    ereps = 40 if quick else 200
    dir_ok = sig = 0
    for r in range(ereps):
        records = gen_clustered_records(60_000 + r, k_per_arm=80,
                                        events_per_cluster=10, p_c=0.10, p_t=0.18,
                                        spread=0.06)
        clusters = clusters_from_records(records, aggregate="sum")
        robust = cluster_robust_test(clusters, ALPHA)
        dir_ok += int(robust.direction == "treatment_higher")
        sig += int(robust.significant)
    log(f"  Real clustered effect 10%->18% (moderate cluster spread) R={ereps}: "
        f"direction accuracy={dir_ok/ereps:.3f}, robust power={sig/ereps:.3f}")
    check("cluster test direction correct under effect",
          dir_ok / ereps >= 0.95, f"direction acc={dir_ok/ereps:.3f}")
    check("cluster test has high power for real effect",
          sig / ereps >= 0.80, f"power={sig/ereps:.3f}")

    # Frozen complaint fixture (seed 30): under a null with strong cluster
    # heterogeneity the naive event-level test is significant (p~0.005) while
    # the cluster-robust and cluster-permutation tests are not.  This is the
    # exact distortion reported by the business side, captured reproducibly.
    fixture = gen_clustered_records(30, k_per_arm=40, events_per_cluster=12,
                                    p_c=0.10, p_t=0.10, spread=0.15)
    clusters = clusters_from_records(fixture, aggregate="sum")
    naive = naive_event_test(clusters)
    robust = cluster_robust_test(clusters)
    perm = cluster_permutation_test(clusters, n_perm=1000, seed=123)
    icc = icc_and_design_effect(clusters)
    log(f"  Frozen complaint fixture (seed=30): naive p={naive.p_value:.2e} "
        f"robust p={robust.p_value:.4f} perm p={perm.p_value:.4f} "
        f"ICC={icc.icc:.3f} DEFF={icc.design_effect:.1f}")
    check("fixture: naive flags but cluster tests do not",
          naive.significant and not robust.significant and not perm.significant,
          f"naive={naive.p_value:.2e} robust={robust.p_value:.3g} perm={perm.p_value:.3g}")


# ---------------------------------------------------------------------------
# Campaign 4: stratified analysis
# ---------------------------------------------------------------------------

def campaign_stratified(quick: bool) -> None:
    log("\n=== 4. Stratified aggregation (requirement 4b) ===")
    # Simpson fixture: positive effect within every stratum but crude flips.
    rows = [
        {"name": "high-risk", "n_control": 900, "x_control": 450,
         "n_treatment": 100, "x_treatment": 60},
        {"name": "low-risk", "n_control": 100, "x_control": 10,
         "n_treatment": 900, "x_treatment": 120},
    ]
    r = stratified_analysis(rows, ALPHA)
    crude_c = 460 / 1000
    crude_t = 180 / 1000
    check("Simpson fixture: crude pooled direction is negative",
          crude_t - crude_c < 0, f"crude diff={crude_t-crude_c:+.3f}")
    check("Simpson fixture: standardized direction is positive with warning",
          r.std_diff > 0 and r.direction == "treatment_higher"
          and any("Simpson" in w for w in r.warnings),
          f"std diff={r.std_diff:+.4f} cmh_p={r.cmh_p:.4g}")
    check("CMH detects the within-stratum association", r.cmh_p < ALPHA,
          f"cmh_p={r.cmh_p:.4g} mh_or={r.mh_or:.3f}")

    # Null calibration of CMH over simulated stratified experiments.
    reps = 60 if quick else 300
    fp = 0
    for rep in range(reps):
        rng = random.Random(80_000 + rep)
        srows = []
        for sid, p_base in enumerate((0.05, 0.15, 0.30)):
            for arm in ("control", "treatment"):
                n = 400
                x = sum(1 for _ in range(n) if rng.random() < p_base)
                if arm == "control":
                    nc, xc = n, x
                else:
                    nt, xt = n, x
            srows.append({"name": f"s{sid}", "n_control": nc, "x_control": xc,
                          "n_treatment": nt, "x_treatment": xt})
        res = stratified_analysis(srows, ALPHA)
        fp += int(res.significant)
    rate = fp / reps
    log(f"  Stratified null CMH FPR over R={reps}: {rate:.3f}")
    check("CMH null calibration near nominal", rate <= 0.12, f"CMH FPR={rate:.3f}")

    # Effect recovery with known standardized effect under sample weights.
    rng = random.Random(99)
    srows = []
    true_std = 0.0
    weights = []
    for sid, p_base in enumerate((0.05, 0.12)):
        nc = nt = 2000
        pc, pt = p_base, p_base + 0.03
        xc = sum(1 for _ in range(nc) if rng.random() < pc)
        xt = sum(1 for _ in range(nt) if rng.random() < pt)
        srows.append({"name": f"s{sid}", "n_control": nc, "x_control": xc,
                      "n_treatment": nt, "x_treatment": xt})
        w = (nc + nt) / (2 * (nc + nt))
        weights.append(w)
        true_std += w * 0.03
    res = stratified_analysis(srows, ALPHA)
    log(f"  Known stratified effect: true std diff={true_std:.4f}, "
        f"estimated={res.std_diff:.4f}, CI=[{res.std_ci_lower:.4f},"
        f"{res.std_ci_upper:.4f}], cmh_p={res.cmh_p:.2e}")
    check("standardized estimate recovers known effect within 1pp",
          abs(res.std_diff - true_std) < 0.01,
          f"est={res.std_diff:.4f} true={true_std:.4f}")
    check("stratified CI stays in [-1,1] and covers effect",
          -1 <= res.std_ci_lower and res.std_ci_upper <= 1
          and res.std_ci_lower <= true_std <= res.std_ci_upper, "")


# ---------------------------------------------------------------------------
# Campaign 5: serialization, reproducibility, speed
# ---------------------------------------------------------------------------

def campaign_engineering(quick: bool) -> None:
    log("\n=== 5. Serialization / reproducibility / performance (requirement 5) ===")
    # Sequential state round-trip mid-stream.
    seq = AlwaysValidSequential(alpha=0.05, n_lambda_mag=12)
    seq.feed_records(gen_null_users(5, 3000, 0.1))
    state = seq.to_json()
    restored = AlwaysValidSequential.from_json(state)
    extra = gen_null_users(6, 1000, 0.1)
    seq.feed_records(extra)
    restored.feed_records(extra)
    ok_roundtrip = abs(seq.verdict().peak_e - restored.verdict().peak_e) < 1e-10
    check("sequential JSON state round-trip + resume identical", ok_roundtrip)
    json.loads(state)

    # Report JSON round-trip.
    records = gen_clustered_records(7, k_per_arm=40, events_per_cluster=4,
                                    p_c=0.1, p_t=0.12)
    rep = analyze_experiment(records=records, alpha=ALPHA, seed=123,
                              n_perm=200, n_boot=200)
    json.loads(rep.to_json())
    check("full report serializes to JSON", True)

    # Seed reproducibility of the Monte Carlo cluster procedures.
    r1 = analyze_experiment(records=records, seed=777, n_perm=500, n_boot=500)
    r2 = analyze_experiment(records=records, seed=777, n_perm=500, n_boot=500)
    ok_seed = (r1.cluster.permutation.p_value == r2.cluster.permutation.p_value
               and r1.cluster.bootstrap.ci_lower == r2.cluster.bootstrap.ci_lower)
    check("fixed seed => identical cluster Monte Carlo results", ok_seed)

    # Speed: large aggregate + full report on a big synthetic stream.
    n_big = 200_000 if quick else 1_000_000
    rng = random.Random(0)
    t0 = time.time()
    big = []
    for i in range(n_big):
        arm = i % 2
        p = 0.02 if arm == 0 else 0.021
        big.append((arm, 1 if rng.random() < p else 0))
    t_gen = time.time() - t0
    t0 = time.time()
    rep_big = analyze_experiment(records=big, alpha=ALPHA, run_cluster=False,
                                 run_stratified=False)
    t_engine = time.time() - t0
    rate = n_big / t_engine
    log(f"  Large stream N={n_big}: generation {t_gen:.1f}s, engine "
        f"(aggregate+SRM+fixed+sequential) {t_engine:.2f}s "
        f"({rate:,.0f} records/s); reject={rep_big.sequential.reject}")
    check("large-sample engine throughput >= 50k records/s", rate >= 50_000,
          f"{rate:,.0f} rec/s (N={n_big} in {t_engine:.1f}s)")

    # Pure aggregate fixed test on huge counts is instant.
    t0 = time.time()
    r = compare_proportions(control=(5_000_000, 99_800),
                             treatment=(5_000_000, 100_400))
    dt = time.time() - t0
    check("huge-count fixed test fast (<0.1s) and finite p",
          dt < 0.1 and r.p_value is not None and math.isfinite(r.p_value),
          f"{dt*1000:.1f}ms p={r.p_value:.4g}")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--quick", action="store_true")
    ap.add_argument("--output", default=os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "validation_report.txt"))
    args = ap.parse_args()

    log("abstats Monte-Carlo validation campaign")
    log(f"python={sys.version.split()[0]} alpha={ALPHA} quick={args.quick}")
    t_start = time.time()
    campaign_peeking(args.quick)
    campaign_intervals(args.quick)
    campaign_cluster(args.quick)
    campaign_stratified(args.quick)
    campaign_engineering(args.quick)

    n_pass = sum(1 for _n, ok, _d in CHECKS if ok)
    n_fail = len(CHECKS) - n_pass
    log("\n=== SUMMARY ===")
    for name, ok, detail in CHECKS:
        log(f"  [{'PASS' if ok else 'FAIL'}] {name} {detail}")
    log(f"\n{n_pass}/{len(CHECKS)} invariant checks passed; "
        f"{n_fail} failed; elapsed {time.time()-t_start:.0f}s")

    with open(args.output, "w", encoding="utf-8") as fh:
        fh.write("\n".join(LINES) + "\n")
    print(f"\nreport written to {args.output}", flush=True)
    return 1 if n_fail else 0


if __name__ == "__main__":
    sys.exit(main())
