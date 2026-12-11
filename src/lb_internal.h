/* Internal helpers shared by the implementation files. */
#ifndef LB_INTERNAL_H
#define LB_INTERNAL_H

#include "lb.h"

#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#if defined(_WIN32)
#error "linebook currently targets POSIX systems"
#endif

static inline uint16_t rd16(const uint8_t *p)
{
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}
static inline uint32_t rd32(const uint8_t *p)
{
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
static inline uint64_t rd64(const uint8_t *p)
{
    return (uint64_t)rd32(p) | ((uint64_t)rd32(p + 4) << 32);
}
static inline int32_t rdi32(const uint8_t *p)
{
    return (int32_t)rd32(p);
}
static inline int64_t rdi64(const uint8_t *p)
{
    return (int64_t)rd64(p);
}
static inline void wr16(uint8_t *p, uint16_t v)
{
    p[0] = (uint8_t)v;
    p[1] = (uint8_t)(v >> 8);
}
static inline void wr32(uint8_t *p, uint32_t v)
{
    p[0] = (uint8_t)v;
    p[1] = (uint8_t)(v >> 8);
    p[2] = (uint8_t)(v >> 16);
    p[3] = (uint8_t)(v >> 24);
}
static inline void wr64(uint8_t *p, uint64_t v)
{
    wr32(p, (uint32_t)v);
    wr32(p + 4, (uint32_t)(v >> 32));
}

/* Read exactly len bytes at off; returns bytes read (short only at EOF). */
static inline ssize_t lb_pread_full(int fd, void *buf, size_t len, uint64_t off)
{
    size_t done = 0;
    while (done < len) {
        ssize_t n = pread(fd, (uint8_t *)buf + done, len - done,
                          (off_t)(off + done));
        if (n < 0) {
            if (errno == EINTR)
                continue;
            return -1;
        }
        if (n == 0)
            break;
        done += (size_t)n;
    }
    return (ssize_t)done;
}

static inline int lb_pwrite_full(int fd, const void *buf, size_t len, uint64_t off)
{
    size_t done = 0;
    while (done < len) {
        ssize_t n = pwrite(fd, (const uint8_t *)buf + done, len - done,
                           (off_t)(off + done));
        if (n < 0) {
            if (errno == EINTR)
                continue;
            return -1;
        }
        done += (size_t)n;
    }
    return 0;
}

/* Portable buffered writer for archive output. */
typedef struct {
    int      fd;
    uint8_t *buf;
    size_t   cap;
    size_t   len;
    uint64_t off;
    int      err;
} lb_wbuf;

void lb_wbuf_init(lb_wbuf *w, int fd, uint8_t *buf, size_t cap);
int  lb_wbuf_flush(lb_wbuf *w);
int  lb_wbuf_write(lb_wbuf *w, const void *data, size_t len);
int  lb_wbuf_align(lb_wbuf *w); /* pad to 4096 with zeros */
uint64_t lb_wbuf_tell(const lb_wbuf *w);

/* Archive codecs (format.c). */
void lb_archive_encode_header(uint8_t *hdr, const lb_archive_header *h);
int  lb_archive_decode_header(const uint8_t *hdr, lb_archive_header *h,
                              lb_diag_list *diags);
void lb_footer_encode(uint8_t *out, const lb_archive_header *h,
                      uint64_t index_hash, uint64_t damage_hash);
int  lb_footer_decode(const uint8_t *in, lb_archive_header *h,
                      uint64_t *index_hash, uint64_t *damage_hash,
                      lb_diag_list *diags);
void lb_archive_encode_record(uint8_t *p, const lb_record *r);
int  lb_archive_decode_record(const uint8_t *p, lb_record *r);

/* Deterministic PRNG for sampling. */
static inline uint64_t lb_splitmix64(uint64_t *s)
{
    uint64_t z = (*s += 0x9E3779B97F4A7C15ull);
    z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ull;
    z = (z ^ (z >> 27)) * 0x94D049BB133111EBull;
    return z ^ (z >> 31);
}

#endif
