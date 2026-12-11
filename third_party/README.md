# Vendored third-party headers

- `Eigen/` is Eigen 3.4.0 (https://gitlab.com/libeigen/eigen), MPL-2.0 for the
  core library; additional license texts are copied as `COPYING.*`.
- `nlohmann/json.hpp` is nlohmann/json 3.11.3, MIT licensed; the license and
  copyright notice are in the file header.

These headers are build-time dependencies only and are included so the project
builds without downloading anything.
