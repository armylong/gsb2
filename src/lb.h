/*
 * linebook - offline archive for rail-marking robot log books.
 *
 * The on-disk formats are described in README.md.  This header is the
 * public surface used by the CLI, the test suite and the large-file tools.
 */
#ifndef LB_H
#define LB_H

#include <stddef.h>
#include <stdint.h>
#include <stdio.h>

#define LB_LEGACY_PAGE_SIZE   1024u
#define LB_LEGACY_HEADER_SIZE   64u
#define LB_LEGACY_REC_SIZE_V1   16u
#define LB_LEGACY_REC_SIZE_V2   32u
#define LB_LEGACY_V1_PER_PAGE   60u   /* (1024-64)/16 */
#define LB_LEGACY_V2_PER_PAGE   30u   /* (1024-64)/32 */

#define LB_ARCHIVE_HEADER_SIZE 4096u
#define LB_ARCHIVE_PAGE_SIZE   4096u
#define LB_ARCHIVE_PAGE_HDR      64u
#define LB_ARCHIVE_REC_SIZE      72u
#define LB_ARCHIVE_RECS_PER_PAGE \
    ((LB_ARCHIVE_PAGE_SIZE - LB_ARCHIVE_PAGE_HDR) / LB_ARCHIVE_REC_SIZE)
#define LB_DAMAGE_ENTRY_SIZE     32u
#define LB_INDEX_ENTRY_SIZE      32u
#define LB_FOOTER_SIZE          512u

#define LB_MAX_DIAGS 4096u

/*
 * One decoded marking record.  The raw supplier fields (local seconds,
 * day counter, time zone and handover boundary) are kept next to the
 * interpreted absolute time so that a read-back never has to guess.
 */
typedef struct {
    uint64_t segment;          /* rail segment number */
    int64_t  distance_mm;      /* signed marking distance, millimetres */
    int64_t  abs_time;         /* interpreted Unix seconds (UTC) */
    uint64_t handover_epoch;   /* device day/handover boundary, Unix seconds */
    uint64_t handover_id;      /* device handover sequence number */
    uint32_t raw_local_secs;   /* supplier value: seconds since local midnight */
    uint32_t raw_day_index;    /* supplier value: raw day counter */
    uint64_t day_index;        /* normalised: continues across supplier rollovers */
    uint32_t legacy_rec_slot;  /* supplier slot, 0 when not from a legacy page */
    int32_t  tz_off_min;       /* supplier value: local offset from UTC, minutes */
    int8_t   direction;        /* +1 forward, -1 reverse, 0 unknown */
    uint8_t  source_version;   /* legacy supplier version: 1 or 2 */
    uint16_t flags;            /* LB_RECF_* */
    uint32_t source_page;      /* 1-based physical page in the legacy book */
    uint16_t source_index;     /* record slot inside that page */
    uint16_t dup_group;        /* 0, or duplicate-group id */
} lb_record;

/*
 * Duplicate grouping: records sharing (segment, direction, raw_local_secs)
 * and either the interpreted instant or a cross-version day-counter reset
 * belong to one group.  The earliest member is canonical; every other one
 * carries LB_RECF_DUP.  All members (canonical included) carry dup_group.
 */
#define LB_RECF_DUP       0x0001u

typedef enum {
    LB_DIAG_NONE = 0,
    LB_DIAG_TRUNCATED,
    LB_DIAG_BAD_MAGIC,
    LB_DIAG_UNSUPPORTED_VERSION,
    LB_DIAG_VERSION_CONFLICT,
    LB_DIAG_LENGTH_CONFLICT,
    LB_DIAG_CHECKSUM,
    LB_DIAG_PAGE_GAP,
    LB_DIAG_PAGE_BACKWARDS,
    LB_DIAG_PAGE_UNKNOWN,
    LB_DIAG_PAGE_MISMATCH,
    LB_DIAG_RECORD_INVALID,
    LB_DIAG_ORDER,
    LB_DIAG_INDEX_MISMATCH,
    LB_DIAG_HEADER_BAD,
    LB_DIAG_IO,
    LB_DIAG_NO_DATA
} lb_diag_code;

const char *lb_diag_code_name(lb_diag_code code);

typedef struct {
    lb_diag_code code;
    int         fatal;               /* strict import cannot continue */
    uint64_t    first_uncertain_offset;
    uint64_t    physical_page;       /* 1-based, 0 when not applicable */
    uint64_t    declared_page;
    uint64_t    missing_first;       /* declared page range, when known */
    uint64_t    missing_last;
    char        detail[160];
} lb_diag;

