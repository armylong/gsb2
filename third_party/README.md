# Third-party code

This directory vendors the header-only **Eigen 3.4.0** library
(`third_party/eigen/Eigen/...`, MPL2/GPL/LGPL/BSD licensed; see
`third_party/eigen/COPYING.*`). It is used only by the C++ build for the
complex sparse LU factorization (`Eigen::SparseLU`) and dense linear algebra.
Vendoring keeps the build fully offline: CMake adds
`third_party/eigen` as an include directory and no package manager or network
access is required.

The main solver (`src/`) and the independent reference (`ref/`) contain all
project-specific code (JSON parsing, structured mesh, Q4 FEM assembly,
finite-difference reference, batch orchestration, CLI).
