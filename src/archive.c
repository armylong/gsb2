/*
 * archive.c - ZARC container pack/unpack/list/test implementation.
 */
#include "zarc.h"
#include "util.h"
#include "fs.h"
#include "bitio.h"
#include "codec.h"

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

/* ------------------------------------------------------------------ */
/* small helpers                                                      */
/* ------------------------------------------------------------------ */

static int checked_add(uint64_t a, uint64_t b, uint64_t *out,
                       char *errbuf, size_t esz, const char *what)
{
    if (zc_add_u64(a, b, out) != ZARC_OK) {
        zc_seterr(errbuf, esz, "%s overflows 64-bit range", what);
        return ZARC_E_LIMIT;
    }
    return ZARC_OK;
}

static int write_u16(FILE *f, uint16_t v, uint32_t *crc)
{
    uint8_t b[2];
    zc_put_u16(b, v);
    if (crc) *crc = zc_crc32_update(*crc, b, 2);
    return zc_write_full(f, b, 2);
}
static int write_u32(FILE *f, uint32_t v, uint32_t *crc)
{
    uint8_t b[4];
    zc_put_u32(b, v);
    if (crc) *crc = zc_crc32_update(*crc, b, 4);
    return zc_write_full(f, b, 4);
}
static int write_u64(FILE *f, uint64_t v, uint32_t *crc)
{
    uint8_t b[8];
    zc_put_u64(b, v);
    if (crc) *crc = zc_crc32_update(*crc, b, 8);
    return zc_write_full(f, b, 8);
}
static int write_bytes(FILE *f, const void *p, size_t n, uint32_t *crc)
{
    if (crc) *crc = zc_crc32_update(*crc, (const uint8_t *)p, n);
    return zc_write_full(f, p, n);
}

/* ------------------------------------------------------------------ */
/* pack                                                               */
/* ------------------------------------------------------------------ */

