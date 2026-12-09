/*
 * archive_decode.c - decode-side container logic (unpack/list/test).
 */
#include "zarc.h"
#include "util.h"
#include "fs.h"
#include "bitio.h"
#include "codec.h"

#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

/* ================================================================== */
/* decode-side container logic                                        */
/* ================================================================== */

static int checked_add(uint64_t a, uint64_t b, uint64_t *out,
                       char *errbuf, size_t esz, const char *what)
{
    if (zc_add_u64(a, b, out) != ZARC_OK) {
        zc_seterr(errbuf, esz, "%s overflows 64-bit range", what);
        return ZARC_E_LIMIT;
    }
    return ZARC_OK;
}

/* Read and validate the global header at the start of f.  On success
 * positions f at the first entry and returns the declared entry count. */
static int read_global_header(FILE *f, const zarc_limits_t *lim,
                              uint32_t *nentries, uint64_t *declared_size,
                              uint32_t *file_crc,
                              char *errbuf, size_t esz)
{
    uint8_t hdr[ZARC_HEADER_SIZE];
    int rc = zc_read_full(f, hdr, sizeof(hdr));
    if (rc != ZARC_OK) {
        zc_seterr(errbuf, esz, "archive shorter than header");
        return rc;
    }
    if (memcmp(hdr, ZARC_MAGIC, ZARC_MAGIC_LEN) != 0) {
        zc_seterr(errbuf, esz, "bad magic; not a ZARC archive");
        return ZARC_E_FORMAT;
    }
    uint32_t version = zc_get_u32(hdr + 12);
    if (version != ZARC_FMT_VERSION) {
        zc_seterr(errbuf, esz, "unsupported format version %u", version);
        return ZARC_E_FORMAT;
    }
    *declared_size = zc_get_u64(hdr + 16);
    *nentries = zc_get_u32(hdr + 24);
    (void)file_crc;

    if (*declared_size < ZARC_HEADER_SIZE + 20u ||
        *declared_size > lim->max_archive_size) {
        zc_seterr(errbuf, esz, "archive size %llu outside permitted range",
                  (unsigned long long)*declared_size);
        return ZARC_E_LIMIT;
    }
    if (*nentries == 0 || *nentries > lim->max_entries) {
        zc_seterr(errbuf, esz, "entry count %u outside permitted range",
                  *nentries);
        return ZARC_E_LIMIT;
    }
    return ZARC_OK;
}

typedef struct zdec_entry {
    uint8_t type;
    uint16_t mode;
    uint64_t size;
    uint64_t csize;
    uint32_t dcrc;
    uint8_t *path;
    uint32_t path_len;
    uint64_t data_offset;   /* start of compressed substream */
} zdec_entry_t;

