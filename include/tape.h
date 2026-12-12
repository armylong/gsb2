/* tape.h — offline paper-tape archive: decoding, diagnostics, round-trip.
 *
 * The archive ("offline package") is a concatenation of segments.  Each
 * segment carries one scan density (coarse/fine), one generation ("rev")
 * of the narrow serial-number rule, optional preservation marks, and
 * optional free-form annotations supplied by the librarian.  A segment is
 * itself made of blocks: a block is one serial number plus the checksum
 * marks that follow it, and is terminated by a delimiter that may be
 * damaged/absent at the tail of a truncated file.
 *
 * Design points that the requirements pin down:
 *   - multi-generation numbering, mixed densities, retained marks and
 *     annotated manual review can appear in the same package;
 *   - when the same serial appears in two adjacent segments, both physical
 *     sources are reported (so their logical order can be checked);
 *   - annotations that this build does not understand are carried through
 *     byte-for-byte;
 *   - a file that ends with less than one complete serial yields the offset
 *     of the first incomplete byte; confirmed results never change when more
 *     independently verifiable segments arrive later;
 *   - shared prefixes between generations (e.g. rev2 "12" is a prefix of
 *     rev3 "123"), end-alignment padding and serials that are illegal for a
 *     generation are all diagnosed *with the generation of the offending
 *     segment*, and a malformed block never aborts the whole archive;
 *   - sealed ("fixed") archives for complete and partially-missing packages,
 *     plus random access into arbitrary segments of a >1GB archive without
 *     decoding from the start.  Parallel reads of three different segments
 *     must stay under 48MB total.
 */
#ifndef TAPE_H
#define TAPE_H

#include <stddef.h>
#include <stdint.h>
#include <stdio.h>

