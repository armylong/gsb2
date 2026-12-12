/* spec.h — archive synthesis used by the CLI and tests. */
#ifndef SPEC_H
#define SPEC_H

#include "tape.h"

/* Build a package from a line-oriented draw spec.  Returns 0 on success,
 * prints a machine-readable summary to stdout. */
int spec_generate(const char *spec_path, const char *out_path);

/* Synthesize a large archive: argv = [prog, "big", dir, count, seg_size] */
int spec_big(int argc, char **argv);

/* Read three distinct segments concurrently and report peak extra memory:
 * argv = [prog, "read3", archive, a, b, c] */
int spec_read3(int argc, char **argv);

#endif
