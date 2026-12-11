/* touledger — C ABI used by the Python package through ctypes.
 *
 * All quantities are integers, so results never depend on floating point
 * rounding or on the order in which batches are submitted:
 *
 *   energy unit (eu) : 1e-4 kWh           (0.1 Wh)
 *   price  unit (pu) : 1e-4 currency/kWh
 *   amount unit (au) : 1e-8 currency      (energy_eu * price_pu, exact)
 *   cent             : 1e-2 currency       (1e6 au)
 *
 * Time is whole seconds.  A "day" is a local civil day: local = ts + tz_offset;
 * day = floor(local / 86400), second-of-day = local mod 86400.  The tariff is a
 * daily repeating table over [0, 86400).  Intervals are half-open [start, end),
 * so a session ending exactly on a boundary contributes nothing to the later
 * side.
 *
 * Money is exact in au.  Each (local day, class, segment) cell rounds its exact
 * amount to whole cents once, and cell cents are additive: a report over any
 * partition of a day range yields rows whose cents add up to the range total,
 * and re-running a split range never changes a cell.  Each row reports the exact
 * amount and its signed rounding difference, so the residual is attributed.
 */
#ifndef TOULEDGER_H
#define TOULEDGER_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef void *TLHandle;

enum {
    TL_OK = 0,
    TL_ERR_INVALID = -1,
    TL_ERR_NOMEM = -2,
    TL_ERR_UNKNOWN_ID = -3,
    TL_ERR_UNKNOWN_DEVICE = -4,
    TL_ERR_CAPACITY = -5
};

/* Amendment field selector bits (the `has` column). */
enum {
    TL_HAS_START = 1,
    TL_HAS_END = 2,
    TL_HAS_ENERGY = 4
};

typedef struct TLStats {
    int64_t ingested;             /* raw session records applied               */
    int64_t amendments;           /* corrections accepted                      */
    int64_t duplicate_amendments; /* corrections already on file               */
    int64_t rejected_amendments;  /* corrections that would break the state    */
    int64_t sessions_recomputed;  /* sessions whose allocation was redone      */
    int64_t slices_removed;       /* allocation slices subtracted              */
    int64_t slices_added;         /* allocation slices added                   */
    int64_t cells_touched;        /* cell aggregate writes                     */
    int64_t session_count;        /* live sessions                             */
    int64_t total_energy_eu;      /* sum of live effective session energies    */
} TLStats;

typedef struct TLReportRow {
    int64_t day;           /* per-day report only; -1 in the aggregate one    */
    int32_t cls;
    int32_t seg;
    int64_t energy_eu;
    int64_t amount_au;     /* energy_eu * price_pu, exact                     */
    int64_t amount_cents;  /* sum of per-cell rounded cents                   */
    int64_t rounding_au;   /* amount_cents * 1e6 - amount_au                  */
    int64_t session_count; /* distinct sessions contributing to the cell      */
} TLReportRow;

typedef struct TLReport {
    int64_t total_energy_eu;
    int64_t total_amount_au;    /* exact; equals the sum of row amount_au     */
    int64_t total_amount_cents; /* equals the sum of row amount_cents         */
    int64_t rounding_au;        /* total_amount_cents*1e6 - total_amount_au   */
    int64_t session_count;      /* distinct sessions contributing in range    */
    int64_t day_begin;          /* inclusive, the resolved range              */
    int64_t day_end;            /* exclusive                                  */
    int64_t rows;               /* number of report rows                      */
} TLReport;

/* One allocated slice of a session. */
typedef struct TLAlloc {
    int64_t day;
    int32_t seg;
    int32_t _pad;
    int64_t seconds;
    int64_t energy_eu;
} TLAlloc;

typedef struct TLSessionInfo {
    int64_t id;
    int64_t start;      /* effective */
    int64_t end;        /* effective */
    int64_t energy_eu;  /* effective */
    int64_t amendments; /* distinct corrections on file for this session */
    int64_t base_start;
    int64_t base_end;
    int64_t base_energy_eu;
    int32_t cls;
    int32_t n_slices;
} TLSessionInfo;

/* A cell whose live contribution changed since the last checkpoint. */
typedef struct TLDeltaRow {
    int64_t day;
    int32_t cls;
    int32_t seg;
    int64_t energy_eu_delta;
    int64_t amount_cents_delta;
    int64_t session_count_delta;
} TLDeltaRow;

/* Creates a ledger.
 *   seg_starts      nseg starts-of-day seconds; seg_starts[0] == 0, strictly
 *                   increasing, each < 86400.  Segment i spans
 *                   [seg_starts[i], seg_starts[i+1]) (last one to 86400).
 *   seg_prices      price of each segment, in pu.
 *   device_ids      device ids (may be NULL when ndev == 0).  Need not be
 *                   sorted; the ledger keeps an internal sorted copy.
 *   device_classes  class index of each device (>= 0).
 *   default_class   class used for unknown devices, or -1 to reject them.
 *   nclasses        upper bound on class indices (0 means "unbounded").
 *   tz_offset       seconds added to a timestamp to obtain local civil time.
 * Returns NULL on invalid arguments.
 */
