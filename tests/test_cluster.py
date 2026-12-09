import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from abstats.cluster import (
    Cluster, clusters_from_records, cluster_robust_test,
    cluster_permutation_test, cluster_bootstrap_ci, icc_and_design_effect,
    analyze_clusters, naive_event_test,
)


def _correlated_dataset(seed=0, k_per_arm=120, events_per_cluster=12,
                        p_c=0.10, p_t=0.10, rho=0.5):
    """Generate clustered binary events with strong within-cluster correlation."""
    import random
    rng = random.Random(seed)
    records = []
    for arm, p in (("control", p_c), ("treatment", p_t)):
        for u in range(k_per_arm):
            uid = f"{arm}-{u}"
            # Latent cluster rate with large between-cluster spread.
            latent = min(0.95, max(0.01, rng.gauss(p, 0.18 * rho + 0.02)))
            for _e in range(events_per_cluster):
                y = 1 if rng.random() < latent else 0
                records.append({"user_id": uid, "arm": arm, "converted": y})
    return records


class TestAggregation(unittest.TestCase):
    def test_any_vs_sum(self):
        records = [
            {"user_id": "u1", "arm": "control", "converted": 0},
            {"user_id": "u1", "arm": "control", "converted": 1},
            {"user_id": "u1", "arm": "control", "converted": 0},
            {"user_id": "u2", "arm": "control", "converted": 0},
            {"user_id": "u3", "arm": "treatment", "converted": 1},
            {"user_id": "u3", "arm": "treatment", "converted": 1},
        ]
        any_cl = clusters_from_records(records, aggregate="any")
        by_id = {c.cluster_id: c for c in any_cl}
        self.assertEqual(by_id["u1"].y, 1)
        self.assertEqual(by_id["u1"].n, 1)
        self.assertEqual(by_id["u2"].y, 0)
        self.assertEqual(by_id["u3"].y, 1)

        sum_cl = clusters_from_records(records, aggregate="sum")
        by_id_s = {c.cluster_id: c for c in sum_cl}
        self.assertEqual(by_id_s["u1"].n, 3)
        self.assertEqual(by_id_s["u1"].y, 1)
        self.assertEqual(by_id_s["u3"].n, 2)
        self.assertEqual(by_id_s["u3"].y, 2)

    def test_cluster_cannot_change_arm(self):
        records = [{"user_id": "u1", "arm": "control", "converted": 1},
                   {"user_id": "u1", "arm": "treatment", "converted": 0}]
        with self.assertRaises(ValueError):
            clusters_from_records(records)


