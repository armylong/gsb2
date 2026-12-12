#pragma once

namespace mem {
// Runs built-in numerical and invariant checks. Returns process exit code
// (0 = all checks passed).
int runSelftest();
}  // namespace mem
