# ope — numerically robust, statistically faithful offline policy evaluation

A header-only C++17 library for offline (logged) policy evaluation. It provides:

* **log-space sequence likelihood** for trajectories with tens of thousands of
  steps (`ope/trajectory.h`),
* **importance-weighted policy-value estimation** with variance, confidence
  intervals and effective-sample-size diagnostics (`ope/estimators.h`),
* **exact, order-invariant floating-point summation** underpinning both
  (`ope/numeric.h`).

Everything is standard C++17, no exceptions, no external dependencies. Every
value that leaves the public API is finite; where a true magnitude lies outside
the range of `double`, the log magnitude is reported alongside a saturated
`value`.

## Why the old implementation failed, and what changed

| Symptom | Cause | Fix |
|---|---|---|
| Likelihood underflows to `0`/`NaN` after a few hundred steps | Per-step probabilities are multiplied in value space; the product leaves the representable range and then `0 * inf` produces `NaN`. | All products become **sums of logs** accumulated in `ExactSum` (`score_trajectory`, `sequence_log_likelihood`). A 100 000-step trajectory with per-step log density `-900` yields the finite `-9e7`. |
| Estimates systematically *over*-estimated even where the truth is known | The weighted (self-normalised) estimator has an `O(1/n)` bias, and its variance was estimated with a formula that assumed unbiasedness. Mixing the two silently adds a one-sided bias. | Two estimators are exposed separately. The unnormalised estimator is **exactly unbiased** when `E[w|g|]` is finite (proved and tested); the self-normalised estimator reports a **provable leading-order bias bound** in `bias_order`. |
| Effective sample size inflated under extreme weight concentration | ESS was computed as `(Σw)² / Σw²` with raw `w`; squaring tiny weights underflows to zero, so `0/0` or a bogus large value is returned. | Weight diagnostics are evaluated on weights **scaled by their max**, all in `(0,1]`, with exact accumulation. `max_weight_share` and `weight_cv2` are reported too, and `bias_order` uses `Var(w)/E[w]²`. |
| Variance estimate drifts when samples are reordered / re-batched | Running (Welford) or pairwise means are order-dependent to within rounding; batching compounds it. | All sums use **Shewchuk exact summation** over max-scaled terms. The result is the *correctly rounded exact sum*, so it is a function of the multiset of inputs alone. Tests assert **bit-for-bit equality** under permutation and arbitrary batch regrouping. |
| Values `~1e-300` and weight variance ratios `~1e600` blow up | Materialising `w_i`, `w_i²`, `w_i g_i` overflows or underflows. | Terms are kept as `(sign, log|term|)` and summed as `sign·exp(log|term| − M)` with `M = max log|term|`. The exponent is `<= 0`, so overflow is impossible and `log_abs_value` survives even when the value itself is `1e-400`. |

## Design notes

### Exact, order-invariant summation (`ExactSum`)

`ExactSum` implements Shewchuk's expansion sum — the algorithm behind
`math.fsum`. It maintains a non-overlapping expansion; `value()` performs the
same final correctly-rounded step as CPython's `msum`/`sum_exact` (including
the half-even fix-up across partials). The returned double is therefore the
correctly rounded exact real-number sum, which by definition does not depend on
order. `merge()` concatenates two expansions and renormalises them (in a
total order over the multiset) so the invariant survives; splitting a stream
into arbitrary batches and merging them in any order returns the identical
double. The implementation is checked bit-for-bit against `math.fsum`, and the
tests check permutation and batch invariance bit-for-bit rather than to a
tolerance.

### Log-domain scaling in the estimator

For every quantity `t_i = w_i g_i` we work with `(sign_i, log|t_i|)`. Writing
`M = max_i log|t_i|`, the sums

```
Σ t_i   = e^M  · Σ sign_i exp(log|t_i| − M)
Σ t_i²  = e^{2M} · Σ exp(2(log|t_i| − M))
```

are computed with `ExactSum`. Powers of `e` are never taken on the unscaled
values. The final result is assembled as `log|estimate| = M − log n + log(Σscaled)`.

Consequences:

* a value of `1e-250` (or `1e-400`) yields a correct `log_abs_value`; `value`
  itself saturates to `0` only when it is genuinely below `DBL_MIN`,
* a weight variance ratio like `1e600` is handled as `exp(600·log 10)` of
  *scaled* terms, and the reported log scale is `log_variance`,
* the estimator **never** produces `NaN` or `±inf`; `ImportanceEstimate::all_finite()`
  is the machine-checkable contract, exercised on every test.

### Estimators and bias

* **Unnormalized IS** `V̂ = (1/n) Σ w_i g_i` is unbiased for any reward with
  finite `E[w|g|]`. Tests verify the Monte-Carlo mean tracks the analytic truth
  within noise and shows **no growth of bias with `n`**.