#ifdef __cplusplus
extern "C" {
#endif

/* ---- generations of the narrow serial rule ----------------------------- */
/* The "narrow serial" is a decimal word of a fixed width per generation.
 *  rev1: width 4, mod-97 check marks, no leading-zero ban.
 *  rev2: width 6, mod-11 check marks, leading zero allowed.
 *  rev3: width 8, mod-97 check marks, leading zero banned.
 *  rev4: width 10, mod-97, leading zero banned, end-aligned padding allowed.
 * Widths differ, so a shorter serial read with the wrong generation is the
 * classic "copy half of the next width" bug this tool must not repeat. */
typedef enum {
    TAPE_REV1 = 1, /* width 4  */
    TAPE_REV2 = 2, /* width 6  */
    TAPE_REV3 = 3, /* width 8  */
    TAPE_REV4 = 4  /* width 10 */
} TapeRev;

typedef enum {
    TAPE_DENSITY_COARSE = 0, /* wide scan spacing: data marks only */
    TAPE_DENSITY_FINE   = 1  /* fine scan: parity/guard marks visible */
} TapeDensity;

/* ---- diagnostics ------------------------------------------------------ */
typedef enum {
    TAPE_OK = 0,
    TAPE_ERR_ARG,          /* bad argument */
    TAPE_ERR_IO,           /* I/O failure */
    TAPE_ERR_FORMAT,       /* structural format error */
    TAPE_ERR_TRUNCATED,    /* file/tail ends before a complete serial */
    TAPE_ERR_NO_MEMORY,
    TAPE_ERR_RANGE,        /* requested segment/byte range out of range */
    TAPE_ERR_DAMAGED       /* damaged block; detail in diag */
} TapeStatus;

typedef enum {
    TAPE_DIAG_INFO = 0,
    TAPE_DIAG_WARN = 1,
    TAPE_DIAG_ERROR = 2
} TapeSeverity;

/* A single diagnostic.  `rev` is always the generation of the segment in
 * which the event happened (TAPE_REV_ANY/0 when not attributable). */
typedef struct {
    TapeStatus code;
    TapeSeverity severity;
    int rev;              /* segment generation, 0 when not applicable */
    int density;          /* segment density, -1 when not applicable */
    int segment_index;    /* -1 when not applicable */
    uint64_t offset;      /* byte offset in the archive/file */
    char message[256];    /* human readable, NUL-terminated */
    char field[64];       /* offending field name, e.g. "serial" */
} TapeDiagnostic;

typedef void (*TapeDiagFn)(void *user, const TapeDiagnostic *diag);

/* ---- measured bit ranges ---------------------------------------------- */
/* Every decoded serial reports the bit range it actually occupied on the
 * physical medium: [start_bit, end_bit) measured from the start of the
 * archive file, plus the segment-relative range.  This is what "实测位范围"
 * means: not the nominal width, but what was actually seen. */
typedef struct {
    uint64_t start_bit;      /* absolute bit offset of the serial */
    uint64_t end_bit;        /* absolute bit offset one past the last bit */
    uint64_t seg_start_bit;  /* segment-relative start bit */
    uint64_t seg_end_bit;    /* segment-relative end bit */
} TapeBitRange;

/* ---- one decoded serial ---------------------------------------------- */
typedef struct {
    char     serial[16];     /* decimal digits, NUL-terminated */
    uint8_t  rev;            /* generation that decoded this serial */
    uint8_t  density;
    uint16_t flags;          /* TAPE_SERIAL_* below */
    uint32_t segment_index;
    uint32_t block_index;    /* index of the block within its segment */
    uint64_t file_offset;    /* absolute byte offset of the serial start */
    uint64_t length;         /* byte length of the serial */
    TapeBitRange bits;
    char     source[64];     /* physical source label, e.g. "scanA/seg2" */
    char     checkmarks[32]; /* retained check-mark chars, may be empty */
} TapeSerial;

enum {
    TAPE_SERIAL_LEADING_ZERO = 1u << 0, /* rev allowed it and it was used */
    TAPE_SERIAL_PADDED       = 1u << 1, /* end-aligned padding stripped */
    TAPE_SERIAL_DUPLICATE    = 1u << 2, /* same serial, another source      */
    TAPE_SERIAL_CHECK_FAIL   = 1u << 3  /* checksum mismatch (still reported) */
};

/* A pair of physical sources that carry the same serial in adjacent
 * segments.  Both blocks are kept verbatim so their logical order (which
 * was scanned first) can be checked independently. */
typedef struct {
    char serial[16];
    uint32_t segment_a, block_a;
    uint32_t segment_b, block_b;
    uint64_t file_offset_a, file_offset_b; /* logical order = ascending    */
    char source_a[64], source_b[64];
} TapeDuplicate;

/* ---- annotations ------------------------------------------------------ */
/* Free-form librarian note.  Anything this build does not understand is
 * labelled "opaque" and kept byte-for-byte for round-tripping. */
typedef struct {
    uint32_t segment_index;
    uint64_t file_offset;
    uint32_t length;
    uint8_t  opaque;   /* 1 = unknown to this build, preserved raw */
    char    *text;     /* NUL-terminated copy (may contain NUL if opaque) */
    uint32_t text_len; /* raw length for opaque notes */
} TapeAnnotation;

/* ---- decoded archive ------------------------------------------------- */
typedef struct TapeArchive TapeArchive; /* opaque; see tape_load/… */

/* ---- reading ---------------------------------------------------------- */
typedef struct {
    TapeDiagFn diag;
    void      *diag_user;
    /* When non-zero, stop decoding at the first damaged block instead of
     * reporting it and continuing (default is to continue: requirement 4). */
    int        stop_on_damage;
} TapeReadOptions;

/* Decode an archive from a file.  Diagnostics are streamed through
 * opts->diag as they occur; the returned archive owns all decoded data.
 * An archive that is valid but ends mid-serial still succeeds: the result
 * carries TAPE_ARCHIVE_INCOMPLETE and the first incomplete offset. */
TapeStatus tape_load_file(const char *path, const TapeReadOptions *opts,
                          TapeArchive **out);
/* Decode from a caller-owned buffer (no mmap); used by tests and tools. */
TapeStatus tape_load_bytes(const void *data, size_t len,
                           const TapeReadOptions *opts, TapeArchive **out);
void        tape_free(TapeArchive *arch);

/* ---- archive inspection ---------------------------------------------- */
typedef struct {
    uint32_t segment_count;
    uint32_t serial_count;
    uint32_t annotation_count;
    uint32_t duplicate_count;
    uint32_t diagnostic_count;
    uint32_t revs_seen;        /* bitmask of 1<<rev */
    uint64_t file_size;
    uint64_t data_bits;        /* total physical bits accounted for */
    int      complete;         /* 1 = every segment ended cleanly */
    int      has_partial_tail; /* 1 = file ends inside a serial */
    uint64_t first_incomplete_offset; /* byte offset, valid if flag set  */
    uint64_t first_incomplete_bit;
    uint32_t first_incomplete_segment;
    uint64_t reserved_tail_bytes; /* bytes after last complete block */
} TapeInfo;

void tape_info(const TapeArchive *arch, TapeInfo *out);

/* Iterate decoded serials.  Returns 0 when index is past the end. */
int tape_serial_at(const TapeArchive *arch, uint32_t index, TapeSerial *out);

/* Iterate annotations (including opaque ones).  Returns 0 past the end. */
int tape_annotation_at(const TapeArchive *arch, uint32_t index,
                       TapeAnnotation *out);

/* Iterate duplicate pairs.  Returns 0 past the end. */
int tape_duplicate_at(const TapeArchive *arch, uint32_t index,
                      TapeDuplicate *out);

/* ---- segment descriptors --------------------------------------------- */
typedef struct {
    uint32_t index;
    uint8_t  rev;
    uint8_t  density;
    uint32_t flags;
    uint64_t file_offset;   /* first byte of the segment header */
    uint64_t data_offset;   /* first byte of segment payload         */
    uint64_t length;        /* total bytes including header          */
    uint64_t block_count;
    uint32_t serial_count;
    uint32_t annotation_count;
    char     source[64];
    char     note[128];
} TapeSegment;

enum {
    TAPE_SEG_RETAINED_MARKS = 1u << 0,
    TAPE_SEG_MANUAL_REVIEW  = 1u << 1,
    TAPE_SEG_PADDED_END     = 1u << 2,
    TAPE_SEG_DAMAGED        = 1u << 3
};

int tape_segment_count(const TapeArchive *arch);
int tape_segment_at(const TapeArchive *arch, uint32_t index, TapeSegment *out);

/* ---- random access ---------------------------------------------------- */
/* Build an index (one mmap/one sequential pass over headers only) so that
 * arbitrary segments of a >1GB archive can be read without decoding from
 * the beginning.  The index lives in the returned handle. */
typedef struct TapeIndex TapeIndex;
TapeStatus tape_index_open(const char *path, TapeIndex **out);
void       tape_index_close(TapeIndex *idx);
uint32_t   tape_index_segments(const TapeIndex *idx);
uint64_t   tape_index_file_size(const TapeIndex *idx);

/* Read exactly one segment by index, decoding only that segment's bytes.
 * `budget_bytes` caps the scratch memory this call may use (0 = default).
 * Returns TAPE_ERR_RANGE when the segment index is out of range. */
TapeStatus tape_index_read_segment(TapeIndex *idx, uint32_t segment,
                                   int include_serials,
                                   TapeArchive **out);

/* ---- writing / round-trip -------------------------------------------- */
typedef struct TapeWriter TapeWriter;

typedef struct {
    /* 1 = refuse to emit a serial that is illegal for its generation
     * (e.g. leading zero in rev3); 0 = emit it and record a diagnostic. */
    int strict_generations;
    int emit_measured_ranges; /* write bit ranges into the fixed archive */
} TapeWriteOptions;

TapeWriter *tape_writer_new(const TapeWriteOptions *opts);

/* Begin a segment with the given generation/density and source label. */
TapeStatus tape_writer_begin_segment(TapeWriter *w, uint8_t rev, uint8_t density,
                                     const char *source, uint32_t flags,
                                     const char *note);
/* Append a serial block.  `checkmarks` may be NULL.  The writer computes
 * the bit range from the byte layout it emits. */
TapeStatus tape_writer_serial(TapeWriter *w, const char *serial,
                              const char *checkmarks);
/* Append an annotation.  When opaque is non-zero the raw bytes are written
 * unchanged so an unknown note survives a round-trip. */
TapeStatus tape_writer_annotation(TapeWriter *w, const char *text,
                                  uint32_t text_len, int opaque);
/* Replay a raw block body exactly (used for byte-exact round-trip and for
 * sealing partial archives).  Bypasses generation validation on purpose. */
TapeStatus tape_writer_raw_block(TapeWriter *w, uint8_t tag, uint32_t body_len,
                                 const uint8_t *body);
TapeStatus tape_writer_end_segment(TapeWriter *w);

/* Serialize everything written so far to memory (owned by writer) or file.
 * `mem` is valid until the next write or tape_writer_free(). */
TapeStatus tape_writer_finish(TapeWriter *w, const uint8_t **mem,
                              size_t *len);
TapeStatus tape_writer_write_file(TapeWriter *w, const char *path);
void       tape_writer_free(TapeWriter *w);

/* ---- round-trip verification ----------------------------------------- */
/* Rewrites every decoded segment (including opaque annotations) and checks
 * that the byte stream is identical to the source archive.  Diagnostics
 * found while re-reading are appended through opts->diag. */
typedef struct {
    int      byte_identical;    /* 1 = archive reproduced exactly */
    uint32_t serials_written;
    uint32_t annotations_written;
    uint32_t opaque_annotations;
    uint32_t mismatches;
} TapeRoundTripReport;

TapeStatus tape_roundtrip(const char *path, const TapeWriteOptions *opts,
                          TapeRoundTripReport *report);

/* ---- diagnostics collection ------------------------------------------ */
/* Convenience collector: stores diagnostics in a growable list.  Free with
 * tape_diag_list_free(). */
typedef struct {
    TapeDiagnostic *items;
    size_t count, cap;
    /* first partial-tail information */
    int has_partial;
    uint64_t partial_offset;
} TapeDiagList;
void tape_diag_list_init(TapeDiagList *l);
void tape_diag_list_free(TapeDiagList *l);
TapeDiagFn tape_diag_list_sink(TapeDiagList *l); /* installs as opts.diag */

/* ---- string helpers --------------------------------------------------- */
const char *tape_status_str(TapeStatus st);
const char *tape_rev_str(int rev);        /* "rev1".."rev4" or "rev?"      */
const char *tape_density_str(int density);/* "coarse"/"fine"/"?"           */
int tape_format_serial(const TapeSerial *s, char *buf, size_t n);
int tape_format_segment(const TapeSegment *s, char *buf, size_t n);
int tape_format_info(const TapeInfo *i, char *buf, size_t n);
int tape_format_diagnostic(const TapeDiagnostic *d, char *buf, size_t n);
int tape_write_report(const TapeArchive *a, FILE *fp);
int tape_write_report_with_diags(const TapeArchive *a,
                                 const TapeDiagList *diags, FILE *fp);

/* ---- sealing ("fixed archives") -------------------------------------- */
/* Seal the decoded archive into a standalone fixed file.  Opaque
 * annotations and every decoded block are replayed byte-for-byte.  When
 * `include_partial` is 1, a trailing partial segment is sealed with the
 * bytes that were physically present and its first incomplete offset is
 * recorded in a sidecar "PARTIAL" segment note (the file remains readable
 * by tape_load_file).  Returns TAPE_OK on success. */
TapeStatus tape_seal(const TapeArchive *a, const char *path,
                     const TapeWriteOptions *opts, int include_partial);

/* ---- diagnostics counts --------------------------------------------- */
uint32_t tape_diag_count(const TapeDiagList *l);
const TapeDiagnostic *tape_diag_item(const TapeDiagList *l, uint32_t i);

#ifdef __cplusplus
}
#endif
#endif /* TAPE_H */
