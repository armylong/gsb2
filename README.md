# photoexpose

A small, self-contained C++17 program for recomputing the cured region of a
photosensitive coating after one or more exposure/relaxation stages.  It is
designed to be cross-checked: every quantity it reports can be compared
against a closed-form case or against a mass/symmetry invariant.

```
make
./photoexpose check all
./photoexpose run examples/stripe.cfg --out out
./photoexpose run examples/absorbing.cfg --out out
./photoexpose run examples/uniform.cfg --out out
./photoexpose bytes examples/stripe.cfg        # working-set estimate
```

## Model

The sample is a thin slab `[0,Lx] x [0,H]`.  Depth is `z`, measured from the
top illuminated surface.  Two interchangeable species are tracked per cell:

* `U` - mobile material, free to diffuse,
* `V` - immobile (cured) material.

Their sum is the local amount of material, `U + V`.  The cured fraction is
`phi = V / (U + V)`.  The reaction is

```
dU/dt = -r U        dV/dt = +r U        r = kappa(z) * I(x,z,t) + kdark(z)
```

and is integrated in closed form over each step, so `U` and `V` stay in
`[0, U+V]` for any step size (`V' = total - (total - V) exp(-r dt)`).

Transport is Fickian diffusion of `U` only,

```
dU/dt = div(D grad U)
```

with **no-flux** conditions on all four boundaries: neither species can enter
or leave the sample, so the total amount of material is conserved.  Both an
in-plane `Dx` and a depth `D` are supported.  At a layer interface the face
conductance is the harmonic mean, so a truly immobile layer blocks transport.

Illumination enters from either surface.  A top beam is attenuated as
`exp(-integral alpha dz)`; the cell average is computed analytically, not by a
mid-point rule, so a strongly absorbing thin layer is not smeared.  The
horizontal beam profile is either a rectangle or a Gaussian, and both surfaces
can have their own aperture.

### Numerics

Each time step is a Strang split: half reaction, full diffusion in `x`, full
diffusion in `z`, half reaction.  Diffusion is implicit (Crank-Nicolson,
falling back to backward Euler if a line would go negative) and solved with a
Thomas sweep, so the step size is not limited by the diffusion number even when
`D` varies by six decades between layers.  Total mass is conserved to
round-off by construction because every face flux is antisymmetric.

## Input format

See `src/config.h` for the full directive list and `examples/` for worked
files.  A minimal file:

```
geometry Lx=120 H=20 nx=2000 nz=1000
layer z0=0 z1=4  D=1e-2 kappa=1.0  alpha=0.05 U0=1.0 V0=0.0
layer z0=4 z1=20 D=1e-4 kappa=1e-6 alpha=0.05 U0=1.0 V0=0.0
aperture surf=top xc=60 w=1
stage duration=0.4 Itop=1.0 Ibot=0.0
stage duration=0.3 Itop=0.0 Ibot=0.0     # dark relaxation
stage duration=0.5 Itop=0.8 Ibot=0.1
cure  threshold=0.5
front row=250
profile row=250
```

Exposure stages may ramp linearly (`Itop=` / `Itop_end=`), and any number of
stages may be chained.  `kdark` (thermal cure) can keep the front moving after
the lamp is switched off.

## Output

The run prints a table with one row per stage boundary / requested snapshot:

```
time mass massU massV drift minU minV asym cureArea cureFrac ...
```

`drift` is `mass - initial_mass` (absolute), `minU`/`minV` are the most
negative cell values (a positivity audit), `asym` is the largest mirror
asymmetry about `x=Lx/2`, and `cureArea` is the area where `phi` reaches the
cure threshold.  `frontLeft`/`frontRight` are the interpolated 50% crossings
on the requested row.  The final line reports steps, working bytes, peak RSS,
and the number of positivity repairs.

Snapshots (`snapshot t=`) write a full `x z u v phi` field; `profile row=` /
`profile col=` write 1-D slices next to each snapshot.

## Independent checks

`./photoexpose check all` runs cases whose answer is known without reference
data.  It prints the measured error and returns non-zero on failure.

| check | what it proves |
|---|---|
| `diffusion` | short-time spreading of a Gaussian matches the analytic heat kernel at several depths (relative error ~2e-5) |
| `uniform` | uniform exposure matches `phi = 1 - exp(-kappa I t)` and the 50% boundary `z50 = ln(kappa I t / ln2)/alpha` (~1e-6); a six-decade rate contrast is resolved |
| `stripe` | a thin Gaussian spot keeps its 50% boundaries to ~1e-7 and its point values to <1% |
| `darkstage` | after the lamp is off, diffusion still advances the cured area, the front never retreats, and mass holds |
| `inplane` | an in-plane cosine mode decays as `exp(-Dx (n pi/Lx)^2 t)` (~4e-9), isolating the x sweep |
| `gridconv` | doubling the resolution moves the cured area by 0.2% and reduces, never inflates, the error against an independent quadrature |
| `mass` | total material conserved to <1e-6 and both species non-negative on a mixed work load |
| `symmetry` | a mirror-symmetric stripe stays mirror-symmetric with the projection disabled (~1e-14) |
| `antisymmetry` | an off-centre stripe is not silently symmetrised |

The `gridconv` case directly answers the known failure mode where a finer
sampling made the bright-spot area *grow*: the area is integrated on a
sub-cell contour of the bilinear interpolant, so the answer converges rather
than drifting with resolution.

`make asan` builds with AddressSanitizer and UBSan; `make check` runs the
suite on the normal build.

## Memory

For two million cells the working set is a small, fixed number of full-grid
arrays: `u`, `v`, and a handful of per-line scratch buffers, plus per-row
material tables.  `./photoexpose bytes <config>` reports the estimate and every
run prints the measured peak RSS.  The 2M-cell example (`examples/stripe.cfg`)
reports about 32 MB of arrays and about 34 MB peak RSS, well under the
144 MB budget; the same run also reports the mass and symmetry audits, so
accuracy, quality accounting and memory all come from one command:

```
./photoexpose run examples/stripe.cfg --out out
```

`tests/run.sh` repeats that run and fails if the peak RSS exceeds the budget.
