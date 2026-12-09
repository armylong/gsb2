#!/usr/bin/env python3
"""End-to-end black-box verification for the gmm_hmm CLI.

Uses only the Python standard library (no numpy needed):
  1. generates a deterministic 3-blob 2-D CSV and a millimetre-scaled copy
     (x * 1000) plus a sign-flipped copy (x * -1);
  2. runs `gmm_hmm_cli gmm` on each;
  3. checks assignment equality up to label permutation, responsibility
     invariance, row normalisation and monotone likelihood history;
  4. generates a sticky 3-state sequence and runs `gmm_hmm_cli hmm`, checking
     posterior normalisation, Viterbi length and monotone BW history.

The CLI binary is located via $GMMHMM_CLI or <repo>/build/gmm_hmm_cli.
Exit code is non-zero on any failed invariant.
"""

import itertools
import json
import math
import os
import random
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CLI = os.environ.get("GMMHMM_CLI", os.path.join(ROOT, "build", "gmm_hmm_cli"))

failures = []
checks = 0


def check(cond, msg):
    global checks
    checks += 1
    if not cond:
        failures.append(msg)
        print(f"  FAIL: {msg}")


def gauss(rng, mu, sigma):
    return mu + rng.gauss(0.0, 1.0) * sigma


def write_blob_csv(path, blobs, seed=1234):
    rng = random.Random(seed)
    with open(path, "w") as f:
        f.write("x1,x2\n")
        for mean, sigma, n in blobs:
            for _ in range(n):
                f.write(f"{gauss(rng, mean[0], sigma):.17g},"
                        f"{gauss(rng, mean[1], sigma):.17g}\n")


def write_hmm_csv(path, T=2400, seed=77):
    rng = random.Random(seed)
    means = [(0.0, 0.0), (5.0, -2.0), (-4.0, 4.0)]
    sigmas = [0.55, 0.75, 0.10]
    A = [[0.99, 0.005, 0.005],
         [0.005, 0.99, 0.005],
         [0.005, 0.005, 0.99]]
    s = 0
    with open(path, "w") as f:
        f.write("f1,f2\n")
        for _ in range(T):
            m, sig = means[s], sigmas[s]
            f.write(f"{gauss(rng, m[0], sig):.17g},{gauss(rng, m[1], sig):.17g}\n")
            u = rng.random()
            acc = 0.0
            for k in range(3):
                acc += A[s][k]
                if u <= acc:
                    s = k
                    break


def run_cli(*args):
    proc = subprocess.run([CLI, *args], capture_output=True, text=True, timeout=300)
    if proc.returncode != 0:
        raise RuntimeError(f"CLI {' '.join(args)} failed ({proc.returncode}): "
                           f"{proc.stderr[:500]}")
    return json.loads(proc.stdout)


def best_perm(labels_a, labels_b, k):
    best_p, best_score = None, -1
    for p in itertools.permutations(range(k)):
        score = sum(1 for a, b in zip(labels_a, labels_b) if p[a] == b)
        if score > best_score:
            best_score, best_p = score, p
    return best_p, best_score / len(labels_a)


def resp_diff_aligned(R0, R1, perm_ref_to_scaled):
    # perm maps scaled slot -> reference slot; build inverse.
    inv = [0] * len(perm_ref_to_scaled)
    for scaled, ref in enumerate(perm_ref_to_scaled):
        inv[ref] = scaled
    md = 0.0
    for i, row0 in enumerate(R0):
        row1 = R1[i]
        for k in range(len(row0)):
            md = max(md, abs(row0[k] - row1[inv[k]]))
    return md


