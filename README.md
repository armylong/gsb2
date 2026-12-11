# swe2d — local shallow-water tool for small drainage channels

A self-contained C++17 solver for 2-D shallow-water flow in a small channel
with a stepped shallow sill downstream of a gate. It answers "where does the
water go and how much flows?" for a gate that opens and closes: given the bed
elevation, initial depth, a gate hydrograph and boundary conditions, it
reports the water surface and discharge distribution at chosen times.

The scheme is a finite-volume method on a Cartesian grid with hydrostatic
reconstruction, an HLLC Riemann solver that is exact at a dry front, MUSCL
reconstruction of the free surface and velocities, and SSP-RK2 time
integration. It is well balanced for a lake at rest over bed steps, keeps the
depth non-negative through wetting and drying, and conserves mass to
roundoff over a closed domain. Thin films on steep faces are protected by a
velocity bound scaled to the local water depth, so a near-dry cell cannot
develop a grid-scale momentum spike; this bounds momentum only and never
adds or removes water.

## Building

```
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j
```

Produces `build/swe2d` (library), `build/swe2d-run` (the tool) and
`build/swe2d-tests` (the acceptance tests). Tests run with `ctest --test-dir build`
or directly with `build/swe2d-tests`.

## Running a case

```
swe2d-run --case case.txt --out results [--every T] [--format csv|binary]
         [--budget-every N]
```

* `--every T` — snapshot interval in seconds (default: final state only).
* `--format csv|binary` — snapshot format. CSV has one row per cell:
  `i,j,x,y,bed,depth,eta,u,v,state`, where `state` is `1` wet, `0` dry,
  `2` solid. A dry cell has `depth <= dry_tolerance` and `u = v = 0`; it is
  therefore distinguishable from a wet cell with a very small depth.
* `--budget-every N` — append a mass-budget row every N steps.

Every output also appends a row to `results/budget.csv` with time, step,
volume, cumulative inflow and outflow, the budget error, the minimum depth
and the wet-cell count, so inflow, outflow and storage can be reconciled.

### Case file

`key = value`, `#` starts a comment. Arrays are comma-separated inline
(`bed_values=...`) or raw little-endian doubles in a file (`bed_file=...`),
row-major with index `j*nx + i`.

| key | meaning |
| --- | --- |
| `nx`, `ny`, `dx`, `dy` | grid size and cell size (m) |
| `end_time` | stop time (s) |
| `gravity`, `cfl`, `max_dt` | physics / numerics (defaults 9.81, 0.4, 0.25) |
| `dry_tolerance` | depth at or below which a cell is dry (default 1e-6) |
| `angle_deg` / `angle_rad` | grid rotation (default 0) |
| `origin_x`, `origin_y` | grid origin (default 0) |
| `bed_values` / `bed_file` | bed elevation (required) |
| `depth_values` / `depth_file` | initial depth (default: dry) |
| `u_values`, `v_values` | initial velocities (optional) |
| `solid_values` / `solid_file` | solid mask, `1` = wall cell (optional) |

Boundary keys, one set per side (`left`, `right`, `bottom`, `top`):

| key | meaning |
| --- | --- |
| `<side>_kind` | `wall`, `open`, `level`, `inflow` (default `wall`) |
| `<side>_level` | water level for `level` |
| `<side>_gate` | gate segment `begin end` in metres along the side |
| `<side>_q` | constant total gate discharge (m³/s) |
| `<side>_q_per_width` | constant gate discharge per unit width (m²/s) |
| `<side>_hydro` | hydrograph `t0:q0, t1:q1, ...` (total, or per unit width with `q_per_width` instead of `q`) |

A gate discharge of zero closes the gate: that part of the boundary becomes a
solid wall that leaks nothing, so opening and closing the gate repeatedly is
just a hydrograph. `left`/`right` gates are measured along `y`, `bottom`/`top`
gates along `x`.

An `open` side means "the channel continues": water may leave freely, but it
is not drawn back in. (A fully transmissive boundary that also admits inflow
is a feedback path: the level rises, the return flow grows, and the boundary
pumps water.) Use `inflow` or `level` when water must enter.

`solid` cells let a channel run across the grid at an angle. The mitigation of
staircasing is the grid rotation: with `angle_deg` the whole grid is rotated,
and the solver works in logical coordinates, so rotating a case reproduces
the same answer exactly.

### Example

```
nx=200
ny=4
dx=0.25
dy=0.25
end_time=60
bed_values=...            # row-major
depth_values=...
left_kind=inflow
left_gate=0 1.0
left_hydro=0:0, 5:0.5, 20:0.5, 25:0
right_kind=open
bottom_kind=wall
top_kind=wall
```

## What the acceptance tests check

`build/swe2d-tests` contains one group per requirement:

1. **Inputs → outputs.** Bed, initial depth, gate hydrograph and location are
   read, and every snapshot reports a finite, non-negative water surface and
   discharge. Through-flow boundaries discharge; the gate volume integrates
   exactly to the hydrograph integral.
2. **Lake at rest and wetting/drying.** A level surface over two bed steps
   stays level to < 1e-6 m on 1 m and 0.5 m grids, with speeds < 1e-6 m/s.
   A sloshing puddle dries and re-wets cells; depths are never negative and
   the wet flag always agrees with the depth, so dry cells are distinguishable.
3. **Mass budget.** In a closed basin after 60 s (many wave reflections) the
   relative budget error is < 1e-5 (in practice ~1e-14). With a gate and an
   open outlet, inflow, outflow and storage reconcile to < 1e-9 relative, and
   inflow matches the hydrograph integral.
4. **Front arrival and rotation.** For a dam break on a dry bed the front
   arrival time at three stations matches the exact Ritter solution within
   2%. The same channel rotated by 30°, 45° and 137° gives bit-identical
   arrival times, and the velocity field rotates with the grid.
5. **Memory and errors.** One million cells fit in 160 MB of solver memory
   (≈ 113 B/cell of solver arrays; a full 1M-cell, 20-cycle case peaks at
   about 125 MB resident); a run with 20 open/close
   gate cycles keeps the mass budget closed. Invalid input (non-finite bed,
   wrong array length, gate segment outside the side, negative initial depth,
   non-monotone hydrograph) throws `SweError`, and field errors carry the
   `i, j` of the offending cell; `swe2d-run` prints that location and exits 1.

## Using the library

```cpp
#include "swe2d/simulation.hpp"

swe2d::Config c = swe2d::load_case("case.txt");
swe2d::Simulation sim(c);
sim.run(1.0, [](const swe2d::Simulation& s) {
  // s.depth(), s.momentum_x(), s.eta(k), s.wet(k), s.diagnostics()
});
```

Errors are reported as `swe2d::SweError`; `has_location`, `i` and `j` locate a
field error. Non-finite state that appears during a run is reported the same
way, so a bad case stops with a cell index instead of producing NaNs.
