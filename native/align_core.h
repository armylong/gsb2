/* align_core.h - C ABI for the alignment fast path.
 *
 * The Python layer (alignfast/_native.py) loads this shared library through
 * ctypes.  align_index_build() runs once per dataset, align_query() once per
 * query batch.  Input arrays are borrowed for the duration of the build call
 * and copied into the index; nothing is retained between calls, so one index
 * can serve several query batches concurrently (queries are const-only and
 * take no locks).
 *
 * Canonical timeline per series
 * -----------------------------
 * Records arrive in any order and may repeat a timestamp.  For every series
 * the timeline is sorted by timestamp; when one timestamp repeats, the record
 * that occurs latest in the input wins ("last upload wins").  The
 * representative of each distinct timestamp is that record, so the timeline is
 * independent of upload order permutations that keep relative order, and the
 * result depends only on the data.  Record positions are always original
 * input indices.
 */

#ifndef ALIGN_CORE_H
#define ALIGN_CORE_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Per-record failure codes (stored as uint8_t). */
enum {
    ALIGN_REASON_OK = 0,
    ALIGN_REASON_BEFORE_START = 1, /* query earlier than the first record */
    ALIGN_REASON_AFTER_END = 2,    /* query later than the last record */
    ALIGN_REASON_GAP = 3,          /* inside a declared discontinuity */
    ALIGN_REASON_NO_READING = 4,   /* anchor reading is NaN */
    ALIGN_REASON_NO_SERIES = 5,    /* series has no records or is unknown */
    ALIGN_REASON_BAD_TIME = 6      /* query timestamp is NaN */
};

/* Kind of the produced sample (stored as uint8_t). */
enum {
    ALIGN_KIND_EXACT = 0, /* reading from the record at the queried time */
    ALIGN_KIND_HOLD = 1,  /* reading from the last record at/ before time */
    ALIGN_KIND_INTERP = 2,/* reading linearly interpolated between two records */
    ALIGN_KIND_MISSING = 3
};

/* Query modes. */
enum {
    ALIGN_MODE_HOLD = 0,
    ALIGN_MODE_LINEAR = 1
};

/* Build / query error codes. */
enum {
    ALIGN_OK = 0,
    ALIGN_ERR_ARGUMENT = 1,     /* NULL array or inconsistent length */
    ALIGN_ERR_BAD_TIMESTAMP = 2,/* non-finite record timestamp */
    ALIGN_ERR_BAD_GAP = 3,      /* non-finite gap bound or start > end */
    ALIGN_ERR_UNKNOWN_GAP_SERIES = 4, /* gap on a series with no records */
    ALIGN_ERR_OUT_OF_MEMORY = 5
};

typedef struct align_index align_index;

/* Build an immutable index over n records.
 *
 * t[i], v[i], s[i] are timestamps, readings and series ids.  t[i] must be
 * finite; v[i] may be NaN (interpreted as "measurement missing").  Gaps are
 * half-open intervals [gap_start, gap_end) declared per series; an interval
 * between two adjacent timeline records is "broken" when any declared gap
 * overlaps its open interior or when its width exceeds max_gap > 0.
 *
 * Returns NULL on failure and writes the cause to *error. */
align_index *align_index_build(const double *t, const double *v,
                               const int64_t *s, size_t n,
                               const int64_t *gap_series,
                               const double *gap_start,
                               const double *gap_end, size_t n_gaps,
                               double max_gap, int *error);

void align_index_free(align_index *index);

/* Fill one result element per query.  Output arrays must each hold n_queries
 * elements.  On success returns ALIGN_OK and writes every array; on invalid
 * arguments returns ALIGN_ERR_ARGUMENT without writing anything. */
int align_query(const align_index *index,
                const double *q_time, const int64_t *q_series,
                size_t n_queries, int mode,
                double *out_value, int64_t *out_position,
                int64_t *out_right_position, uint8_t *out_kind,
                uint8_t *out_reason, uint8_t *out_missing);

/* Introspection (diagnostics and tests).  align_index_records() returns the
 * number of distinct timeline entries after duplicate collapsing. */
size_t align_index_records(const align_index *index);
size_t align_index_series(const align_index *index);
const char *align_version(void);

#ifdef __cplusplus
}
#endif

#endif /* ALIGN_CORE_H */