typedef struct {
    lb_diag *v;
    size_t   n;
    size_t   cap;
    size_t   dropped;
} lb_diag_list;

void lb_diags_init(lb_diag_list *l);
void lb_diags_free(lb_diag_list *l);
void lb_diags_clear(lb_diag_list *l);
/* Returns 0 on success; extra diagnostics beyond LB_MAX_DIAGS are counted. */
int  lb_diags_add(lb_diag_list *l, lb_diag_code code, int fatal,
                  uint64_t first_uncertain_offset, uint64_t physical_page,
                  uint64_t declared_page, uint64_t missing_first,
                  uint64_t missing_last, const char *fmt, ...);

/* ------------------------------------------------------------------ */
/* CRC / endian / time helpers                                         */
/* ------------------------------------------------------------------ */
uint32_t lb_crc32c(uint32_t seed, const void *data, size_t len);
/* CRC over data with the 4 bytes at [zero_off, zero_off+4) treated as 0. */
uint32_t lb_crc32c_zero_u32(const void *data, size_t len, size_t zero_off);
uint64_t lb_hash64(const void *data, size_t len);
uint64_t lb_hash64_update(uint64_t seed, const void *data, size_t len);

int64_t  lb_floor_div(int64_t a, int64_t b);
/* Day number in the local time zone that abs_time falls into. */
int64_t  lb_interpreted_day(const lb_record *r);
int      lb_format_utc(int64_t epoch, char out[static 32]);
int      lb_format_local(int64_t epoch, int32_t tz_off_min, char out[static 32]);

/* ------------------------------------------------------------------ */
/* Legacy supplier book                                                */
/* ------------------------------------------------------------------ */
typedef struct {
    uint8_t  version;          /* 1 or 2, detected from the record width */
    uint16_t flags;
    uint32_t declared_page;
    uint32_t day_index;
    uint64_t handover_id;
    uint64_t handover_epoch;
    int32_t  tz_off_min;
    uint32_t record_count;
    uint32_t payload_len;
    uint32_t rec_size;         /* 16 for V1, 32 for V2 */
    const uint8_t *payload;
} lb_legacy_page;

/*
 * Parse and fully validate one 1024-byte legacy page.  `avail` may be less
 * than the page size only for the final, truncated page.  Diagnostics carry
 * the first byte offset whose meaning is no longer certain.
 */
int lb_legacy_parse_page(const uint8_t *page, size_t avail, uint64_t page_offset,
                         lb_legacy_page *out, lb_diag_list *diags);

/*
 * Decode record `idx` of a parsed page.  Returns 0 on success, -1 when the
 * record itself is semantically invalid (a diagnostic is appended).
 */
int lb_legacy_decode_record(const lb_legacy_page *pg, uint32_t idx,
                            uint64_t record_offset, lb_record *out,
                            lb_diag_list *diags);

/* Build a canonical legacy page (used by export and the fixture tools).
 * `records` may contain records of both versions: the version flag is taken
 * from the page's mine, not from individual records. */
int lb_legacy_build_page(uint8_t page[LB_LEGACY_PAGE_SIZE], uint8_t version,
                         uint32_t declared_page, uint32_t day_index,
                         uint64_t handover_id, uint64_t handover_epoch,
                         int32_t tz_off_min, const lb_record *records,
                         size_t nrecords);

typedef struct {
    uint64_t source_size;
    uint64_t source_pages;     /* full 1024-byte slots in the file */
    uint64_t good_pages;
    uint64_t bad_pages;
    uint64_t gap_pages;        /* number of declared pages reported missing */
    uint64_t records;
    uint64_t truncation_bytes;
} lb_legacy_stats;

typedef struct {
    const char *legacy_path;
    const char *archive_path;
    const char *tmp_dir;       /* NULL: $TMPDIR or /tmp */
    int         tolerant;      /* salvage mode */
    int         verbose;
    lb_diag_list *diags;       /* caller-owned, may be NULL */
    lb_legacy_stats *stats;    /* optional output */
} lb_import_opts;

/*
 * Import a legacy book.  Strict mode refuses the whole book on the first
 * damage; tolerant ("salvage") mode writes every independently validated
 * page and records explicit holes in the output archive.
 *
 * Returns 0 = complete, 2 = salvage produced a partial archive,
 * 1 = failure (no usable archive).
 */
