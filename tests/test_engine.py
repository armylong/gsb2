import json
import os
import random
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from abstats.engine import analyze_experiment, analyze_csv, read_csv_records


def _make_records(seed=0, n_users=300, repeated=True, strata=True, effect=0.0):
    rng = random.Random(seed)
    records = []
    stratum_names = ["mobile", "web"] if strata else [None]
    for arm, p in (("control", 0.10), ("treatment", 0.10 + effect)):
        for u in range(n_users):
            sid = rng.choice(stratum_names)
            uid = f"{arm}-{u}"
            latent = min(0.5, max(0.01, rng.gauss(p, 0.03)))
            n_events = rng.randint(1, 4) if repeated else 1
            for _e in range(n_events):
                y = 1 if rng.random() < latent else 0
                row = {"user_id": uid, "arm": arm, "converted": y}
                if strata:
                    row["stratum"] = sid
                records.append(row)
    return records


class TestEngineCountsPath(unittest.TestCase):
    def test_counts_report(self):
        rep = analyze_experiment(control=(10000, 100), treatment=(10000, 170),
                                 alpha=0.05, run_sequential=False,
                                 run_cluster=False, run_stratified=False)
        self.assertEqual(rep.engine, "abstats")
        self.assertTrue(rep.fixed.significant)
        self.assertFalse(rep.allocation.srm_detected)
        d = rep.to_dict()
        json.dumps(d, allow_nan=False)
        self.assertIn("conclusion", rep.summary)
        self.assertEqual(rep.summary["overall_status"], "significant")

    def test_srm_status_dominates(self):
        rep = analyze_experiment(control=(9000, 90), treatment=(1000, 10),
                                  expected_ratio=(0.5, 0.5),
                                  run_sequential=False, run_cluster=False,
                                  run_stratified=False)
        self.assertTrue(rep.allocation.srm_detected)
        self.assertEqual(rep.summary["overall_status"], "invalid_allocation")

    def test_insufficient(self):
        rep = analyze_experiment(control=(0, 0), treatment=(10, 1),
                                 run_sequential=False, run_cluster=False,
                                 run_stratified=False)
        self.assertEqual(rep.summary["overall_status"], "insufficient_data")


class TestEngineRecordsPath(unittest.TestCase):
    def test_full_pipeline_with_clusters_and_strata(self):
        records = _make_records(seed=1, n_users=120)
        rep = analyze_experiment(records=records, alpha=0.05, seed=20261210)
        self.assertTrue(rep.has_repeated_clusters)
        self.assertTrue(rep.has_strata)
        self.assertIsNotNone(rep.sequential)
        self.assertIsNotNone(rep.cluster)
        self.assertIsNotNone(rep.stratified)
        # Report is fully JSON serializable.
        text = rep.to_json()
        json.loads(text)
        # Every CI in the report stays in bounds.
        uc = rep.summary["user_conversion"]["control"]["ci"]
        ut = rep.summary["user_conversion"]["treatment"]["ci"]
        self.assertTrue(0 <= uc["lower"] <= uc["upper"] <= 1)
        self.assertTrue(0 <= ut["lower"] <= ut["upper"] <= 1)
        dci = rep.summary["user_conversion"]["diff_ci"]
        self.assertTrue(-1 <= dci["lower"] <= dci["upper"] <= 1)
        # Cluster section carries the correlation diagnostics.
        self.assertGreaterEqual(rep.cluster.icc.design_effect, 1.0)

    def test_null_experiment_engine_sequential_not_over_rejecting(self):
        # Small end-to-end null run through the engine's default sequential.
        fp = 0
        for seed in range(40):
            records = _make_records(seed=1000 + seed, n_users=200,
                                    repeated=False, strata=False)
            rep = analyze_experiment(records=records, alpha=0.05, seed=seed,
                                    n_perm=500, n_boot=500)
            if rep.sequential.reject:
                fp += 1
        self.assertLessEqual(fp / 40, 0.15)

    def test_reproducible_cluster_monte_carlo(self):
        records = _make_records(seed=5, n_users=80)
        r1 = analyze_experiment(records=records, seed=4242, n_perm=800, n_boot=800)
        r2 = analyze_experiment(records=records, seed=4242, n_perm=800, n_boot=800)
        self.assertEqual(r1.cluster.permutation.p_value,
                         r2.cluster.permutation.p_value)
        self.assertEqual(r1.cluster.bootstrap.ci_lower,
                         r2.cluster.bootstrap.ci_lower)

    def test_sequential_state_injection(self):
        from abstats.sequential import AlwaysValidSequential
        records = _make_records(seed=9, n_users=100, repeated=False, strata=False)
        seq = AlwaysValidSequential(alpha=0.05)
        # Drive from user-level rows directly.
        for rec in records:
            seq.observe(rec["arm"], rec["converted"])
        rep = analyze_experiment(records=records, sequential_state=seq,
                                 run_cluster=False, run_stratified=False)
        self.assertAlmostEqual(rep.sequential.peak_e, seq.verdict().peak_e)


class TestCSV(unittest.TestCase):
    def test_csv_roundtrip(self):
        records = _make_records(seed=2, n_users=60)
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, "exp.csv")
            import csv
            with open(path, "w", newline="", encoding="utf-8") as fh:
                writer = csv.DictWriter(
                    fh, fieldnames=["user_id", "arm", "converted", "stratum"])
                writer.writeheader()
                writer.writerows(records)
            loaded = read_csv_records(path)
            self.assertEqual(len(loaded), len(records))
            rep = analyze_csv(path, alpha=0.05, n_perm=300, n_boot=300)
            self.assertIsNotNone(rep.stratified)
            out = os.path.join(td, "report.json")
            rep.write_json(out)
            with open(out, encoding="utf-8") as fh:
                data = json.load(fh)
            self.assertEqual(data["engine"], "abstats")


if __name__ == "__main__":
    unittest.main(verbosity=2)
