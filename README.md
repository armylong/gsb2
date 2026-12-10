# 2D Elastic Wave Propagation — Spectral-Element Time-Domain Solver

A C++17 program for seismic wavefield simulation in a **2D heterogeneous
elastic medium**.  It replaces a first/second-order finite-difference scheme that
suffered from heavy numerical dispersion, strong artificial reflections at the
computational boundary, and late-time instability, with:

* a **high-order (spectral) element** discretisation on Gauss-Lobatto-Legendre
  nodes (configurable polynomial degree, default 4) — dramatically lower
  phase/dispersion error than second order at the same node count;
* an **energy-dissipative graded absorbing layer** around the physical domain
  that attenuates outgoing wavefronts by many orders of magnitude while
  remaining unconditionally stable over long integrations;
* a **symplectic velocity-Verlet** time integrator whose discrete mechanical
  energy is conserved with no secular drift in a closed, undamped domain;
* **up-front stability verification** (rejects an unstable `dt` before any
  stepping) and **per-step finiteness guards**, with all dynamic memory held in
  RAII containers (no leaks / no out-of-bounds, verified under ASan+UBSan).

## Build

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
ctest --test-dir build --output-on-failure
```

Requires a C++17 compiler and CMake ≥ 3.16. No external libraries.

## Run

```sh
./build/ew_sim \
  --nx 48 --nz 24 --degree 4 \
  --x0 0 --x1 2 --z0 0 --z1 1 \
  --model gradient --f0 8 \
  --sx 1.0 --sz 0.5 --dirx 1 --dirz 0 \
  --rx 1.4 --rz 0.5 --rx 0.8 --rz 0.3 \
  --tend 1.5 --out trace.dat
```

The output file has a commented header and one row per time sample:
`t  r0  r1 ...` (vertical velocity `vz` at each receiver by default).

Run `./build/ew_sim --help` for the full option list.

## Governing equations

Isotropic, spatially variable density `rho`, Lamé parameters `lambda`, `mu`
(`mu = rho v_s^2`, `lambda = rho (v_p^2 - 2 v_s^2)`):

```
rho u_tt + d rho u_t = div(sigma) + f          (momentum, u = (u_x, u_z))
sigma = lambda (div u) I + 2 mu eps(u)          (constitutive, eps = sym grad u)
```

`d(x) >= 0` is the absorbing-layer damping (zero on the physical interior) and
`f` is the controlled source body force (Ricker / Gaussian-derivative / linear
sweep wavelet).

## Discretisation

Elements are axis-aligned rectangles carrying `(degree+1)^2` GLL nodes.  On a
tensor-product GLL element the reference-to-physical map is diagonal and its
Jacobian is a per-element constant, so the discrete gradient and its adjoint
satisfy the **summation-by-parts** identity exactly.  With a lumped (diagonal)
mass matrix this yields a stiffness operator `K` that is symmetric under the
mass inner product and is the exact gradient of the discrete potential energy
`1/2 u^T K u` — the property that makes energy conservation possible.

Material parameters are stored **per element and per GLL point**, so a
density/modulus jump may sit on any element face and is represented exactly,
while a smooth medium is sampled spectrally.

## Why it removes the original failure modes

| Symptom (old scheme) | Cause | Fix here |
|---|---|---|
| Severe numerical dispersion | 2nd-order stencil | GLL spectral elements; error falls far faster than O(h^2) with refinement (see tests) |
| Strong boundary reflections | reflecting/hard wall | graded absorbing layer, normalised to a target optical depth |
| Late-time divergence | non-dissipative or badly-posed boundary | absorbing term only removes energy; `dt` verified against a rigorous spectral bound up front |
| Energy not conserved | non-symplectic update | velocity-Verlet + summation-by-parts operator |

## Verification (in `tests/`)

* **`energy`** — a closed (periodic, undamped, undriven) domain: mechanical
  energy stays in a small band with no secular drift over 50k steps, and the
  band shrinks as O(dt^2) as the time step is halved (measured ratios ≈ 4.0).
  Also checks that `K` is symmetric, has the exact rigid-body null space, and
  equals the potential-energy gradient by finite differences.  A closed box with
  a sharp 2× modulus/density interface conserves energy to ~1e-4 over 20k steps,
  showing conservation survives material discontinuities.
* **`convergence`** — an exact P-wave analytic solution: the L2 error falls
  monotonically with refinement at ≥ 2nd order; at equal node counts degree 4
  is thousands of times more accurate than degree 2; degree 8 on a 4×4 mesh
  already reaches ~1e-9 relative error.  It also measures the **numerical phase
  speed** of a single mode against the exact `omega = vp k`: at 17 nodes/dir the
  degree-4 phase error is ~750× smaller than degree 2, and for short waves at
  matched node counts it is ~2300× smaller — the direct answer to the
  dispersion problem.
* **`absorption`** — a source fired in a box: at normal incidence the reflected
  amplitude is ~300× smaller than at a rigid wall, the residual interior energy
  after the wavefront has left is a few tenths of a percent of the rigid-wall
  case, and a 20 s integration drains energy monotonically without blowing up.
* **`stability_api`** — oversize `dt`, unphysical/negative material, empty mesh,
  out-of-domain source, and wrong-size state all throw clear errors before
  stepping; automatic `dt` is stable; repeated runs are clean under ASan/UBSan.

## Layout

```
include/ew/   public headers (gll, model, mesh, operator, wavelet, solver, common)
src/          implementation
apps/         simulate.cpp — command-line driver
tests/        the four verification programs above + tiny test harness
```

## Notes and limits

* The absorbing layer is a **physical sponge** (viscous damping), not a
  split-field PML.  It is deliberately chosen because it is strictly
  dissipative and therefore cannot generate the late-time instability that a
  stretched-coordinate PML can on heterogeneous elastic media.  Absorption
  improves as the layer is resolved (≥ ~6–8 nodes across the layer); very thin,
  under-resolved layers still reflect noticeably.
* The mesh is rectilinear (axis-aligned elements).  Curved or unstructured
  meshes would require per-point metric terms; the operator is written so that
  this extension is local to `Element`.
