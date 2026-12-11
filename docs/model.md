# Model and sign conventions

The solver analyses a straight, linear-elastic Euler–Bernoulli beam of length
`L` under transverse loads, with one-sided (unilateral) supports that may only
push the beam upward.

## Conventions

| quantity | meaning | sign |
| --- | --- | --- |
| `x` | station along the beam, `0 .. L` | — |
| `v(x)` | transverse displacement | upward positive |
| `theta(x)` | `dv/dx` | — |
| `M(x)` | bending moment, `M = EI v''` | sagging positive |
| `P`, `q(x)` | point / distributed load | upward positive (a downward load is negative) |
| `R` | support reaction | upward positive |
| `h` | support-surface elevation | the surface may only push: `v >= h` |

A **contact sample** is either *in contact* (`R > 0`, `v` meets the surface)
or *separated* (`R = 0`, `v > h`, gap `g = v - h > 0`). Elastic supports obey
`R = k (h - v)` while in contact; rigid supports impose `v = h`.

Because the sign convention is fixed and documented, "the support force points
the wrong way" is never an ambiguity: every reported reaction is upward, and a
separated support reports exactly zero.

## End conditions

The beam ends may be *simply supported* (`simple` / `pinned` — `v = 0`) or
*clamped* (`clamped` / `fixed` — `v = 0` and `v' = 0`). For a clamped end the
internal bending moment equals the bearing's reaction couple, which is reported
in `left_end_moment` / `right_end_moment` (sagging positive). A free end is not
supported because the beam needs a statically stable vertical support.

## Sections

The beam is divided into segments `[a, b]` of constant `EI`. Cross-section and
material changes are expressed as several sections; the solver only requires
that the sections tile `[0, L]` with `b > a` and `EI > 0`.

## Supports

* **Point support** — a single station, rigid or elastic (`kind` = `rigid` /
  `elastic`, with stiffness `k` in N/m).
* **Strip support** — a continuous one-sided elastic foundation over `[a, b]`
  with stiffness per unit length `k` (N/m²). It is sampled on the beam mesh;
  the reactions of the samples are summed into the reported strip reaction, and
  the *active fraction* reports how much of the strip is actually carrying load.

The strip's contact region is therefore resolved by the mesh, which is why a
mesh-refinement study is meaningful: the *top of the beam* and the extent of the
true contact region must agree between coarse and fine meshes, not just the
reaction magnitude.

## Solution method

Two independent solvers are provided:

1. **Production solver (`src/flex.cpp`)** — the exact flexibility
   (Green's-function) method. On a simply supported primary beam the bending
   moment due to a unit upward force at `s` is an explicit piecewise-linear
   function, and the applied-load moment is integrated exactly. The compliance
   matrix `H_ij = ∫ k_i k_j / EI dx` between contact forces is assembled with
   Gauss quadrature split at every kink, so the result is exact up to rounding
   and independent of the output mesh. Unilateral contact is a convex QP solved
   by a primal active-set method.
2. **Reference solver (`src/solver.cpp`)** — cubic Hermite beam finite
   elements with the same contact QP on the discrete compliance matrix. It uses
   a different discretisation, so agreement between the two is a genuine
   cross-check.

## Verification emitted with every result

A result is only reported `ok` when all of these pass:

* `force_equilibrium` — sum of all vertical reactions equals the applied
  vertical load (opposite sign).
* `moment_equilibrium` — moments of all vertical actions about `x = 0` vanish.
* `no_penetration` — no contact sample lies below its (effective) surface.
* `reaction_only_when_contact` — a sample carrying load is in contact and a
  separated sample carries none.
* `reaction_nonnegative` — no support pulls the beam down.
* `moment_field_consistent` — the reported probe moments match a bending-moment
  field rebuilt directly from statics (loads plus reactions), and vanish at the
  simple end bearings.
