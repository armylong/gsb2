/* write.c — segment/block emitter and round-trip verification. */
#include "tape_internal.h"
#include <errno.h>
#include <stdio.h>

/* Growable byte buffer. */
typedef struct {
    uint8_t *data;
    size_t len, cap;
} Buf;

static int buf_reserve(Buf *b, size_t extra)
{
    if (b->len + extra <= b->cap)
        return 1;
    size_t ncap = b->cap ? b->cap : 64;
    while (ncap < b->len + extra) {
        if (ncap > SIZE_MAX / 2)
            return 0;
        ncap *= 2;
    }
    uint8_t *np = realloc(b->data, ncap);
    if (!np)
        return 0;
    b->data = np;
    b->cap = ncap;
    return 1;
}

static int buf_put(Buf *b, const void *p, size_t n)
{
    if (!buf_reserve(b, n))
        return 0;
    memcpy(b->data + b->len, p, n);
    b->len += n;
    return 1;
}

typedef struct {
    uint32_t body_off; /* offset of body within payload (pre-preamble)  */
    uint32_t digits_off;
    uint32_t digits_len;
    uint32_t pad_len;
    uint32_t flags;
} WSerial;

struct WSeg {
    uint8_t rev, density;
    uint16_t flags;
    char source[64];
    char note[128];
    Buf payload; /* blocks only; preamble prepended in end_segment */
    WSerial *serials;
    uint32_t serial_n, serial_cap;
    uint32_t block_count, ann_count;
    uint64_t seq;
    int open;
};

struct TapeWriter {
    Buf out;
    struct WSeg cur;
    TapeWriteOptions opts;
    uint64_t seq;
    TapeStatus last;
};

TapeWriter *tape_writer_new(const TapeWriteOptions *opts)
{
    TapeWriter *w = calloc(1, sizeof *w);
    if (!w)
        return NULL;
    if (opts)
        w->opts = *opts;
    else {
        w->opts.strict_generations = 0;
        w->opts.emit_measured_ranges = 1;
    }
    return w;
}

void tape_writer_free(TapeWriter *w)
{
    if (!w)
        return;
    free(w->out.data);
    free(w->cur.payload.data);
    free(w->cur.serials);
    free(w);
}

TapeStatus tape_writer_begin_segment(TapeWriter *w, uint8_t rev, uint8_t density,
                                     const char *source, uint32_t flags,
                                     const char *note)
{
    if (!w)
        return TAPE_ERR_ARG;
    if (w->cur.open)
        return TAPE_ERR_FORMAT;
    if (!tape_rev_rule(rev))
        return TAPE_ERR_ARG;
    if (density != TAPE_DENSITY_COARSE && density != TAPE_DENSITY_FINE)
        return TAPE_ERR_ARG;
    free(w->cur.serials);
    memset(&w->cur, 0, sizeof w->cur);
    w->cur.rev = rev;
    w->cur.density = density;
    w->cur.flags = (uint16_t)(flags & SEG_FLAG_KNOWN);
    w->cur.seq = w->seq++;
    w->cur.open = 1;
    if (source)
        snprintf(w->cur.source, sizeof w->cur.source, "%s", source);
    if (note)
        snprintf(w->cur.note, sizeof w->cur.note, "%s", note);
    return TAPE_OK;
}

static int put_block_header(Buf *b, uint8_t tag, uint8_t flags, uint32_t body)
{
    uint8_t h[TAPE_BLOCK_HEADER_LEN];
    memset(h, 0, sizeof h);
    h[0] = tag;
    h[1] = flags;
    wr_u16(h + 2, 0);
    wr_u32(h + 4, body);
    return buf_put(b, h, sizeof h);
}


