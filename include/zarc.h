/*
 * zarc.h - public API of the ZARC archive library.
 *
 * ZARC is a custom binary archive format with DEFLATE-style compression,
 * implemented using only the C standard library (plus POSIX dirent/unistd
 * helpers for filesystem traversal).  The decoder is designed for untrusted
 * inputs: every size field is range/overflow checked before allocation,
 * compressed substreams are bounded, and extraction rolls back on any error.
 */
#ifndef ZARC_H
#define ZARC_H

#include <stddef.h>
#include <stdint.h>
#include <stdio.h>

#ifdef __cplusplus
extern "C" {
#endif

/* ---- error codes ------------------------------------------------------- */
enum {
    ZARC_OK = 0,
    ZARC_E_IO = 1,          /* underlying stream error                 */
    ZARC_E_MEMORY = 2,      /* allocation failure                       */
    ZARC_E_TRUNCATED = 3,   /* archive/stream ended unexpectedly        */
    ZARC_E_FORMAT = 4,      /* malformed archive or bitstream           */
    ZARC_E_CRC = 5,         /* checksum mismatch                        */
    ZARC_E_LIMIT = 6,       /* configured resource limit exceeded       */
    ZARC_E_PATH = 7,        /* unsafe / invalid path name               */
    ZARC_E_USAGE = 8,       /* bad API arguments                        */
    ZARC_E_INTERNAL = 9     /* invariant failure in this library        */
};

const char *zarc_strerror(int code);

/* ---- on-disk format constants ----------------------------------------- */
#define ZARC_MAGIC "ZARC1\x00\x01\x02"
#define ZARC_MAGIC_LEN 8u
#define ZARC_FMT_VERSION 1u
#define ZARC_HEADER_SIZE 28u       /* magic(8)+hcrc(4)+reserved(4)+size(8)+n(4) */
#define ZARC_ENTRY_FIXED_SIZE 25u  /* type(1)+plen(2)+mode(2)+size(8)+csize(8)+crc(4) */

enum { ZARC_TYPE_FILE = 1, ZARC_TYPE_DIR = 2 };

/* ---- resource limits --------------------------------------------------- */
#define ZARC_DEFAULT_MAX_ENTRIES 1000000u
#define ZARC_DEFAULT_MAX_PATH_LEN 4096u
#define ZARC_DEFAULT_MAX_PATH_COMPONENTS 128u
#define ZARC_DEFAULT_MAX_NAME_COMPONENT 255u
/* 2 GiB defaults; CLI flags can tighten or loosen them. */
#define ZARC_DEFAULT_MAX_ARCHIVE_SIZE (INT64_C(1) << 31)
#define ZARC_DEFAULT_MAX_TOTAL_UNCOMPRESSED (INT64_C(1) << 31)
#define ZARC_DEFAULT_MAX_TOTAL_COMPRESSED (INT64_C(1) << 31)
#define ZARC_DEFAULT_MAX_ENTRY_SIZE (INT64_C(1) << 29)
/* A single file may not expand to more than N times its compressed size. */
#define ZARC_DEFAULT_MAX_RATIO 200u

typedef struct zarc_limits {
    uint64_t max_archive_size;
    uint64_t max_total_uncompressed;
    uint64_t max_total_compressed;
    uint64_t max_entry_size;
    uint64_t max_compression_ratio; /* x:1, e.g. 200 == 200:1 */
    uint32_t max_entries;
    uint32_t max_path_len;
    uint32_t max_path_components;
} zarc_limits_t;

void zarc_default_limits(zarc_limits_t *limits);

/* ---- public API -------------------------------------------------------- */

/* Pack src_dir into archive_path.  level: 0 (store) .. 9 (best). */
int zarc_pack(const char *src_dir, const char *archive_path, int level,
              char *errbuf, size_t errbuf_size);

/* Extract archive_path into dest_dir, creating dest_dir if needed.
 * Any failure leaves no partially extracted files behind. */
int zarc_unpack(const char *archive_path, const char *dest_dir,
                const zarc_limits_t *limits,
                char *errbuf, size_t errbuf_size);

/* List entries (tab-separated type/size/csize/path) to out. */
int zarc_list_archive(const char *archive_path, FILE *out,
                      char *errbuf, size_t errbuf_size);

/* Decode and verify every entry without writing anything to disk. */
int zarc_test_archive(const char *archive_path, const zarc_limits_t *limits,
                      char *errbuf, size_t errbuf_size);

/* Built-in self test (Huffman invariants, CRC vectors, path checks). */
int zarc_selftest(char *errbuf, size_t errbuf_size);

#ifdef __cplusplus
}
#endif
#endif /* ZARC_H */
