#pragma once

#include <string>

// Independent checks that need no external reference data.  Each returns 0 on
// success and prints a single "case name  value  error" line.
//
//   diffusion   short-time 2-D diffusion of an initial Gaussian/rectangular
//               charge against the free-space analytic solution
//   uniform     spatially uniform illumination against the closed-form
//               reaction solution in both fast and slow layers
//   invariance  mass conservation and mirror symmetry on a mixed workload
int runDiffusionCheck();
int runUniformCheck();
int runInvarianceCheck(const std::string &which);
// A stripe only a few cells wide must keep a sharp 50% edge; the error is
// measured on the crossing position, not on a coarsened output.
int runThinStripeCheck();
// After the lamp is extinguished the cure front must keep advancing under
// diffusion; the check verifies monotone growth and conservation.
int runDarkStageCheck();
// An in-plane cosine mode decays as exp(-Dx (n pi/Lx)^2 t) under no-flux
// side walls; this is a second analytic reference for the x sweep.
int runInPlaneCheck();
// Doubling both resolutions must not change the reported cure area in the
// dark region by more than a fixed tolerance: a finer sampling may not
// inflate the bright-spot area.
int runGridConvergenceCheck();

int runAllChecks();