* **Weighted (SNIS)** `V̂ = Σ w_i g_i / Σ w_i` is consistent; its bias is
  `O(1/n)`. The leading-order bound reported in `bias_order` is

  ```
  |bias| ≲ osc(g) · (1 + Var(w)/E[w]²) / n
  ```

  where `osc(g) = max g − min g`. Tests confirm the measured bias sits below
  this bound and shrinks with `n`.
* Variance for the unnormalized estimator is the exact sample variance of the
  summands; for SNIS it is the delta-method variance
  `n·Σ w_i² (g_i − m)² / ((n−1)Σw_i²)`. Both are validated against a measured
  Monte-Carlo variance (ratio ≈ 1) and a 95% CI **coverage** test (≈ 0.95).

### Effective sample size

`ESS = (Σw)² / Σw²`, computed on max-scaled weights so it is exact in the
range actually needed. It lies in `[0, n]`; one dominant sample gives
`ESS → 1`, and `weight_cv2 = n/ESS − 1` quantifies the concentration. This is
what fixes the "ESS looks huge while one sample dominates" report.

### Long trajectories

`score_trajectory` sums per-step log ratios exactly, so length is irrelevant
numerically. A per-step `-inf` (a zero-probability action) sets
`zero_weight` and stores the finite sentinel `kLogFloor`, never `-inf`; `NaN`
/ `+inf` inputs are counted in `nonfinite_steps` and skipped rather than
propagated. The accumulator's `add_steps` streams raw step logs into the exact
accumulator, so chunked reduction is bit-identical to scoring the whole
sequence at once.

## Quick start

```cpp
#include "ope/ope.h"

// 1) Score a long trajectory from per-step log densities.
std::vector<double> log_ratio   = /* log pi_eval - log pi_behavior, per step */;
std::vector<double> log_target  = /* log pi_target, per step */;
ope::TrajectoryLikelihood tl = ope::score_trajectory(log_ratio, log_target);
// tl.log_weight, tl.log_target are finite for any length.

// 2) Estimate policy value with uncertainty.
std::vector<ope::Sample> samples;   // {log_weight, reward}
ope::ImportanceEstimate e =
    ope::estimate(samples, ope::EstimatorKind::Unnormalized, 0.95);
// e.value, e.variance, e.ci_low/ci_high, e.effective_sample_size,
// e.all_finite()

// 3) Or stream in batches.
ope::PolicyValueAccumulator acc;
for (batch : batches) acc.add_batch(batch);
auto est = acc.finalize(ope::EstimatorKind::Weighted, 0.95);
```

## Building and testing

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
ctest --test-dir build --output-on-failure
./build/ope_bench
```

To run the suite under address/undefined-behaviour sanitizers:

```sh
cmake -S . -B build-asan -DOPE_SANITIZE=ON -DCMAKE_BUILD_TYPE=Debug
cmake --build build-asan -j
ctest --test-dir build-asan --output-on-failure
```

The tests are self-contained (no test framework dependency):

| Binary | Covers |
|---|---|
| `test_numeric` | exact sum vs. compensated reference, exactness on representable inputs, permutation & batch-merge invariance, cancellation, finite guards, log-sum-exp, normal quantiles |
| `test_trajectory` | 120k-step sequences, underflow-free log weights, zero-probability steps, NaN/inf accounting, permutation invariance, chunked reduction |
| `test_estimators` | analytic unbiasedness, no upward bias drift in `n`, SNIS bias within its bound, heavy-tailed weights, ESS honesty under concentration, `1e-250` densities, bitwise permutation/batch invariance, non-finite handling, 95% CI coverage, degenerate inputs |
| `test_robustness` | randomized adversarial inputs: 2 500 datasets mixing NaN, ±inf, denormals and DBL_MAX extremes, asserting every reported number is finite and every diagnostic stays in range |

## Complexity and memory

* `score_trajectory`: `O(length)`, no allocation beyond the `ExactSum`
  expansion (typically a handful of doubles).
* `estimate`: `O(n)` time, `O(1)` extra memory beyond input.
* `PolicyValueAccumulator`: `O(1)` amortised per sample, 16 bytes per retained
  sample; `finalize()` is `O(n)` and order-invariant.

Throughput on a laptop-class arm64 machine (`ope_bench`, `-O2`): ~100k
trajectory steps in ~2.5 ms; 1M-sample estimate in ~110–150 ms.

## File layout

```
include/ope/numeric.h        finite-safe primitives, ExactSum, log-sum-exp, quantiles
include/ope/trajectory.h     log-space sequence likelihood & streaming reduction
include/ope/estimators.h     importance-weighted value, variance, ESS, bias bound
include/ope/ope.h            umbrella header
tests/                       self-contained test binaries
bench/bench.cpp              throughput sanity check
```
