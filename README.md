# Unilateral-contact Euler–Bernoulli beam solver

A C++17 solver for a linear-elastic thin beam on one-sided supports, built to
compare load cases where a soft support is advanced under the beam and then
withdrawn. It reports displacement, bending moment and every support reaction,
and refuses to report success unless the result passes its own equilibrium and
contact checks.

## Build and run

```sh
make                 # builds ./beam_solver
make beam_tests      # builds ./beam_tests
./beam_tests         # unit + cross-check + regression tests

# Solve a problem given as JSON, on the mesh stored in the file:
./beam_solver solve cases/two_crossings.json --out result.json

# Or override the mesh resolution (used for refinement studies):
./beam_solver solve cases/two_crossings.json --mesh 0.001 --out result.json

# Pretty-print a normalised problem (direction/section echo):
./beam_solver normalize cases/two_crossings.json
```

CMake is also supported (`cmake -S . -B build && cmake --build build`).

## Acceptance harness

`tools/acceptance.py` runs the compiled CLI over the bundled cases, re-derives
an independent reference with `reference/reference.py` (plain-Python
flexibility method, no shared code), and checks:

* the no-contact, fixed-contact and reaction-switch reference regimes;
* continuity of force and displacement when the support surface is approached
  from either side of a critical height;
* stability of the contact region when the mesh is relocated;
* the two-contact-critical-crossing input: refined-mesh probe displacement
  relative error `< 0.5%` and support-reaction-sum error `< 0.1%` of the total
  load, cross-checked against the independent reference.

```sh
make && python3 tools/acceptance.py
```

## Input format

```json
{
  "length": 2.4,
  "mesh_size": 0.002,
  "bc": { "left": "simple", "right": "simple" },
  "sections": [
    { "a": 0.0, "b": 0.8, "EI": 30000.0 },
    { "a": 0.8, "b": 1.6, "EI": 12000.0 },
    { "a": 1.6, "b": 2.4, "EI": 45000.0 }
  ],
  "point_loads": [ { "x": 0.35, "P": -260.0 } ],
  "dist_loads":  [ { "a": 0.85, "b": 1.55, "q0": -80.0, "q1": -80.0 } ],
  "supports": [
    { "type": "strip", "a": 0.30, "b": 0.85, "h": -0.0022, "kind": "elastic", "k": 3.0e7 },
    { "type": "point", "x": 1.90, "h": -0.00155, "kind": "rigid" }
  ],
  "probes": [ { "name": "mid_span", "x": 1.20 } ]
}
```

Ends are `simple` (pinned) or `clamped`; a clamped end may carry a reaction
couple. Sign conventions and the model are documented in `docs/model.md`. In
short:
`v` upward positive, `M = EI v''` sagging positive, loads and reactions upward
positive, and a support surface at `h` may only push (`v >= h`).

## Output

The result JSON contains `ok`, `message`, `iterations`, the total applied load
and total reaction, per-probe `v` / `theta` / `M`, per-support reaction and
contact statistics, the full nodal `deflection` and `moment` fields, and the
`checks` that had to pass before `ok` was set. A non-zero exit status and
`ok: false` mean the solver declined to report success (bad input, or a
verification check failed) — it never returns "success" with an unbalanced or
penetrating result.

## Layout

```
include/beam/solver.hpp   public types and API
src/flex.cpp              production flexibility solver + verification
src/solver.cpp            Hermite FE reference solver
src/band.hpp              banded Cholesky
src/compliance.hpp        shared contact QP
src/json.{hpp,cpp}        minimal JSON reader/writer
src/io.{hpp,cpp}          problem/solution (de)serialisation
src/main.cpp              CLI
tests/tests.cpp           analytic, cross-check and regression tests
cases/                    no-contact, fixed-contact, switch, two-crossings
reference/reference.py    independent Python reference
tools/acceptance.py       acceptance harness
docs/model.md             model and sign conventions
```