int lb_import_legacy(const lb_import_opts *opt);

/* ------------------------------------------------------------------ */
/* Archive                                                             */
/* ------------------------------------------------------------------ */
typedef struct {
    uint32_t version;
    uint32_t page_size;
    uint32_t record_size;
    uint32_t flags;
    uint64_t data_page_count;
    uint64_t record_count;
    uint64_t index_offset;
    uint64_t index_entries;
    uint64_t damage_offset;
    uint64_t damage_entries;
    uint64_t footer_offset;
    uint64_t source_size;
    uint64_t source_pages;
    uint64_t source_pages_good;
    uint64_t source_pages_bad;
    uint64_t dup_groups;
    int64_t  created_epoch;
    uint8_t  uuid[16];
} lb_archive_header;

typedef struct lb_archive lb_archive;

typedef struct {
    uint64_t first_segment;
    uint64_t last_segment;
    uint64_t page_no;
    uint64_t page_offset;
} lb_index_entry;

typedef struct {
    uint32_t source_page_first;
    uint32_t source_page_last;
    uint64_t source_offset;
    uint32_t code;
    uint32_t reserved;
    uint64_t extra;
} lb_damage_entry;

int  lb_archive_open(const char *path, lb_archive **out, lb_diag_list *diags);
void lb_archive_close(lb_archive *a);
const lb_archive_header *lb_archive_header_get(const lb_archive *a);
uint64_t lb_archive_file_size(const lb_archive *a);

typedef int (*lb_record_cb)(void *ctx, const lb_record *r, uint64_t ordinal);

typedef struct {
    uint64_t pages_seen;
    uint64_t pages_good;
    uint64_t pages_bad;
    uint64_t records;
    uint64_t first_bad_page;    /* 0 when none */
    uint64_t last_bad_page;
    uint64_t bad_ranges;        /* contiguous bad archive-page ranges */
    uint64_t damage_ranges;     /* merged source-hole ranges, any verdict */
    uint64_t gap_pages;         /* declared source pages reported missing */
    uint64_t index_errors;
} lb_scan_summary;

/*
 * mode 0: sequential physical traversal from page 1 to data_page_count.
 * mode 1: traversal driven by the on-disk index (the "jump" path).
 * Both modes validate every page and emit the same record order and the
 * same bad physical-page ranges for the same archive.
 */
int lb_archive_scan(lb_archive *a, int via_index, lb_record_cb cb, void *ctx,
                    lb_diag_list *diags, lb_scan_summary *summary);

/* Jump lookup by segment number using a binary search over the index. */
int lb_archive_get(lb_archive *a, uint64_t segment, lb_record_cb cb, void *ctx,
                   lb_diag_list *diags, lb_scan_summary *summary);

/*
 * Visit the records in archive order, grouping duplicate registrations.
 * Callback receives every record; dup_group and LB_RECF_DUP are set.
 * Duplicate key is (segment, interpreted day, direction): a stale supplier
 * day counter can therefore never turn the same registration into a new day.
 */
int lb_archive_duplicates(lb_archive *a, lb_record_cb cb, void *ctx,
                          lb_diag_list *diags, uint64_t *groups_out,
                          uint64_t *records_out);

/* Sample `count` non-adjacent data pages, validating them. */
int lb_archive_sample(lb_archive *a, uint64_t count, uint64_t seed,
                      lb_diag_list *diags, lb_scan_summary *summary,
                      uint64_t *pages_out);

/* Sequential read benchmark (CRC over every page, no record decoding). */
int lb_archive_bench_sequential(lb_archive *a, double *mb_per_sec,
                                uint64_t *bytes_out);

int lb_archive_index_entry(lb_archive *a, uint64_t i, lb_index_entry *e);
int lb_archive_damage_entry(lb_archive *a, uint64_t i, lb_damage_entry *d);

/* Export archive records back to a legacy book.
 * version_mode: 0 = keep each record's source version (mixed), 1 = force V1,
 * 2 = force V2.  Returns 0 on success. */
int lb_archive_export_legacy(lb_archive *a, const char *path, int version_mode,
                             lb_diag_list *diags);

/* ------------------------------------------------------------------ */
/* Misc                                                                */
/* ------------------------------------------------------------------ */
int      lb_file_size_fd(int fd, uint64_t *size);
uint64_t lb_now_epoch(void);
uint64_t lb_rss_bytes(void);

#endif /* LB_H */