/* Parse every entry header (does not touch compressed payloads). */
static int parse_headers(FILE *f, uint32_t nentries,
                         const zarc_limits_t *lim,
                         zdec_entry_t **out_arr,
                         uint64_t *sum_uncomp, uint64_t *sum_comp,
                         char *errbuf, size_t esz)
{
    zdec_entry_t *arr = (zdec_entry_t *)calloc(nentries, sizeof(*arr));
    if (!arr)
        return ZARC_E_MEMORY;

    uint64_t su = 0, sc = 0;
    int rc = ZARC_OK;
    for (uint32_t i = 0; i < nentries; i++) {
        uint8_t fixed[ZARC_ENTRY_FIXED_SIZE];
        rc = zc_read_full(f, fixed, sizeof(fixed));
        if (rc != ZARC_OK) {
            zc_seterr(errbuf, esz, "truncated entry header #%u", i);
            goto fail;
        }
        zdec_entry_t *e = &arr[i];
        e->type = fixed[0];
        e->path_len = zc_get_u16(fixed + 1);
        e->mode = zc_get_u16(fixed + 3);
        e->size = zc_get_u64(fixed + 5);
        e->csize = zc_get_u64(fixed + 13);
        e->dcrc = zc_get_u32(fixed + 21);


        if (e->type != ZARC_TYPE_FILE && e->type != ZARC_TYPE_DIR) {
            zc_seterr(errbuf, esz, "entry #%u has unknown type %u", i,
                      e->type);
            rc = ZARC_E_FORMAT;
            goto fail;
        }
        if (e->path_len == 0 || e->path_len >= lim->max_path_len) {
            zc_seterr(errbuf, esz, "entry #%u bad path length", i);
            rc = ZARC_E_PATH;
            goto fail;
        }
        e->path = (uint8_t *)malloc((size_t)e->path_len + 1u);
        if (!e->path) { rc = ZARC_E_MEMORY; goto fail; }
        rc = zc_read_full(f, e->path, e->path_len);
        if (rc != ZARC_OK) {
            zc_seterr(errbuf, esz, "truncated path in entry #%u", i);
            goto fail;
        }
        e->path[e->path_len] = 0;
        rc = zc_validate_relpath(e->path, e->path_len, lim);
        if (rc != ZARC_OK) {
            zc_seterr(errbuf, esz, "unsafe path rejected: '%s'", e->path);
            goto fail;
        }

        if (e->type == ZARC_TYPE_DIR) {
            if (e->size != 0 || e->csize != 0 || e->dcrc != 0) {
                zc_seterr(errbuf, esz, "directory entry #%u has payload", i);
                rc = ZARC_E_FORMAT;
                goto fail;
            }
        } else {
            if (e->size > lim->max_entry_size) {
                zc_seterr(errbuf, esz,
                          "entry #%u size %llu exceeds per-file limit",
                          i, (unsigned long long)e->size);
                rc = ZARC_E_LIMIT;
                goto fail;
            }
            if (e->csize == 0 && e->size != 0) {
                zc_seterr(errbuf, esz, "entry #%u zero csize", i);
                rc = ZARC_E_FORMAT;
                goto fail;
            }
            if (e->csize > 0) {
                /* Ratio guard before any payload is touched. */
                uint64_t ratio;
                if (zc_mul_u64(e->csize, lim->max_compression_ratio,
                               &ratio) != ZARC_OK ||
                    e->size > ratio) {
                    zc_seterr(errbuf, esz,
                              "entry #%u compression ratio above %llu:1",
                              i,
                              (unsigned long long)lim->max_compression_ratio);
                    rc = ZARC_E_LIMIT;
                    goto fail;
                }
            }
        }

        if (checked_add(su, e->size, &su, errbuf, esz, "total size")
                != ZARC_OK ||
            checked_add(sc, e->csize, &sc, errbuf, esz, "total csize")
                != ZARC_OK) {
            rc = ZARC_E_LIMIT;
            goto fail;
        }
        if (su > lim->max_total_uncompressed ||
            sc > lim->max_total_compressed) {
            zc_seterr(errbuf, esz, "archive totals exceed memory budget");
            rc = ZARC_E_LIMIT;
            goto fail;
        }

        e->data_offset = (uint64_t)ftell(f);
        if (e->csize > 0 && fseek(f, (long)(e->data_offset + e->csize),
                                  SEEK_SET) != 0) {
            zc_seterr(errbuf, esz, "archive ends inside entry #%u payload",
                      i);
            rc = ZARC_E_TRUNCATED;
            goto fail;
        }
    }

    /* Footer must be exactly 20 bytes. */
    long pos = ftell(f);
    if (pos < 0) { rc = ZARC_E_IO; goto fail; }
    uint8_t footer[20];
    rc = zc_read_full(f, footer, sizeof(footer));
    if (rc != ZARC_OK) {
        zc_seterr(errbuf, esz, "truncated footer");
        goto fail;
    }
    uint64_t foot_u = zc_get_u64(footer);
    uint64_t foot_c = zc_get_u64(footer + 8);
    uint32_t foot_body_crc = zc_get_u32(footer + 16);
    if (foot_u != su || foot_c != sc) {
        zc_seterr(errbuf, esz, "footer totals do not match entries");
        rc = ZARC_E_FORMAT;
        goto fail;
    }
    (void)foot_body_crc;

    /* Exactly the trailing file CRC should remain. */
    long end_pos = ftell(f);
    if (fseek(f, 0, SEEK_END) != 0) { rc = ZARC_E_IO; goto fail; }
    long real_end = ftell(f);
    if (real_end != end_pos + 4) {
        zc_seterr(errbuf, esz, "trailing garbage or missing file CRC");
        rc = ZARC_E_FORMAT;
        goto fail;
    }

    *out_arr = arr;
    *sum_uncomp = su;
    *sum_comp = sc;
    return ZARC_OK;

fail:
    for (uint32_t i = 0; i < nentries; i++)
        free(arr[i].path);
    free(arr);
    return rc;
}