TLHandle tl_create(const int32_t *seg_starts, int32_t nseg,
                   const int64_t *seg_prices,
                   const int64_t *device_ids, const int32_t *device_classes,
                   int32_t ndev, int32_t default_class, int32_t nclasses,
                   int32_t tz_offset);

void tl_destroy(TLHandle h);

/* Pre-allocates room for n sessions.  Returns TL_OK or a negative error. */
int32_t tl_reserve(TLHandle h, int64_t n);

/* Column-wise ingest, in batches.  Re-ingesting an existing id replaces that
 * session's baseline but keeps the corrections already on file, so a raw feed
 * split across calls (or replayed) ends in the same state.  The batch is
 * validated before anything is applied.
 * Returns the number of records applied, or a negative error code. */
int64_t tl_ingest(TLHandle h,
                  const int64_t *ids, const int64_t *devices,
                  const int64_t *starts, const int64_t *ends,
                  const int64_t *energies, int64_t n);

/* Registers corrections.  Each selects fields with TL_HAS_* bits.  The final
 * state of a session is its baseline with every distinct correction on file
 * replayed in (at, seq, payload) order, so call grouping and arrival order do
 * not matter.  Two corrections at exactly the same instant are ordered by
 * `seq`, then by their payload fields — a total order.  An exact repeat of a
 * stored correction is ignored.
 * Returns the number of corrections received (errors reported negatively). */
int64_t tl_amend(TLHandle h,
                 const int64_t *ids, const int64_t *at, const int64_t *seq,
                 const uint8_t *has,
                 const int64_t *starts, const int64_t *ends,
                 const int64_t *energies, int64_t n);

/* Aggregated report over days [d0, d1), grouped by (class, segment).
 * cls_filter / seg_filter restrict to one class / segment; -1 means any.
 * When d1 <= d0 the full populated range is used.  Call with rows == NULL /
 * cap == 0 to obtain the required row count; `out` is filled either way.
 * Returns the required row count, or a negative error. */
int64_t tl_report(TLHandle h, int64_t d0, int64_t d1, int32_t cls_filter,
                  int32_t seg_filter, TLReportRow *rows, int64_t cap,
                  TLReport *out);

/* Per-day report over days [d0, d1), grouped by (day, class, segment). */
int64_t tl_report_daily(TLHandle h, int64_t d0, int64_t d1, int32_t cls_filter,
                        int32_t seg_filter, TLReportRow *rows, int64_t cap,
                        TLReport *out);

/* Batch cell query: for each i, the totals of (cls[i], seg[i]) over
 * [d0[i], d1[i]).  Answers n queries in one call; ordered by request index. */
int64_t tl_cell_query(TLHandle h, const int32_t *cls, const int32_t *seg,
                      const int64_t *d0, const int64_t *d1, int64_t n,
                      TLReportRow *out);

/* Distinct session ids contributing to (cls, seg) over [d0, d1), ascending.
 * When d1 <= d0 the whole populated range is used. */
int64_t tl_related(TLHandle h, int32_t cls, int32_t seg, int64_t d0, int64_t d1,
                   int64_t *out, int64_t cap);

/* Current allocation of one session, ordered by (day, segment). */
int64_t tl_alloc(TLHandle h, int64_t id, TLAlloc *out, int64_t cap);

/* Session fields.  Returns TL_OK or a negative error code. */
int32_t tl_session_get(TLHandle h, int64_t id, TLSessionInfo *out);

/* Classifies timestamps into tariff segment indices (batch). */
int32_t tl_segment_at(TLHandle h, const int64_t *ts, int64_t n, int32_t *out);

/* Tariff accessors.  Segment labels are not part of any of them. */
int32_t tl_segment_price(TLHandle h, int32_t seg, int64_t *price_pu);
int32_t tl_segment_bounds(TLHandle h, int32_t seg, int32_t *start_sod,
                          int32_t *end_sod);
int32_t tl_segment_key(TLHandle h, int32_t seg, char *buf, int32_t cap);

/* Sum of live effective session energies and live session count. */
int32_t tl_outstanding(TLHandle h, int64_t *energy_eu, int64_t *session_count);

/* Snapshots the current cells as the baseline for tl_changes. */
void tl_checkpoint(TLHandle h);

/* Net per-cell change since the last checkpoint, ordered by (day, cls, seg).
 * Only cells whose energy or rounded cents actually differ are listed, so a
 * correction confined to one day reports exactly that day's cells.
 * Call with rows == NULL / cap == 0 for the required row count. */
int64_t tl_changes(TLHandle h, TLDeltaRow *rows, int64_t cap);

void tl_get_stats(TLHandle h, TLStats *out);

#ifdef __cplusplus
}
#endif

#endif /* TOULEDGER_H */
