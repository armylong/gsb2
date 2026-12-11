#pragma once

#include <string>
#include <vector>

// Plain-text simulation configuration.  Every length is expressed in
// micrometres and every time in seconds; concentrations are normalised
// amounts per unit volume.
//
// The file is line oriented.  The first word of a line selects the
// directive, the remaining words are key=value pairs.  '#' starts a
// comment.  Example:
//
//   geometry Lx=120 H=20 nx=2048 nz=1024
//   initial  U0=1.0 V0=0.0
//   layer    z0=0 z1=4  D=1e-2 kappa=1.0   alpha=0.05
//   layer    z0=4 z1=20 D=1e-4 kappa=1e-6  alpha=0.05
//   aperture surf=top xc=60 w=3
//   stage    duration=1.0 Itop=1.0 Ibot=0.0
//   stage    duration=0.5 Itop=0.0 Ibot=0.0
//
// Directives:
//   geometry Lx= H= nx= nz=
//   initial  U0= V0=                       (defaults for cells without a layer)
//   layer    z0= z1= D= kappa= alpha= [U0=] [V0=]
//   aperture surf=top|bottom xc= w=        (w defaults to the full width)
//   seed     zc= sigma= amp=               (Gaussian mobile charge in depth)
//   probe    x= z=                         (point reported at every snapshot)
//   snapshot t=                            (absolute time, full-field dump)
//   interval seconds=                      (periodic full-field dump)
//   profile  row=N | col=N                 (1-D slice in the summary)
//   front    row=N                         (50% front position on a row)
//   stage    duration= Itop= Ibot= [Itop_end=] [Ibot_end=]
//   cure     threshold=                    (default 0.5)
//   solver   dt_max= min_steps= guard=0|1
//   output   dir=                          (default "out")

struct Layer {
    double z0 = 0.0;
    double z1 = 0.0;
    double D = 0.0;       // diffusion coefficient of the mobile species (depth)
    double Dx = -1.0;     // in-plane diffusion coefficient; negative means D
    double kappa = 0.0;   // reaction rate per unit intensity
    double kdark = 0.0;   // thermal/after-exposure reaction rate, 1/s
    double alpha = 0.0;   // optical attenuation per micrometre
    double U0 = 0.0;      // initial mobile amount
    double V0 = 0.0;      // initial immobile amount
    bool has_initial = false;
    // Optional horizontal extent of the initial charge.  When absent the
    // initial material fills the whole width.  Material properties are not
    // affected by this range.
    double x0 = 0.0;
    double x1 = 0.0;
    bool has_xrange = false;
    // Optional in-plane cosine modulation of the initial mobile charge:
    // u(x) = u0 + cx * cos(cn * pi * x / Lx).  With no-flux side walls this
    // is an exact eigenmode of the in-plane diffusion, which makes it usable
    // as an independent reference.
    double cx = 0.0;
    int cn = 0;
};

struct Aperture {
    bool valid = false;
    double xc = 0.0;
    double w = 0.0;       // full width by default
    double sigma = 0.0;   // >0 selects a Gaussian beam of this std deviation
};

// A smooth initial charge of the mobile species, uniform in x and Gaussian
// in depth.  Added on top of the layer's initial amount.
struct GaussianSeed {
    bool valid = false;
    double zc = 0.0;
    double sigma = 1.0;
    double amp = 0.0;
};

struct Probe {
    double x = 0.0;
    double z = 0.0;
};

struct FrontRequest {
    bool alongRow = true;  // true: vary x on a fixed row; false: vary z on a column
    int index = 0;
};

struct Stage {
    double duration = 0.0;
    double itop0 = 0.0;
    double itop1 = 0.0;
    double ibot0 = 0.0;
    double ibot1 = 0.0;
};

struct Config {
    double Lx = 0.0;
    double H = 0.0;
    int nx = 0;
    int nz = 0;

    double U0 = 0.0;
    double V0 = 0.0;

    std::vector<Layer> layers;

    Aperture top;
    Aperture bottom;

    GaussianSeed seed;

    std::vector<Probe> probes;

    // Absolute times, in seconds, at which a full field snapshot is written.
    std::vector<double> snapshotTimes;

    // Raw profile samples: a row profile (u,v,phi vs x) or column profile.
    std::vector<FrontRequest> profiles;

    // If > 0, write the field to disk every this many seconds in addition to
    // the explicit snapshots.  Used for the long production runs.
    double snapshotInterval = 0.0;

    // Row (0-based, bottom) requested for the 50% cure-front position.
    int frontRow = -1;

    std::vector<Stage> stages;

    double cure_threshold = 0.5;

    double dt_max = 0.05;
    int min_steps = 4;
    int max_steps_per_stage = 0;   // 0 selects a safe default
    bool positivity_guard = true;
    // Re-impose exact mirror symmetry after every step when both apertures
    // are symmetric.  On by default; the flag exists so an asymmetric test
    // can prove the mirror result is not an artefact of the projection.
    bool symmetryProjection = true;

    std::string outdir = "out";

    static Config load(const std::string &path);
    void validate() const;

    // Material properties at a depth (layer lookup, last layer wins).
    const Layer *layer_at(double z) const;
};
