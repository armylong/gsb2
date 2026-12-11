// scalefast: native multi-span steepest-increment scanner for multiplexed
// signed scale readings. Stable C ABI consumed by the Python ctypes binding.
//
// Semantics (see README.md "计算口径"):
//   * Positions t = 0..N-1 are acquisition order on one shared line.
//   * raw[t] is a signed integer count; valid[t] != 0 means the reading is
//     present. Invalid raw values are never converted to weight and never
//     treated as zero.
//   * A Segment is a half-open global index range [start,end) with its own
//     fixed-point calibration:
//         q(t) = offset_q + gain_q * raw[t]      (units of 10^-decimals)
//     q is an exact integer fixed-point coordinate, so increment comparisons
//     are exact integer comparisons -- no floating-point tie flips near
//     signed integer boundaries.
//   * A span W is the endpoint index distance: candidate interval is the
//     closed inclusive range [s, s+W] (W+1 positions). The increment is
//     D = q(s+W) - q(s), where each endpoint uses the calibration of the
//     segment that contains it. Intervals may therefore cross a calibration
//     handoff boundary between adjacent segments.
//   * Missing-data policy:
//       PAIR     : score when both endpoints are valid and calibrated
//                  (interior samples do not enter the endpoint increment;
//                   their invalid count is reported for transparency).
//       COMPLETE : additionally every position inside [s,s+W] must be valid.
//   * Candidates are attributed to the segment containing their START.
//     Ties are all admissible starts attaining the selected extremum, kept in
//     ascending global start order. The same kernel routine serves the
//     single-segment wrapper, the batch call, segment sharding and position
//     sharding, so tie ordering is identical for identical local conditions.
#pragma once

#include <stdint.h>
#include <stddef.h>

#if defined(_WIN32)
#  define SCALEFAST_API __declspec(dllexport)
#else
#  define SCALEFAST_API __attribute__((visibility("default")))
#endif

#ifdef __cplusplus
extern "C" {
#endif

#define SCALEFAST_VERSION "1.0.0"

enum ScaleFastStatus {
    SCALEFAST_OK = 0,
    SCALEFAST_ERR_ARG = 1,        // bad pointer / dimension / descriptor
    SCALEFAST_ERR_OVERFLOW = 2,   // fixed-point coordinate outside int64
    SCALEFAST_ERR_INTERNAL = 3    // unexpected allocation / internal failure
};

enum ScaleRawDtype {
    SCALE_RAW_INT16 = 0,
    SCALE_RAW_INT32 = 1,
    SCALE_RAW_INT64 = 2
};

enum ScaleSelectMode {
    SCALE_MODE_SIGNED_MAX = 0,     // greatest signed increment (default)
    SCALE_MODE_SIGNED_MIN = 1,     // smallest signed increment
    SCALE_MODE_ABS_MAX = 2          // greatest |increment| (both signs tie)
};

enum ScaleMissingPolicy {
    SCALE_MISSING_PAIR = 0,        // endpoints must be valid (default)
    SCALE_MISSING_COMPLETE = 1      // whole closed interval must be valid
};

typedef struct ScaleSegment {
    int64_t start;      // global first position (inclusive)
    int64_t end;        // global one-past-last position (exclusive)
    int64_t gain_q;     // fixed-point gain (engineering units per raw count)
    int64_t offset_q;   // fixed-point offset (engineering units at raw == 0)
    int32_t segment_id; // caller-facing id (reported back)
    int32_t port_id;    // caller-facing port id (multiplexed line)
} ScaleSegment;

typedef struct ScaleResult {
    int64_t best_delta_q;  // signed winning increment in fixed units
    int64_t best_start;    // smallest tied start (global index)
    int64_t best_end;       // best_start + span
    int64_t tie_count;     // number of tied starts (>= 1 when status == OK)
    int64_t tie_offset;    // offset into scalefast_tie_starts()
    int64_t gap_count;     // invalid positions strictly inside best interval
    int32_t segment_index;  // index into the segments array
    int32_t segment_id;    // caller segment id
    int32_t port_id;       // caller port id
    int32_t span;          // window span W
    int32_t status;        // 0 = OK, 1 = no admissible window
    int32_t mode;          // ScaleSelectMode used
    int32_t reserved;      // zero
} ScaleResult;

typedef struct ScaleResultSet ScaleResultSet;

// Run the full scan. All arrays are caller-owned and remain valid for the
// duration of the call (synchronous; the call returns before any worker
// thread is joined). On success *out_set is filled and must be released with
// scalefast_release. Returns a ScaleFastStatus code; on failure *out_set is
// set to NULL and scalefast_error() describes the problem.
//
// report_seg / n_report: optional subset of segment indices to report
//   (segment sharding). When NULL / 0 every segment is reported. Calibration
//   lookup still uses the FULL segments table so cross-boundary intervals at
//   a shard edge stay correct.
// attr_lo / attr_hi: half-open global range of candidate START positions
//   (position sharding / chunked streaming). Default the whole line.
// threads: 0 = hardware concurrency, 1 = serial, >1 = requested worker count.
SCALEFAST_API int scalefast_compute(
    const void* raw,
    int32_t raw_dtype,
    const uint8_t* valid,
    int64_t n,
    const ScaleSegment* segments,
    int32_t n_segments,
    const int32_t* spans,
    int32_t n_spans,
    const int32_t* report_seg,
    int32_t n_report,
    int64_t attr_lo,
    int64_t attr_hi,
    int32_t mode,
    int32_t missing_policy,
    int32_t threads,
    ScaleResultSet** out_set);

// Result array (count entries) and flat tied-start / tied-delta arrays. The
// delta array is parallel to tie starts and holds the signed winning
// increment of each tied interval (they are equal for signed modes; under
// ABS_MAX a +k and a -k window can both be tied).
SCALEFAST_API const ScaleResult* scalefast_results(const ScaleResultSet* set,
                                                  int64_t* count);
SCALEFAST_API const int64_t* scalefast_tie_starts(const ScaleResultSet* set,
                                                 int64_t* count);
SCALEFAST_API const int64_t* scalefast_tie_deltas(const ScaleResultSet* set,
                                                 int64_t* count);
SCALEFAST_API void scalefast_release(ScaleResultSet* set);

SCALEFAST_API const char* scalefast_error(void);
SCALEFAST_API const char* scalefast_version(void);

// Exact bytes currently/ever allocated through the engine's tracked buffers
// (result + tie storage). Independent of the caller-owned input arrays.
SCALEFAST_API int64_t scalefast_tracked_current_bytes(void);
SCALEFAST_API int64_t scalefast_tracked_peak_bytes(void);
SCALEFAST_API void scalefast_tracked_reset(void);

#ifdef __cplusplus
}
#endif