/* Verify the full-file CRC over bytes [0, real_end-4). */
static int verify_file_crc(FILE *f, long real_end,
                           char *errbuf, size_t esz)
{
    if (fseek(f, 0, SEEK_SET) != 0)
        return ZARC_E_IO;
    uint8_t chunk[8192];
    long cover = real_end - 4;
    uint32_t crc = zc_crc32_begin();
    while (cover > 0) {
        size_t want = cover > (long)sizeof(chunk) ? sizeof(chunk)
                                                   : (size_t)cover;
        size_t got = fread(chunk, 1, want, f);
        if (got == 0) {
            zc_seterr(errbuf, esz, "read error during CRC check");
            return ferror(f) ? ZARC_E_IO : ZARC_E_TRUNCATED;
        }
        crc = zc_crc32_update(crc, chunk, got);
        cover -= (long)got;
    }
    uint8_t buf[4];
    int rc = zc_read_full(f, buf, 4);
    if (rc != ZARC_OK)
        return rc;
    if (zc_get_u32(buf) != crc) {
        zc_seterr(errbuf, esz, "archive checksum mismatch");
        return ZARC_E_CRC;
    }
    return ZARC_OK;
}

/* Decode one file entry through the given sink; validates the plaintext
 * payload CRC recorded in the entry header.  The sink accumulates the CRC
 * of the decompressed bytes, which is what the stored dcrc refers to. */
static int decode_one_entry(FILE *f, const zdec_entry_t *e,
                            const zc_sink_t *sink,
                            char *errbuf, size_t esz)
{
    if (fseek(f, (long)e->data_offset, SEEK_SET) != 0)
        return ZARC_E_IO;

    zreader_t rr;
    zc_reader_init(&rr, f, e->csize);

    int rc = zc_decompress_stream(&rr, e->csize, e->size, sink,
                                  NULL, errbuf, esz);
    if (rc != ZARC_OK)
        return rc;
    if (zc_sink_crc(sink) != e->dcrc) {
        zc_seterr(errbuf, esz, "payload checksum mismatch");
        return ZARC_E_CRC;
    }
    return ZARC_OK;
}

static void free_entries(zdec_entry_t *arr, uint32_t n)
{
    for (uint32_t i = 0; i < n; i++)
        free(arr[i].path);
    free(arr);
}

