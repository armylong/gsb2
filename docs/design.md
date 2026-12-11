# Energy review tool — numerical design

## What the tool computes

Given records `(t_i, y_i, w_i)` (plus optional auxiliary columns), it reports for a
requested time range:

* the weighted least-squares **slope** of `y` against physical time and its
  standard error, with a verdict (`Trend / Constant / Missing / Indeterminate /
  Missing measurements only / Non-finite only`),
* the **weighted total** `Σ wᵢ yᵢ` and the unweighted total `Σ yᵢ`,
* the **range in which a verdict is possible** (first/last usable timestamp,
  number of usable / missing / non-finite records, and — when a split time is
  given — one report per segment before / after the split),
* per-column verdicts with an explicit `Indeterminate` state, so that a
  near-constant or numerically flat column is never silently reported as
  "no change".

## Why the naive version is wrong

Two failures are reported in the problem statement:

1. *Changing the time origin (midnight vs boot) changes the trend.*  A least
   squares fit computed in raw coordinates solves
   `Δ = Σw·Σwt² − (Σwt)²`, `slope = (Σw·Σwty − Σwt·Σwy) / Δ`.
   Both `Σwt²` and `(Σwt)²` are `O(n·T²)` with `T` the absolute clock; the
   difference is `O(n·s²)` with `s` the observation span.  For `T = 1.7e9 s`
   and `s = 1e3 s` the cancellation costs ~12 decimal digits, and shifting the
   origin changes which digits are lost.  The slope then *is* origin dependent.

2. *Weighted long-term trends flip sign.*  In double precision the weighted
   numerator `Σw·Σwty − Σwt·Σwy` is a difference of two `O(n·w·T·y)`
   quantities; with large or strongly unequal weights it can lose all its
   significant digits, and the sign of the result becomes rounding noise.

## The fix used here

**All sums are exact fixed-point integers, and the slope is an exact rational
function of those sums.**

* A `double` is a dyadic rational `m · 2^e` with a 53-bit integer mantissa.
  Every product this tool needs is a product of a few such mantissas and the
  integer timestamp `t`, so it fits in at most 128 bits and splits **exactly**
  into a couple of 64-bit words (no rounding, no FMA double-double tricks).
  Each word is added, at a fixed binary scale `Q = 2^-4300` (below the
  smallest subnormal product), into a big-integer accumulator
  (`include/et/exact.hpp`, `include/et/bigint.hpp`).  Addition is integer
  addition: associative, commutative, and exactly reversible by subtraction.

* The thirteen sums used below are *exact integers* equal to
  `value · 2^4300`:

  ```
  A = Σw,  B = Σwt,    C = Σwt²,  D = Σwy,  E = Σwty,  F = Σwy²,  G = Σw²
  A0= Σ1,  B0= Σt,     C0= Σt²,   D0= Σy,   E0= Σty,   F0= Σy²
  ```

  Because integer addition is associative and commutative, **any split into
  chunks, merged in any order, yields exactly the same sums** as a single
  pass.  And because adding then subtracting a row restores the accumulator
  exactly, rolling windows are exact too.

* The slope is evaluated without ever subtracting large rounded numbers:

  ```
  Δ     = A·C − B²          (exact integer, scale 2^(2Q))
  Num   = A·E − B·D         (exact integer, scale 2^(2Q))
  slope = Num / Δ           (one final correctly-rounded division)
  ```

  `Δ`, `Num` are big-integer products and differences.  Algebraically both are
  invariant under `t → t + c` for **any** `c`:

  ```
  Num(c)   = A(E + cD) − (B + cA)D = Num
  Δ(c)     = A(C + 2cB + c²A) − (B + cA)² = Δ
  ```

  and `c` is a whole number of seconds, so the accumulation itself is exact.
  Hence **the slope is bit-identical under any change of time origin**.  The
  origin is used *only* to print timestamps (`t − origin`, wrapping mod 2^64).

* Standard error (frequency-weight semantics; scale invariant):

  ```
  bracket = F·Δ − D²·C − A·E² + 2·B·D·E      (exact integer)
  SSE     = bracket / Δ                       (residual sum of squares)
  n_eff   = A² / G                            (Kish effective sample size)
  var     = SSE · A / ((n_eff − 2)·Δ)
  slope_err = sqrt(var)
  ```

  `n_eff` and the division are done from the exact integers, so the error is
  origin- and merge-invariant too.  If the error overflows the double range
  while the slope is still representable, the slope is reported and the error
  is flagged (`standard error exceeds representable range`) instead of being
  discarded.

## Verdicts

The report never turns "cannot decide" into "no change":

| condition | status |
|---|---|
| no records at all | `missing` |
| records exist, every `y` is NaN (缺测) | `all_missing` |
| records exist, no finite `y` (all ±inf) | `non_finite_only` |
| every usable `y` bit-identical: `n·Σy² − (Σy)² = 0` exactly | `constant` (proven no change) |
| all usable timestamps identical: `n·Σt² − (Σt)² = 0` exactly | `coincident_times` |
| `A = 0` (all weights zero) | `too_few_effective` |
| `n_eff ≤ 2` (no residual degrees of freedom) | `too_few_effective` |
| otherwise | `trend` |

Note there is **no condition-number veto**: with exact arithmetic a large
`A·C/Δ` does not limit precision (it is reported as a diagnostic).  A naive
double implementation would need such a gate; an exact one would be wrong to
reject those perfectly solvable datasets (e.g. three points on a line).

Columns get their own verdict.  `constant` requires every finite value to be
bit-identical (proven from the exact spread); `indeterminate` covers too few
points, coincident column timestamps, and — importantly — a **near-constant**
column whose relative spread is below `1e-13`, where the sign of any slope is
decided by a few ulps and must not be reported as a trend.

Additionally, if the **weighted and unweighted slopes have opposite signs**
the report sets `weight_sign_flip` — the direct signal for "加权重后趋势翻号".

## Time origin, segments, ranges

A least-squares slope is a property of the *physical* process, so the tool
never fits against a display origin.  `--origin` only shifts the printed
timestamps.  Before/after segments (`--split`), restricted ranges
(`--range`), and rolling windows are each accumulated as their own exact
`State`, routed by the row's physical timestamp; a range report therefore
contains exactly the rows with `lo ≤ t < hi` and nothing else.

## Memory

Batch processing is streaming: the state is 13 superaccumulators (≈13 KiB).
A million-row file never materialises rows in memory.  Rolling windows keep only
the rows inside the window, and update the exact accumulators by adding the
entering row and subtracting the leaving one, so a window report is exactly
equal to a batch report over the same subset.

## Testing

* `tests/unit_tests.cpp` — exactness/invariance invariants, edge verdicts.
* `tests/oracle.py` + `tests/oracle_test.sh` — independent Python
  `fractions.Fraction` oracle on a small sample (exact rational least squares,
  no shared code).
* `tests/fuzz_oracle.py` — the same oracle over 100+ randomized inputs.
* `tests/scale_test.sh` — 1,000,000 rows: relative slope error vs a
  closed-form collinear model, peak RSS, and chunk/merge-order equality.
* `tests/cli_test.sh` — end-to-end CLI contract checks.