def main():
    if not os.path.exists(CLI):
        print(f"ERROR: CLI not found at {CLI}; build first or set GMMHMM_CLI")
        return 2

    tmp = tempfile.mkdtemp(prefix="gmmhmm_cli_check_")
    x_csv = os.path.join(tmp, "x.csv")
    mm_csv = os.path.join(tmp, "x_mm.csv")
    neg_csv = os.path.join(tmp, "x_neg.csv")
    hmm_csv = os.path.join(tmp, "hmm.csv")

    blobs = [((0.0, 0.0), 0.5, 300),
             ((5.0, 5.0), 0.63, 300),
             ((-5.0, 5.0), 0.55, 300)]
    write_blob_csv(x_csv, blobs)

    # Scale the generated file deterministically (read raw values, multiply).
    with open(x_csv) as f:
        lines = f.read().splitlines()
    header, data = lines[0], lines[1:]
    for path, factor in ((mm_csv, 1000.0), (neg_csv, -1.0)):
        with open(path, "w") as f:
            f.write(header + "\n")
            for line in data:
                a, b = line.split(",")
                f.write(f"{float(a) * factor:.17g},{float(b) * factor:.17g}\n")

    print("[1] GMM on original / millimetre / sign-flipped CSV ...")
    j0 = run_cli("gmm", "--csv", x_csv, "--k", "3", "--n-init", "6")
    jmm = run_cli("gmm", "--csv", mm_csv, "--k", "3", "--n-init", "6")
    jneg = run_cli("gmm", "--csv", neg_csv, "--k", "3", "--n-init", "6")

    for name, jc, factor in (("mm(x1000)", jmm, 1000.0), ("neg(x-1)", jneg, -1.0)):
        check(jc["ok"] is True, f"{name}: json ok")
        check(len(jc["labels"]) == j0["n"], f"{name}: label count")
        perm, agree = best_perm(jc["labels"], j0["labels"], 3)
        print(f"    {name}: partition agreement={agree:.4f}")
        check(agree == 1.0, f"{name}: assignment partition identical")
        rd = resp_diff_aligned(j0["responsibilities"], jc["responsibilities"], perm)
        print(f"    {name}: max aligned responsibility diff={rd:.3e}")
        check(rd < 1e-8, f"{name}: responsibilities scale-invariant (diff={rd})")
        # Monotone history.
        h = jc["ll_history"]
        check(all(h[i] >= h[i - 1] - 1e-9 * max(1.0, abs(h[i - 1]))
                  for i in range(1, len(h))), f"{name}: LL history monotone")
        # Normalisation.
        err = max(abs(sum(row) - 1.0) for row in jc["responsibilities"])
        check(err < 1e-11, f"{name}: responsibility row-sum error {err}")
        # Jacobian identity for the input-space log-likelihood.
        shift = jc["loglik"] - j0["loglik"]
        expected = -j0["n"] * j0["d"] * math.log(abs(factor))
        jac_err = abs(shift - expected)
        print(f"    {name}: LL shift={shift:.6f} expected Jacobian={expected:.6f} "
              f"err={jac_err:.2e}")
        check(jac_err < 1e-6 * max(1.0, abs(expected)),
              f"{name}: Jacobian LL shift identity (err={jac_err})")
        # Parameter covariance scales as c^2 after slot alignment.
        inv = [0] * 3
        for scaled, ref in enumerate(perm):
            inv[ref] = scaled
        for k in range(3):
            sk = inv[k]
            for a in range(2):
                for b in range(2):
                    got = jc["covariances"][sk][a][b]
                    want = factor * factor * j0["covariances"][k][a][b]
                    tol = 1e-5 * max(1.0, abs(want))
                    check(abs(got - want) <= tol,
                          f"{name}: Cov[{sk},{a},{b}] scales c^2 "
                          f"({got:.6g} vs {want:.6g})")

    print("[2] HMM on a T=2400 sticky sequence CSV ...")
    write_hmm_csv(hmm_csv)
    jh = run_cli("hmm", "--csv", hmm_csv, "--k", "3", "--iter", "60")
    check(jh["ok"] is True, "hmm json ok")
    check(jh["t"] == 2400 and len(jh["gamma"]) == 2400, "hmm gamma has T rows")
    check(len(jh["viterbi"]) == 2400, "hmm viterbi length T")
    check(all(0 <= s < 3 for s in jh["viterbi"]), "hmm viterbi labels in range")
    herr = max(abs(sum(row) - 1.0) for row in jh["gamma"])
    print(f"    hmm: ll={jh['loglik']:.3f} normErr={jh['max_norm_error']:.2e} "
          f"rowSumErr={herr:.2e} iters={jh['iterations']}")
    check(herr < 1e-11, f"hmm gamma normalization (err={herr})")
    check(jh["max_norm_error"] < 1e-11, "hmm reported norm error tiny")
    hh = jh["ll_history"]
    check(len(hh) >= 2 and all(hh[i] >= hh[i - 1] - 1e-9 * max(1.0, abs(hh[i - 1]))
                                for i in range(1, len(hh))),
          "hmm BW LL history monotone")
    # Posterior non-collapse: most rows must be confident for a clear sequence.
    confident = sum(1 for row in jh["gamma"] if max(row) > 0.9)
    frac = confident / 2400
    print(f"    hmm: confident gamma rows fraction={frac:.3f}")
    check(frac > 0.8, "hmm posteriors did not collapse to zero/flat")

    print(f"\nCLI checker: {checks} checks, {len(failures)} failures")
    if failures:
        print("CLI SCALE CHECK FAILED:")
        for m in failures:
            print(" -", m)
        return 1
    print("CLI SCALE CHECK PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