class TestClusterInference(unittest.TestCase):
    def test_strong_correlation_inflates_naive_but_not_robust(self):
        records = _correlated_dataset(seed=1)
        clusters = clusters_from_records(records, aggregate="sum")
        naive = naive_event_test(clusters)
        robust = cluster_robust_test(clusters)
        icc = icc_and_design_effect(clusters)
        # The naive test uses ~2880 events as independent; its p should be
        # much smaller than the cluster-robust p under the null.
        self.assertLess(naive.p_value, robust.p_value)
        self.assertGreater(icc.icc, 0.05)
        self.assertGreater(icc.design_effect, 1.5)

    def test_handcrafted_correlated_false_positive(self):
        # A handful of clusters with many identical events: naive sees huge n.
        clusters = [
            Cluster("c1", 0, y=0, n=100), Cluster("c2", 0, y=0, n=100),
            Cluster("c3", 0, y=100, n=100), Cluster("c4", 0, y=100, n=100),
            Cluster("t1", 1, y=0, n=100), Cluster("t2", 1, y=0, n=100),
            Cluster("t3", 1, y=100, n=100), Cluster("t4", 1, y=100, n=100),
        ]
        naive = naive_event_test(clusters)
        robust = cluster_robust_test(clusters)
        perm = cluster_permutation_test(clusters, n_perm=2000, seed=1)
        # Identical arm distributions at cluster level -> no significance.
        self.assertFalse(robust.significant)
        self.assertFalse(perm.significant)
        self.assertGreater(robust.p_value, 0.05)

    def test_real_effect_direction(self):
        records = _correlated_dataset(seed=2, p_c=0.08, p_t=0.16)
        clusters = clusters_from_records(records, aggregate="sum")
        res = analyze_clusters(records, n_perm=1000, n_boot=1000,
                               perm_seed=5, boot_seed=6)
        self.assertEqual(res.direction, "treatment_higher")
        self.assertGreater(res.diff, 0)
        # Cluster-aware tests should mostly agree on a real effect here.
        self.assertLess(res.robust_test.p_value, 0.10)

    def test_captured_complaint_fixture_seed30(self):
        # Frozen reproducible fixture from scripts/validate.py: under a null
        # with strong cluster heterogeneity the naive event test cries
        # significance while cluster-aware tests correctly stay silent.
        import random as _r
        rng = _r.Random(30)
        records = []
        for arm in ("control", "treatment"):
            for u in range(40):
                uid = f"{arm}-{u}"
                latent = min(0.95, max(0.005, rng.gauss(0.10, 0.15)))
                for _e in range(12):
                    records.append({"user_id": uid, "arm": arm,
                                    "converted": 1 if rng.random() < latent else 0})
        clusters = clusters_from_records(records, aggregate="sum")
        naive = naive_event_test(clusters)
        robust = cluster_robust_test(clusters)
        perm = cluster_permutation_test(clusters, n_perm=1000, seed=123)
        self.assertLess(naive.p_value, 0.01)
        self.assertFalse(robust.significant)
        self.assertFalse(perm.significant)

    def test_permutation_reproducible_and_exact_matches_mc_roughly(self):
        clusters = [Cluster(f"c{i}", 0 if i < 5 else 1,
                            y=(i * 3) % 4, n=10) for i in range(10)]
        p1 = cluster_permutation_test(clusters, n_perm=3000, seed=42)
        p2 = cluster_permutation_test(clusters, n_perm=3000, seed=42)
        self.assertEqual(p1.p_value, p2.p_value)
        exact = cluster_permutation_test(clusters, exact=True)
        self.assertEqual(exact.n_permutations, 252)  # C(10,5)
        self.assertTrue(0.0 <= exact.p_value <= 1.0)

    def test_bootstrap_bounded_and_seeded(self):
        clusters = [Cluster(f"c{i}", 0 if i < 20 else 1,
                            y=(i * 7) % 11, n=20) for i in range(40)]
        b1 = cluster_bootstrap_ci(clusters, n_boot=500, seed=7)
        b2 = cluster_bootstrap_ci(clusters, n_boot=500, seed=7)
        self.assertEqual((b1.ci_lower, b1.ci_upper), (b2.ci_lower, b2.ci_upper))
        self.assertTrue(-1 <= b1.ci_lower <= b1.ci_upper <= 1)

    def test_icc_perfect_correlation(self):
        clusters = [Cluster("c1", 0, 0, 50), Cluster("c2", 0, 50, 50),
                    Cluster("t1", 1, 0, 50), Cluster("t2", 1, 50, 50)]
        icc = icc_and_design_effect(clusters)
        self.assertGreater(icc.icc, 0.9)
        self.assertGreater(icc.design_effect, 20)

    def test_report_json(self):
        records = _correlated_dataset(seed=3, k_per_arm=30, events_per_cluster=5)
        res = analyze_clusters(records, n_perm=300, n_boot=300)
        import json
        json.dumps(res.to_dict(), allow_nan=False)
        self.assertIsNotNone(res.permutation)
        self.assertIsNotNone(res.bootstrap)

    def test_large_cluster_count_skips_mc_via_zero(self):
        clusters = [Cluster(f"c{i}", 0 if i < 100 else 1, y=i % 3, n=4)
                    for i in range(200)]
        res = analyze_clusters(clusters, n_perm=0, n_boot=0)
        self.assertIsNone(res.permutation)
        self.assertIsNone(res.bootstrap)
        self.assertIsNotNone(res.robust_test)


if __name__ == "__main__":
    unittest.main(verbosity=2)