/* Shared decode entry point used by unpack and test. */
static int open_and_parse(const char *archive_path,
                          const zarc_limits_t *limits_in,
                          FILE **out_f, zarc_limits_t *lim_used,
                          zdec_entry_t **out_arr, uint32_t *out_n,
                          char *errbuf, size_t esz)
{
    zarc_limits_t defaults;
    if (!limits_in) {
        zarc_default_limits(&defaults);
        limits_in = &defaults;
    }
    *lim_used = *limits_in;

    FILE *f = fopen(archive_path, "rb");
    if (!f) {
        zc_seterr(errbuf, esz, "cannot open '%s': %s", archive_path,
                  strerror(errno));
        return ZARC_E_IO;
    }
    if (fseek(f, 0, SEEK_END) != 0) {
        fclose(f);
        return ZARC_E_IO;
    }
    long real_end = ftell(f);
    if (real_end < (long)(ZARC_HEADER_SIZE + 20 + 4)) {
        fclose(f);
        zc_seterr(errbuf, esz, "file too small to be an archive");
        return ZARC_E_TRUNCATED;
    }
    rewind(f);

    uint32_t nentries;
    uint64_t declared_size;
    uint32_t dummy_crc;
    int rc = read_global_header(f, limits_in, &nentries, &declared_size,
                                 &dummy_crc, errbuf, esz);
    if (rc != ZARC_OK) {
        fclose(f);
        return rc;
    }
    if (declared_size != (uint64_t)real_end) {
        fclose(f);
        zc_seterr(errbuf, esz,
                  "declared size does not match actual file size");
        return ZARC_E_FORMAT;
    }

    rc = verify_file_crc(f, real_end, errbuf, esz);
    if (rc != ZARC_OK) {
        fclose(f);
        return rc;
    }
    rewind(f);
    if (fseek(f, (long)ZARC_HEADER_SIZE, SEEK_SET) != 0) {
        fclose(f);
        return ZARC_E_IO;
    }

    uint64_t su, sc;
    rc = parse_headers(f, nentries, limits_in, out_arr, &su, &sc,
                       errbuf, esz);
    if (rc != ZARC_OK) {
        fclose(f);
        return rc;
    }
    *out_f = f;
    *out_n = nentries;
    return ZARC_OK;
}

/* ------------------------------------------------------------------ */
/* unpack                                                             */
/* ------------------------------------------------------------------ */

int zarc_unpack(const char *archive_path, const char *dest_dir,
                const zarc_limits_t *limits_in,
                char *errbuf, size_t esz)
{
    if (!archive_path || !dest_dir)
        return ZARC_E_USAGE;

    FILE *f;
    zarc_limits_t lim;
    zdec_entry_t *arr;
    uint32_t n;
    int rc = open_and_parse(archive_path, limits_in, &f, &lim, &arr, &n,
                            errbuf, esz);
    if (rc != ZARC_OK)
        return rc;

    zc_created_t created;
    memset(&created, 0, sizeof(created));

    rc = zc_mkdir_p(dest_dir, 0755);
    if (rc != ZARC_OK) {
        zc_seterr(errbuf, esz, "cannot create destination directory");
        goto cleanup;
    }

    for (uint32_t i = 0; i < n; i++) {
        char full[ZARC_DEFAULT_MAX_PATH_LEN * 2u];
        rc = zc_join_path(full, sizeof(full), dest_dir, arr[i].path,
                          arr[i].path_len);
        if (rc != ZARC_OK) {
            zc_seterr(errbuf, esz, "path too long: '%s'", arr[i].path);
            goto rollback;
        }

        if (arr[i].type == ZARC_TYPE_DIR) {
            rc = zc_mkdir_p(full, arr[i].mode ? arr[i].mode : 0755);
            if (rc != ZARC_OK) {
                zc_seterr(errbuf, esz, "mkdir failed: %s", full);
                goto rollback;
            }
            rc = zc_created_add(&created, full, 1);
            if (rc != ZARC_OK)
                goto rollback;
            continue;
        }

        /* Ensure parent directory exists even if no explicit dir entry. */
        char *slash = strrchr(full, '/');
        if (slash) {
            *slash = 0;
            rc = zc_mkdir_p(full, 0755);
            *slash = '/';
            if (rc != ZARC_OK) {
                zc_seterr(errbuf, esz, "mkdir failed: %s", full);
                goto rollback;
            }
        }

        char tmp[ZARC_DEFAULT_MAX_PATH_LEN * 2u + 8];
        if (zc_snprintf(tmp, sizeof(tmp), "%s.zarc-tmp-%d", full,
                        (int)getpid()) != ZARC_OK) {
            rc = ZARC_E_LIMIT;
            goto rollback;
        }
        FILE *out = fopen(tmp, "wb");
        if (!out) {
            zc_seterr(errbuf, esz, "cannot create '%s': %s", tmp,
                      strerror(errno));
            rc = ZARC_E_IO;
            goto rollback;
        }

        zc_file_sink_t sink;
        zc_file_sink_init(&sink, out, arr[i].size);
        zc_sink_t s = { &sink, zc_file_sink_write };
        rc = decode_one_entry(f, &arr[i], &s, errbuf, esz);
        if (fclose(out) != 0 && rc == ZARC_OK) {
            zc_seterr(errbuf, esz, "write failed: %s", tmp);
            rc = ZARC_E_IO;
        }
        if (rc != ZARC_OK) {
            (void)unlink(tmp);
            goto rollback;
        }
        if (zc_sink_written(&s) != arr[i].size ||
            zc_sink_crc(&s) != arr[i].dcrc) {
            zc_seterr(errbuf, esz, "internal size/crc invariant failed");
            (void)unlink(tmp);
            rc = ZARC_E_INTERNAL;
            goto rollback;
        }
        if (chmod(tmp, (mode_t)(arr[i].mode ? arr[i].mode : 0644)) != 0) {
            zc_seterr(errbuf, esz, "chmod failed: %s", tmp);
            (void)unlink(tmp);
            rc = ZARC_E_IO;
            goto rollback;
        }
        if (rename(tmp, full) != 0) {
            zc_seterr(errbuf, esz, "rename failed: %s", full);
            (void)unlink(tmp);
            rc = ZARC_E_IO;
            goto rollback;
        }
        rc = zc_created_add(&created, full, 0);
        if (rc != ZARC_OK)
            goto rollback;
    }
    goto cleanup;

rollback:
    zc_created_rollback(&created);
cleanup:
    fclose(f);
    free_entries(arr, n);
    return rc;
}