TapeStatus tape_writer_serial(TapeWriter *w, const char *serial,
                              const char *checkmarks)
{
    if (!w || !serial)
        return TAPE_ERR_ARG;
    if (!w->cur.open)
        return TAPE_ERR_FORMAT;
    uint32_t dlen = (uint32_t)strlen(serial);
    if (dlen == 0 || dlen > 15)
        return TAPE_ERR_ARG;
    for (uint32_t i = 0; i < dlen; i++)
        if (serial[i] < '0' || serial[i] > '9')
            return TAPE_ERR_ARG;
    char why[128];
    int flag = tape_rev_check_serial(w->cur.rev, serial, dlen, 0, why,
                                     sizeof why);
    uint16_t sflags = 0;
    if (flag) {
        if (w->opts.strict_generations && (flag & TAPE_SERIAL_CHECK_FAIL))
            return TAPE_ERR_FORMAT;
        sflags |= (uint16_t)flag;
    }
    const char *ck = checkmarks ? checkmarks : "";
    uint32_t clen = (uint32_t)strlen(ck);
    if (clen > 15)
        clen = 15;
    uint32_t body_len = TAPE_SERIAL_BODY_FIXED + dlen + clen;
    if (!put_block_header(&w->cur.payload, 'S', 0, body_len))
        return TAPE_ERR_NO_MEMORY;
    if (!buf_reserve(&w->cur.payload, body_len))
        return TAPE_ERR_NO_MEMORY;
    uint32_t body_off = (uint32_t)w->cur.payload.len;
    uint8_t *body = w->cur.payload.data + body_off;
    memset(body, 0, body_len);
    body[0] = (uint8_t)dlen;
    wr_u16(body + 2, sflags);
    /* bit range filled in by end_segment once absolute placement is known */
    wr_u32(body + 20, clen);
    wr_u32(body + 24, 0);
    memcpy(body + TAPE_SERIAL_BODY_FIXED, serial, dlen);
    memcpy(body + TAPE_SERIAL_BODY_FIXED + dlen, ck, clen);
    w->cur.payload.len += body_len;
    if (w->cur.serial_n == w->cur.serial_cap) {
        uint32_t nc = w->cur.serial_cap ? w->cur.serial_cap * 2 : 8;
        WSerial *ns = realloc(w->cur.serials, nc * sizeof *ns);
        if (!ns)
            return TAPE_ERR_NO_MEMORY;
        w->cur.serials = ns;
        w->cur.serial_cap = nc;
    }
    WSerial *ws = &w->cur.serials[w->cur.serial_n++];
    ws->body_off = body_off;
    ws->digits_off = TAPE_SERIAL_BODY_FIXED;
    ws->digits_len = dlen;
    ws->pad_len = 0;
    ws->flags = sflags;
    w->cur.block_count++;
    return TAPE_OK;
}

TapeStatus tape_writer_annotation(TapeWriter *w, const char *text,
                                  uint32_t text_len, int opaque)
{
    if (!w || (!text && text_len))
        return TAPE_ERR_ARG;
    if (!w->cur.open)
        return TAPE_ERR_FORMAT;
    uint32_t body_len = 4u + text_len;
    if (!put_block_header(&w->cur.payload, 'A', 0, body_len))
        return TAPE_ERR_NO_MEMORY;
    if (!buf_reserve(&w->cur.payload, body_len))
        return TAPE_ERR_NO_MEMORY;
    uint8_t *body = w->cur.payload.data + w->cur.payload.len;
    memset(body, 0, 4);
    body[0] = opaque ? 1u : 0u;
    if (text_len)
        memcpy(body + 4, text, text_len);
    w->cur.payload.len += body_len;
    w->cur.ann_count++;
    w->cur.block_count++;
    return TAPE_OK;
}

/* Replay a raw block exactly as read (used by round-trip and the fixed
 * archive).  `body` is the declared body.  This bypasses validation so a
 * damaged-but-present block survives a round-trip unchanged. */
TapeStatus tape_writer_raw_block(TapeWriter *w, uint8_t tag, uint32_t body_len,
                                 const uint8_t *body)
{
    if (!w || (!body && body_len) )
        return TAPE_ERR_ARG;
    if (!w->cur.open)
        return TAPE_ERR_FORMAT;
    if (!put_block_header(&w->cur.payload, tag, 0, body_len))
        return TAPE_ERR_NO_MEMORY;
    if (!buf_put(&w->cur.payload, body, body_len))
        return TAPE_ERR_NO_MEMORY;
    if (tag == 'S') {
        if (w->cur.serial_n == w->cur.serial_cap) {
            uint32_t nc = w->cur.serial_cap ? w->cur.serial_cap * 2 : 8;
            WSerial *ns = realloc(w->cur.serials, nc * sizeof *ns);
            if (!ns)
                return TAPE_ERR_NO_MEMORY;
            w->cur.serials = ns;
            w->cur.serial_cap = nc;
        }
        uint32_t dlen = body_len >= TAPE_SERIAL_BODY_FIXED ? body[0] : 0;
        WSerial *ws = &w->cur.serials[w->cur.serial_n++];
        ws->body_off = (uint32_t)(w->cur.payload.len - body_len);
        ws->digits_off = TAPE_SERIAL_BODY_FIXED;
        ws->digits_len = dlen;
        ws->pad_len = body_len >= TAPE_SERIAL_BODY_FIXED ? rd_u32(body + 24) : 0;
        ws->flags = body_len >= 4 ? rd_u16(body + 2) : 0;
        w->cur.block_count++;
    } else {
        w->cur.ann_count++;
        w->cur.block_count++;
    }
    return TAPE_OK;
}

