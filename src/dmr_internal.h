/* Internal helpers shared by dmr sources. Not part of the public API. */
#ifndef DMR_INTERNAL_H
#define DMR_INTERNAL_H

#include "dmr/dmr.h"

#include <stdarg.h>
#include <stdio.h>

uint16_t dmr_le16(const uint8_t *p);
uint32_t dmr_le32(const uint8_t *p);
uint64_t dmr_le64(const uint8_t *p);
void     dmr_put_le16(uint8_t *p, uint16_t v);
void     dmr_put_le32(uint8_t *p, uint32_t v);
void     dmr_put_le64(uint8_t *p, uint64_t v);

/* Bounded string helpers. Wire strings are u16 length + UTF-8 bytes. */
int dmr_put_str16(uint8_t *p, size_t cap, size_t *off, const char *s,
                  size_t max_bytes);
int dmr_get_str16(const uint8_t *p, size_t end, size_t *off,
                  char *out, size_t out_cap);

/* Decimal wire: i64 mantissa LE + int8 exponent. */
int dmr_put_decimal(uint8_t *p, size_t cap, size_t *off, dmr_decimal_t d);
int dmr_get_decimal(const uint8_t *p, size_t end, size_t *off,
                    dmr_decimal_t *out);

void dmr_diag_set(dmr_diagnostic_t *d, int code, uint64_t offset,
                  uint64_t resume_offset, uint32_t segment,
                  uint16_t frame_type, const char *source,
                  const char *fmt, ...)
    __attribute__((format(printf, 8, 9)));

/* Buffered byte reader over a dmr_byte_source. */
typedef struct {
    dmr_byte_source_t src;
    uint8_t  buf[DMR_READ_BUF_SIZE];
    size_t   len;   /* valid bytes in buf */
    size_t   idx;   /* consumed index */
    size_t   pb_len;
    uint8_t  pb[8]; /* pushback bytes (resync magic) */
    uint64_t off;   /* absolute stream offset of buf[0] */
    int      eof;
    int      io_err;
} dmr_br_t;

void     dmr_br_init(dmr_br_t *br, dmr_byte_source_t src);
uint64_t dmr_br_tell(const dmr_br_t *br); /* logical offset of next byte */
size_t   dmr_br_read(dmr_br_t *br, uint8_t *dst, size_t n);
int      dmr_br_read_exact(dmr_br_t *br, uint8_t *dst, size_t n); /* 0 ok */
int      dmr_br_u8(dmr_br_t *br, uint8_t *out);
int      dmr_br_u16(dmr_br_t *br, uint16_t *out);
int      dmr_br_u32(dmr_br_t *br, uint32_t *out);
int      dmr_br_u64(dmr_br_t *br, uint64_t *out);
void     dmr_br_unread4(dmr_br_t *br, const uint8_t b[4]);

/* Concrete sources. */
int dmr_fd_source_read(dmr_byte_source_t *self, uint8_t *buf, size_t cap,
                       size_t *n);
int dmr_memory_source_read(dmr_byte_source_t *self, uint8_t *buf, size_t cap,
                           size_t *n);
int dmr_chunk_source_read(dmr_byte_source_t *self, uint8_t *buf, size_t cap,
                          size_t *n);
int dmr_file_sink_write(dmr_sink_t *self, const void *buf, size_t n);
int dmr_mem_sink_write(dmr_sink_t *self, const void *buf, size_t n);

#endif /* DMR_INTERNAL_H */