/* ------------------------------------------------------------------ */
/* list                                                               */
/* ------------------------------------------------------------------ */

int zarc_list_archive(const char *archive_path, FILE *out,
                      char *errbuf, size_t esz)
{
    FILE *f;
    zarc_limits_t lim;
    zdec_entry_t *arr;
    uint32_t n;
    int rc = open_and_parse(archive_path, NULL, &f, &lim, &arr, &n,
                            errbuf, esz);
    if (rc != ZARC_OK)
        return rc;

    for (uint32_t i = 0; i < n; i++) {
        const char *kind = arr[i].type == ZARC_TYPE_DIR ? "dir " : "file";
        if (fprintf(out, "%s\t%10llu\t%10llu\t%s\n", kind,
                    (unsigned long long)arr[i].size,
                    (unsigned long long)arr[i].csize,
                    arr[i].path) < 0) {
            rc = ZARC_E_IO;
            break;
        }
    }
    fclose(f);
    free_entries(arr, n);
    return rc;
}

/* ------------------------------------------------------------------ */
/* test                                                               */
/* ------------------------------------------------------------------ */

int zarc_test_archive(const char *archive_path,
                      const zarc_limits_t *limits_in,
                      char *errbuf, size_t esz)
{
    FILE *f;
    zarc_limits_t lim;
    zdec_entry_t *arr;
    uint32_t n;
    int rc = open_and_parse(archive_path, limits_in, &f, &lim, &arr, &n,
                            errbuf, esz);
    if (rc != ZARC_OK)
        return rc;

    for (uint32_t i = 0; i < n; i++) {
        if (arr[i].type == ZARC_TYPE_DIR)
            continue;
        zc_count_sink_t sink;
        zc_count_sink_init(&sink, arr[i].size);
        zc_sink_t s = { &sink, zc_count_sink_write };
        rc = decode_one_entry(f, &arr[i], &s, errbuf, esz);
        if (rc != ZARC_OK)
            break;
        if (zc_sink_written(&s) != arr[i].size ||
            zc_sink_crc(&s) != arr[i].dcrc) {
            zc_seterr(errbuf, esz, "invariant failed on entry #%u", i);
            rc = ZARC_E_INTERNAL;
            break;
        }
    }
    fclose(f);
    free_entries(arr, n);
    return rc;
}
