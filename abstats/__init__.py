"""abstats -- a statistically rigorous, pure-stdlib local A/B experiment engine.

Modules
-------
mathx
    Distribution primitives (normal / chi-square / Student-t / beta).
intervals
    Bounded proportion and difference confidence intervals.
imbalance
    Traffic allocation / Sample Ratio Mismatch detection.
fixed
    Fixed-sample two-proportion score and Fisher exact tests.
sequential
    Anytime-valid betting e-process (Ville) and group-sequential alpha spending.
cluster
    Cluster/user-aggregated correlated observations: sandwich, permutation,
    bootstrap, ICC / design effect.
stratified
    CMH / Mantel-Haenszel / direct-standardization stratified analysis.
engine
    One-call :func:`analyze_experiment` and CSV loading.

Quick start
-----------
>>> from abstats import analyze_experiment
>>> report = analyze_experiment(control=(10000, 120), treatment=(10000, 145))
>>> print(report.summary["conclusion"])
"""

from .mathx import (
    norm_cdf, norm_ppf, norm_sf, chi2_sf, betainc, beta_ppf,
)
from .intervals import (
    ProportionCI, DifferenceCI, RiskRatioCI,
    wilson_ci, jeffreys_ci, clopper_pearson_ci, proportion_ci,
    newcombe_diff_ci, risk_ratio_ci,
)
from .imbalance import (
    ImbalanceResult, ArmAllocation, check_allocation, check_split_ratio,
)
from .fixed import (
    TwoProportionResult, compare_proportions, two_proportion_z_test, fisher_exact,
)
from .sequential import (
    SequentialVerdict, AlwaysValidSequential, GroupSequentialTest,
    LookResult, group_sequential, run_always_valid, reduce_ratio,
)
from .cluster import (
    Cluster, ClusterAnalysis, clusters_from_records,
    cluster_robust_test, cluster_mean_test, cluster_permutation_test,
    cluster_bootstrap_ci, icc_and_design_effect, analyze_clusters,
)
from .stratified import (
    Stratum, StratifiedAnalysis, strata_from_records, stratified_analysis,
)
from .engine import (
    ExperimentReport, analyze_experiment, read_csv_records, analyze_csv,
)

__version__ = "1.0.0"

__all__ = [
    # math
    "norm_cdf", "norm_ppf", "norm_sf", "chi2_sf", "betainc", "beta_ppf",
    # intervals
    "ProportionCI", "DifferenceCI", "RiskRatioCI",
    "wilson_ci", "jeffreys_ci", "clopper_pearson_ci", "proportion_ci",
    "newcombe_diff_ci", "risk_ratio_ci",
    # imbalance
    "ImbalanceResult", "ArmAllocation", "check_allocation", "check_split_ratio",
    # fixed
    "TwoProportionResult", "compare_proportions", "two_proportion_z_test",
    "fisher_exact",
    # sequential
    "SequentialVerdict", "AlwaysValidSequential", "GroupSequentialTest",
    "LookResult", "group_sequential", "run_always_valid", "reduce_ratio",
    # cluster
    "Cluster", "ClusterAnalysis", "clusters_from_records",
    "cluster_robust_test", "cluster_mean_test",
    "cluster_permutation_test", "cluster_bootstrap_ci",
    "icc_and_design_effect", "analyze_clusters",
    # stratified
    "Stratum", "StratifiedAnalysis", "strata_from_records", "stratified_analysis",
    # engine
    "ExperimentReport", "analyze_experiment", "read_csv_records", "analyze_csv",
    "__version__",
]