TapeStatus tape_writer_end_segment(TapeWriter *w)
{
    if (!w || !w->cur.open)
        return TAPE_ERR_FORMAT;
    uint16_t src_len = (uint16_t)strlen(w->cur.source);
    uint16_t note_len = (uint16_t)strlen(w->cur.note);
    uint64_t preamble = 4u + src_len + note_len;
    if (!buf_reserve(&w->cur.payload, (size_t)preamble))
        return TAPE_ERR_NO_MEMORY;
    memmove(w->cur.payload.data + preamble, w->cur.payload.data,
            w->cur.payload.len);
    uint8_t ph[4];
    wr_u16(ph, src_len);
    wr_u16(ph + 2, note_len);
    memcpy(w->cur.payload.data, ph, 4);
    memcpy(w->cur.payload.data + 4, w->cur.source, src_len);
    memcpy(w->cur.payload.data + 4 + src_len, w->cur.note, note_len);
    w->cur.payload.len += preamble;

    uint64_t seg_file_off = TAPE_SEG_HEADER_LEN + w->out.len;
    uint64_t bp = tape_density_bits_per_byte(w->cur.density);
    for (uint32_t i = 0; i < w->cur.serial_n; i++) {
        WSerial *ws = &w->cur.serials[i];
        uint32_t body_off = (uint32_t)(ws->body_off + preamble);
        /* digits begin after the block header + fixed body part */
        uint64_t digits_abs_byte = seg_file_off + preamble + ws->body_off +
                                   TAPE_BLOCK_HEADER_LEN + ws->digits_off;
        /* body_off is relative to payload *before* preamble; adjust below */
        (void)body_off;
        uint64_t start_bit = digits_abs_byte * bp;
        uint64_t end_bit = start_bit + (uint64_t)ws->digits_len * bp;
        if (ws->pad_len && w->cur.density == TAPE_DENSITY_FINE)
            start_bit -= (uint64_t)ws->pad_len * bp;
        uint8_t *b = w->cur.payload.data + preamble + ws->body_off;
        wr_u64(b + 4, start_bit);
        wr_u64(b + 12, end_bit);
        b[0] = (uint8_t)ws->digits_len;
    }

    uint8_t hdr[TAPE_SEG_HEADER_LEN];
    memset(hdr, 0, sizeof hdr);
    wr_u32(hdr, TAPE_MAGIC);
    wr_u16(hdr + 4, TAPE_VERSION);
    hdr[6] = w->cur.rev;
    hdr[7] = w->cur.density;
    wr_u16(hdr + 8, w->cur.flags);
    wr_u16(hdr + 10, TAPE_SEG_HEADER_LEN);
    wr_u32(hdr + 12, w->cur.serial_n);
    wr_u32(hdr + 16, w->cur.block_count);
    wr_u32(hdr + 20, w->cur.ann_count);
    wr_u32(hdr + 24, (uint32_t)w->cur.payload.len);
    wr_u16(hdr + 28, src_len);
    wr_u16(hdr + 30, note_len);
    wr_u64(hdr + 32, w->cur.seq);
    wr_u64(hdr + 40, preamble);
    wr_u32(hdr + 48, tape_crc32(hdr, 48));
    wr_u32(hdr + 52, tape_crc32(w->cur.payload.data, w->cur.payload.len));
    if (!buf_put(&w->out, hdr, sizeof hdr))
        return TAPE_ERR_NO_MEMORY;
    if (!buf_put(&w->out, w->cur.payload.data, w->cur.payload.len))
        return TAPE_ERR_NO_MEMORY;
    w->cur.open = 0;
    return TAPE_OK;
}

TapeStatus tape_writer_finish(TapeWriter *w, const uint8_t **mem, size_t *len)
{
    if (!w || !mem || !len)
        return TAPE_ERR_ARG;
    if (w->cur.open)
        return TAPE_ERR_FORMAT;
    *mem = w->out.data;
    *len = w->out.len;
    return TAPE_OK;
}