int zarc_pack(const char *src_dir, const char *archive_path, int level,
              char *errbuf, size_t esz)
{
    if (!src_dir || !archive_path)
        return ZARC_E_USAGE;
    if (level < 0 || level > 9)
        level = 6;

    zentry_list_t list;
    memset(&list, 0, sizeof(list));
    int rc = zc_fs_collect(src_dir, &list, ZARC_DEFAULT_MAX_ENTRIES,
                           errbuf, esz);
    if (rc != ZARC_OK)
        return rc;

    /* Sort: directories first (preorder), then files; both by path. */
    for (size_t i = 1; i < list.count; i++) {
        zentry_t key = list.items[i];
        size_t j = i;
        while (j > 0) {
            const zentry_t *cur = &list.items[j - 1];
            int cur_rank = (cur->type == ZARC_TYPE_DIR) ? 0 : 1;
            int key_rank = (key.type == ZARC_TYPE_DIR) ? 0 : 1;
            if (cur_rank < key_rank ||
                (cur_rank == key_rank && strcmp(cur->path, key.path) <= 0))
                break;
            list.items[j] = list.items[j - 1];
            j--;
        }
        list.items[j] = key;
    }

    char tmp_path[ZARC_DEFAULT_MAX_PATH_LEN * 2u];
    if (zc_snprintf(tmp_path, sizeof(tmp_path), "%s.tmp-%d",
                    archive_path, (int)getpid()) != ZARC_OK) {
        zc_fs_list_free(&list);
        zc_seterr(errbuf, esz, "archive path too long");
        return ZARC_E_LIMIT;
    }

    /* Open read+write: the full-file CRC is computed by re-reading the
     * payload before the header is rewritten, so a write-only stream
     * would fail on platforms that reject reads from "wb". */
    FILE *af = fopen(tmp_path, "w+b");
    if (!af) {
        zc_seterr(errbuf, esz, "cannot create '%s': %s", tmp_path,
                  strerror(errno));
        zc_fs_list_free(&list);
        return ZARC_E_IO;
    }

    uint32_t body_crc = zc_crc32_begin();
    uint64_t total_uncomp = 0, total_comp = 0;
    rc = ZARC_OK;

    /* Reserve the header; rewritten with real values at the end. */
    uint8_t placeholder[ZARC_HEADER_SIZE];
    memset(placeholder, 0, sizeof(placeholder));
    if ((rc = zc_write_full(af, placeholder, sizeof(placeholder)))
            != ZARC_OK)
        goto fail;

    uint8_t *iobuf = (uint8_t *)malloc(ZC_BLOCK_SIZE);
    if (!iobuf) { rc = ZARC_E_MEMORY; goto fail; }

    for (size_t ei = 0; ei < list.count && rc == ZARC_OK; ei++) {
        const zentry_t *e = &list.items[ei];
        if (e->path_len == 0 || e->path_len > UINT16_MAX) {
            zc_seterr(errbuf, esz, "path length out of range: %s", e->path);
            rc = ZARC_E_PATH;
            break;
        }

        uint64_t csize = 0;
        uint32_t dcrc = 0;
        FILE *payload = NULL;     /* compressed payload staging file */

        if (e->type == ZARC_TYPE_FILE) {
            char src_path[ZARC_DEFAULT_MAX_PATH_LEN * 2u];
            if (zc_join_path(src_path, sizeof(src_path), src_dir,
                             (const uint8_t *)e->path, e->path_len)
                    != ZARC_OK) {
                rc = ZARC_E_LIMIT;
                break;
            }
            FILE *in = fopen(src_path, "rb");
            if (!in) {
                zc_seterr(errbuf, esz, "cannot open '%s': %s", src_path,
                          strerror(errno));
                rc = ZARC_E_IO;
                break;
            }

            /* Stage the compressed payload separately so the on-disk entry
             * layout stays header -> path -> payload. */
            payload = tmpfile();
            if (!payload) {
                fclose(in);
                rc = ZARC_E_IO;
                break;
            }
            zwriter_t zw;
            zc_writer_init(&zw, payload);
            rc = zc_compress_stream(in, e->size, &zw, level, &dcrc, &csize,
                                    errbuf, esz);
            fclose(in);
            if (rc != ZARC_OK) {
                fclose(payload);
                break;
            }
        }

        /* Entry header + path bytes (all covered by body_crc). */
        uint8_t type = e->type;
        if ((rc = write_bytes(af, &type, 1, &body_crc)) != ZARC_OK ||
            (rc = write_u16(af, (uint16_t)e->path_len, &body_crc)) != ZARC_OK ||
            (rc = write_u16(af, e->mode, &body_crc)) != ZARC_OK ||
            (rc = write_u64(af, e->size, &body_crc)) != ZARC_OK ||
            (rc = write_u64(af, csize, &body_crc)) != ZARC_OK ||
            (rc = write_u32(af, dcrc, &body_crc)) != ZARC_OK ||
            (rc = write_bytes(af, e->path, e->path_len, &body_crc))
                != ZARC_OK) {
            if (payload) fclose(payload);
            break;
        }

        /* Append the staged compressed payload and fold it into body_crc. */
        if (payload) {
            rewind(payload);
            uint64_t left = csize;
            while (left > 0) {
                size_t want = left > ZC_BLOCK_SIZE ? ZC_BLOCK_SIZE
                                                   : (size_t)left;
                size_t got = fread(iobuf, 1, want, payload);
                if (got == 0) {
                    rc = ferror(payload) ? ZARC_E_IO : ZARC_E_TRUNCATED;
                    break;
                }
                if ((rc = write_bytes(af, iobuf, got, &body_crc))
                        != ZARC_OK)
                    break;
                left -= got;
            }
            fclose(payload);
            if (rc != ZARC_OK)
                break;
        }

        if (checked_add(total_uncomp, e->size, &total_uncomp,
                        errbuf, esz, "total size") != ZARC_OK ||
            checked_add(total_comp, csize, &total_comp,
                        errbuf, esz, "total compressed size") != ZARC_OK) {
            rc = ZARC_E_LIMIT;
            break;
        }
    }
    free(iobuf);

    if (rc == ZARC_OK) {
        /* Footer: total sizes + body CRC. */
        if ((rc = write_u64(af, total_uncomp, NULL)) != ZARC_OK ||
            (rc = write_u64(af, total_comp, NULL)) != ZARC_OK ||
            (rc = write_u32(af, body_crc, NULL)) != ZARC_OK)
            goto fail;
        long pre_crc_pos = ftell(af);
        if (pre_crc_pos < 0) { rc = ZARC_E_IO; goto fail; }

        /* The final header is fully determined now (the archive ends four
         * bytes later with the file CRC).  Write it first so the checksum
         * is computed over the exact bytes that will remain on disk. */
        uint8_t hdr[ZARC_HEADER_SIZE];
        memset(hdr, 0, sizeof(hdr));
        memcpy(hdr, ZARC_MAGIC, ZARC_MAGIC_LEN);
        zc_put_u32(hdr + 8, 0u);
        zc_put_u32(hdr + 12, ZARC_FMT_VERSION);
        zc_put_u64(hdr + 16, (uint64_t)pre_crc_pos + 4u);
        zc_put_u32(hdr + 24, (uint32_t)list.count);
        if (fseek(af, 0, SEEK_SET) != 0 ||
            (rc = zc_write_full(af, hdr, sizeof(hdr))) != ZARC_OK)
            goto fail;

        /* Full-file CRC covers the final header and everything through
         * the body CRC, i.e. bytes [0, pre_crc_pos). */
        if (fseek(af, 0, SEEK_SET) != 0) { rc = ZARC_E_IO; goto fail; }
        uint32_t file_crc = zc_crc32_begin();
        uint8_t chunk[8192];
        long cover = pre_crc_pos;
        while (cover > 0) {
            size_t want = cover > (long)sizeof(chunk) ? sizeof(chunk)
                                                      : (size_t)cover;
            size_t got = fread(chunk, 1, want, af);
            if (got == 0) { rc = ZARC_E_IO; goto fail; }
            file_crc = zc_crc32_update(file_crc, chunk, got);
            cover -= (long)got;
        }
        if (fseek(af, pre_crc_pos, SEEK_SET) != 0 ||
            (rc = write_u32(af, file_crc, NULL)) != ZARC_OK)
            goto fail;
    }

fail:
    if (af)
        fclose(af);
    zc_fs_list_free(&list);
    if (rc != ZARC_OK) {
        (void)unlink(tmp_path);
        return rc;
    }
    if (rename(tmp_path, archive_path) != 0) {
        zc_seterr(errbuf, esz, "cannot rename to '%s': %s", archive_path,
                  strerror(errno));
        (void)unlink(tmp_path);
        return ZARC_E_IO;
    }
    return ZARC_OK;
}
