"""Command line interface: ``python3 -m abstats {selftest,demo,analyze}``."""

from __future__ import annotations

import argparse
import json
import random
import sys

from . import __version__
from .engine import analyze_csv, analyze_experiment


def _cmd_selftest(_args: argparse.Namespace) -> int:
    """Fast built-in invariant checks (the heavy Monte Carlo suite lives in
    ``scripts/validate.py``)."""
    from .mathx import norm_ppf, chi2_sf
    from .intervals import proportion_ci, newcombe_diff_ci
    from .fixed import compare_proportions
    from .sequential import AlwaysValidSequential

    failures = []

    def check(name: str, cond: bool, detail: str = "") -> None:
        print(f"  [{'PASS' if cond else 'FAIL'}] {name} {detail}")
        if not cond:
            failures.append(name)

    check("normal quantile 0.975", abs(norm_ppf(0.975) - 1.9599639845) < 1e-9)
    check("chi2 df1 critical", abs(chi2_sf(3.8414588, 1) - 0.05) < 1e-6)

    for x, n in [(0, 1000), (0, 1), (1, 100000), (2, 3), (500, 1000)]:
        for m in ("wilson", "jeffreys", "clopper_pearson"):
            ci = proportion_ci(x, n, 0.05, m)
            ok = 0.0 <= ci.lower <= ci.upper <= 1.0
            check(f"CI bounds {m} x={x} n={n}", ok,
                  f"[{ci.lower:.6g},{ci.upper:.6g}]")
    dci = newcombe_diff_ci(0, 100000, 0, 100000)
    check("zero/zero difference CI within [-1,1] and spans 0",
          -1.0 <= dci.lower < 0.0 < dci.upper <= 1.0,
          f"[{dci.lower:.3g},{dci.upper:.3g}]")
    dci2 = newcombe_diff_ci(0, 100, 0, 100000)
    check("rare/imbalanced difference CI within [-1,1]",
          -1.0 <= dci2.lower <= dci2.upper <= 1.0,
          f"[{dci2.lower:.3g},{dci2.upper:.3g}]")

    r = compare_proportions(control=(10000, 100), treatment=(10000, 160))
    check("fixed test detects 1% vs 1.6%", r.significant and r.direction == "treatment_higher",
          f"p={r.p_value:.3g}")
    r0 = compare_proportions(control=(5000, 0), treatment=(5000, 0))
    check("all-zero arms no crash, p=1", r0.p_value == 1.0 and not r0.significant)

    seq = AlwaysValidSequential(alpha=0.05)
    v = seq.feed_records([("control", 0), ("treatment", 1)] * 200)
    check("sequential runs on tiny stream", v.n_blocks == 200)
    state = seq.to_json()
    seq2 = AlwaysValidSequential.from_json(state)
    check("sequential JSON roundtrip",
          seq2.verdict().peak_e == seq.verdict().peak_e)

    print()
    if failures:
        print(f"SELFTEST FAILED: {failures}")
        return 1
    print("selftest OK")
    return 0


def _cmd_demo(args: argparse.Namespace) -> int:
    """Generate a synthetic clustered + stratified experiment and analyze it."""
    rng = random.Random(args.seed)
    records = []
    strata = ["mobile", "web", "tablet"]
    # Ground truth: control p ~ 0.08; treatment +1.5pp with cluster heterogeneity.
    for sid, stratum in enumerate(strata):
        base_c = 0.06 + 0.02 * sid
        base_t = base_c + 0.015
        for arm, p in (("control", base_c), ("treatment", base_t)):
            n_users = args.users_per_arm_stratum
            for u in range(n_users):
                uid = f"{stratum}-{arm}-{u}"
                # Cluster random effect -> correlated repeated events.
                latent = max(0.001, min(0.6, rng.gauss(p, 0.02)))
                n_events = rng.randint(1, 6)
                converted_user = 0
                for _e in range(n_events):
                    y = 1 if rng.random() < latent else 0
                    converted_user = max(converted_user, y)
                    records.append({"user_id": uid, "arm": arm,
                                   "converted": y, "stratum": stratum})
                # Ensure the user-level conversion is represented by the event
                # rows' any() aggregation (engine does that automatically).
    report = analyze_experiment(records=records, alpha=args.alpha,
                                title="synthetic clustered+stratified demo",
                                seed=args.seed)
    print(report.summary["conclusion"])
    print(json.dumps(report.summary, ensure_ascii=False, indent=2)[:6000])
    if args.output:
        report.write_json(args.output)
        print(f"\nreport written to {args.output}")
    return 0


def _cmd_analyze(args: argparse.Namespace) -> int:
    report = analyze_csv(args.csv, alpha=args.alpha,
                         cluster_key=args.cluster_key, stratum_key=args.stratum_key)
    print(report.summary["conclusion"])
    out = report.to_json()
    if args.output:
        report.write_json(args.output)
        print(f"report written to {args.output}")
    else:
        print(out)
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="abstats", description="Pure-stdlib rigorous A/B experiment engine")
    parser.add_argument("--version", action="version", version=f"abstats {__version__}")
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("selftest", help="run fast invariant checks")

    p_demo = sub.add_parser("demo", help="run on synthetic clustered data")
    p_demo.add_argument("--seed", type=int, default=20261210)
    p_demo.add_argument("--alpha", type=float, default=0.05)
    p_demo.add_argument("--users-per-arm-stratum", type=int, default=400)
    p_demo.add_argument("--output", type=str, default=None)
    p_demo.set_defaults(func=_cmd_demo)

    p_an = sub.add_parser("analyze", help="analyze a CSV file")
    p_an.add_argument("csv", type=str)
    p_an.add_argument("--alpha", type=float, default=0.05)
    p_an.add_argument("--cluster-key", type=str, default="user_id")
    p_an.add_argument("--stratum-key", type=str, default="stratum")
    p_an.add_argument("--output", type=str, default=None)
    p_an.set_defaults(func=_cmd_analyze)

    args = parser.parse_args(argv)
    try:
        if args.cmd == "selftest":
            return _cmd_selftest(args)
        return args.func(args)
    except (ValueError, FileNotFoundError, OSError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