TapeStatus tape_writer_write_file(TapeWriter *w, const char *path)
{
    if (!w || !path)
        return TAPE_ERR_ARG;
    if (w->cur.open)
        return TAPE_ERR_FORMAT;
    FILE *fp = fopen(path, "wb");
    if (!fp)
        return TAPE_ERR_IO;
    if (w->out.len && fwrite(w->out.data, 1, w->out.len, fp) != w->out.len) {
        fclose(fp);
        return TAPE_ERR_IO;
    }
    if (fclose(fp) != 0)
        return TAPE_ERR_IO;
    return TAPE_OK;
}

/* ---- round-trip ------------------------------------------------------- */
/* Writes every decoded segment back out, replaying stored raw block bodies
 * (including opaque annotations and blocks that carry damaged content),
 * then compares the byte stream with the source. */
TapeStatus tape_roundtrip(const char *path, const TapeWriteOptions *opts,
                          TapeRoundTripReport *report)
{
    if (!path || !report)
        return TAPE_ERR_ARG;
    memset(report, 0, sizeof *report);
    TapeReadOptions ro;
    memset(&ro, 0, sizeof ro);
    TapeArchive *arch = NULL;
    TapeStatus st = tape_load_file(path, &ro, &arch);
    if (st != TAPE_OK && st != TAPE_ERR_FORMAT && st != TAPE_ERR_DAMAGED &&
        st != TAPE_ERR_TRUNCATED)
        return st;
    if (!arch)
        return TAPE_ERR_IO;

    TapeWriter *w = tape_writer_new(opts);
    if (!w) {
        tape_free(arch);
        return TAPE_ERR_NO_MEMORY;
    }
    int wrote_ok = 1;
    for (uint32_t i = 0; i < arch->seg_count && wrote_ok; i++) {
        StoredSegment *sg = &arch->segs[i];
        TapeSegment *d = &sg->desc;
        st = tape_writer_begin_segment(w, d->rev, d->density, d->source,
                                       d->flags & SEG_FLAG_KNOWN, d->note);
        if (st != TAPE_OK) {
            wrote_ok = 0;
            break;
        }
        for (uint32_t j = 0; j < sg->block_n; j++) {
            BlockRef *b = &sg->blocks[j];
            st = tape_writer_raw_block(w, b->tag, b->body_len, b->body);
            if (st != TAPE_OK) {
                wrote_ok = 0;
                break;
            }
            if (b->tag == 'S')
                report->serials_written++;
            else {
                report->annotations_written++;
                if (b->body_len >= 4 && b->body[0] != 0)
                    report->opaque_annotations++;
            }
        }
        if (!wrote_ok)
            break;
        st = tape_writer_end_segment(w);
        if (st != TAPE_OK) {
            wrote_ok = 0;
            break;
        }
    }
    if (!wrote_ok) {
        tape_writer_free(w);
        tape_free(arch);
        return st;
    }
    const uint8_t *mem = NULL;
    size_t len = 0;
    tape_writer_finish(w, &mem, &len);
    FILE *fp = fopen(path, "rb");
    if (!fp) {
        tape_writer_free(w);
        tape_free(arch);
        return TAPE_ERR_IO;
    }
    fseeko(fp, 0, SEEK_END);
    off_t sz = ftello(fp);
    uint8_t *src = malloc((size_t)(sz > 0 ? sz : 1));
    if (!src) {
        fclose(fp);
        tape_writer_free(w);
        tape_free(arch);
        return TAPE_ERR_NO_MEMORY;
    }
    fseeko(fp, 0, SEEK_SET);
    size_t rd = fread(src, 1, (size_t)sz, fp);
    fclose(fp);
    uint64_t n = (uint64_t)rd;
    uint64_t m = len;
    uint64_t limit = n < m ? n : m;
    uint64_t diff_at = limit;
    for (uint64_t i = 0; i < limit; i++) {
        if (src[i] != mem[i]) {
            diff_at = i;
            break;
        }
    }
    report->mismatches = (diff_at < limit || n != m) ? 1 : 0;
    report->byte_identical = (n == m && diff_at == limit) ? 1 : 0;
    free(src);
    tape_writer_free(w);
    tape_free(arch);
    return TAPE_OK;
}
