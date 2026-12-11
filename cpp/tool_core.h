// toolscan — C++17 engine for "highest material point under a moving tool".
//
// The engine scans a one-dimensional integer height map (a row of probe
// stations) against one or more stepped tool cross-section profiles and a
// batch of movement positions.  It exposes a stable extern "C" ABI consumed
// by the Python package via ctypes; no Python headers or third-party code are
// required.
//
// Coordinate convention (important for the fold-back / reverse-input case):
//
//   * The height array is indexed in *recording order* i = 0 .. N-1.
//   * Every query carries a physical-grid move coordinate `p`: the physical
//     grid coordinate of tool profile offset k=0.  Profile offset k sits at
//     physical grid z = p + k (profile grows towards physical +x).
//   * The height map covers physical grids 0 .. N-1.  With orientation=0
//     ("forward", recording order == physical +x), array index i == z.
//     With orientation=1 ("reverse", fold-back / return pass), array index
//     i == N-1-z.
//   * A profile offset whose z falls outside [0, N) is clipped (the tool may
//     move past the map edge).  Missing stations (valid[i] == 0) are skipped
//     and their height values are never read into a comparison.
//
// For every query the engine finds the candidate maximising the exact integer
// comparison key
//
//     key = H[i] - T[t][k]
//
// (material height relative to the tool contour at that offset; computed with
// widened / 128-bit arithmetic so subtraction overflow can never flip the
// comparison).  Ties are resolved by the smallest physical grid z, i.e. the
// leftmost physical candidate, which is independent of recording direction.
//
// Outputs are caller-allocated arrays of length Q; the engine performs no
// heap allocation on the hot path and keeps no global per-batch state, so
// repeated, sharded and concurrent calls are equivalent.

#ifndef TOOLSCAN_CORE_H
#define TOOLSCAN_CORE_H

#include <stdint.h>
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Export the stable ABI even when the library is built with
 * -fvisibility=hidden. */
#if defined(_WIN32)
#  define TOOLSCAN_API __declspec(dllexport)
#else
#  define TOOLSCAN_API __attribute__((visibility("default")))
#endif

#define TOOLSCAN_VERSION_MAJOR 1
#define TOOLSCAN_VERSION_MINOR 0
#define TOOLSCAN_VERSION_PATCH 0

/* Height / profile element dtype codes understood by toolscan_scan. */
enum ToolscanDtype {
    TOOLSCAN_DTYPE_INT8   = 0,
    TOOLSCAN_DTYPE_INT16  = 1,
    TOOLSCAN_DTYPE_INT32  = 2,
    TOOLSCAN_DTYPE_INT64  = 3,
    TOOLSCAN_DTYPE_UINT8  = 4,
    TOOLSCAN_DTYPE_UINT16 = 5,
    TOOLSCAN_DTYPE_UINT32 = 6
};

/* Per-query status codes written to out_status. */
enum ToolscanStatus {
    TOOLSCAN_STATUS_OK    = 0, /* at least one valid overlapping candidate   */
    TOOLSCAN_STATUS_EMPTY = 1  /* no valid candidate (outside map / missing) */
};

/* Return codes of toolscan_scan. */
enum ToolscanReturn {
    TOOLSCAN_OK            = 0,
    TOOLSCAN_ERR_ARG       = -1, /* null pointer, bad dtype, bad descriptor   */
    TOOLSCAN_ERR_INTERNAL  = -2
};

/* Orientation of the height array relative to the physical grid. */
enum ToolscanOrientation {
    TOOLSCAN_ORIENT_FORWARD = 0,
    TOOLSCAN_ORIENT_REVERSE = 1
};

/*
 * Run one mixed-tool batch.
 *
 * heights      : N elements of dtype h_dtype (the integer height map).
 * h_dtype      : one of ToolscanDtype (profile dtype is fixed int32 below).
 * n            : number of height stations (>= 0).
 * valid        : N bytes, 1 = measured/valid, 0 = missing.  NULL means all
 *                stations are valid.
 * tool_width   : K int32 widths W_t (each >= 1).
 * tool_start   : K int64 offsets into tool_prof (element offsets).
 * tool_prof    : sum(W_t) int32 tool cross-section heights T_t[k].
 * k_tools      : number of tools K (>= 0).
 * prof_len     : length of tool_prof in int32 elements.
 * q_tool       : Q int32 tool ids in [0, K).
 * q_pos        : Q int64 physical-grid move coordinates p.
 * q            : number of queries Q (>= 0).
 * orientation  : TOOLSCAN_ORIENT_FORWARD / _REVERSE.
 * threads      : worker threads; 0 = hardware concurrency, 1 = serial.
 *
 * Output arrays (all length Q, may be NULL only when Q == 0):
 *   out_safety   int64  signed clearance T[k*] - H[i*] at the winner
 *                        (exact for the supported signed-32-bit height domain;
 *                         the selection itself is overflow-proof for int64).
 *   out_point    int64  winning array index i (-1 for EMPTY).
 *   out_grid     int64  winning physical grid z = p + k* (-1 for EMPTY).
 *   out_offset   int32  winning profile offset k* (-1 for EMPTY).
 *   out_tie_cnt  int32  number of candidates sharing the best key (0/1 EMPTY).
 *   out_tie      uint8  1 iff out_tie_cnt >= 2.
 *   out_status   uint8  TOOLSCAN_STATUS_OK / _EMPTY.
 *
 * All output rows are fully written even when the call returns an error only
 * for arguments it could not validate; on TOOLSCAN_OK every row is valid.
 */
TOOLSCAN_API int toolscan_scan(const void *heights, int h_dtype, int64_t n,
                 const uint8_t *valid,
                 const int32_t *tool_width, const int64_t *tool_start,
                 const int32_t *tool_prof, int32_t k_tools, int64_t prof_len,
                 const int32_t *q_tool, const int64_t *q_pos, int64_t q,
                 int orientation, int threads,
                 int64_t *out_safety, int64_t *out_point, int64_t *out_grid,
                 int32_t *out_offset, int32_t *out_tie_cnt,
                 uint8_t *out_tie, uint8_t *out_status);

/* Static version string, e.g. "1.0.0". */
TOOLSCAN_API const char *toolscan_version(void);

/* Number of worker threads the last call actually used (diagnostics). */
TOOLSCAN_API int toolscan_last_threads(void);

#ifdef __cplusplus
}
#endif

#endif /* TOOLSCAN_CORE_H */
