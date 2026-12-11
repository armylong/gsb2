/* External sort of lb_record streams. */
#ifndef LB_SORTREC_H
#define LB_SORTREC_H

#include "lb_internal.h"

#define LB_SORTREC_SIZE 80u

enum {
    /* segment, raw local time-of-day, absolute time, source position.
     * Duplicate registrations of one segment share raw_local_secs and are
     * therefore adjacent, which lets grouping run in bounded memory. */
    LB_ORDER_CANON = 0
};

typedef struct {
    int  fd;
    char name[1024];
} lb_tmpfile_t;

int  lb_tmpfile_create(const char *dir, lb_tmpfile_t *t);
void lb_tmpfile_destroy(lb_tmpfile_t *t);

void lb_record_pack(uint8_t p[LB_SORTREC_SIZE], const lb_record *r);
void lb_record_unpack(const uint8_t p[LB_SORTREC_SIZE], lb_record *r);

int  lb_record_cmp(const lb_record *a, const lb_record *b);

typedef struct {
    lb_record *buf;
    size_t n, cap, limit;
    lb_tmpfile_t *runs;
    size_t nruns, runcap;
    const char *dir;
    int err;
} lb_sorter;

int  lb_sorter_init(lb_sorter *s, const char *dir, size_t mem_bytes);
void lb_sorter_free(lb_sorter *s);
int  lb_sorter_add(lb_sorter *s, const lb_record *r);
/* Sort everything and write the ordered stream into the temp file `out`
 * (created by the caller, must be empty).  Returns 0 on success. */
int  lb_sorter_finish(lb_sorter *s, lb_tmpfile_t *out);

typedef struct {
    int fd;
    uint8_t *buf;
    size_t cap, len, pos;
    uint64_t off;
    lb_record cur;
    int eof, err;
} lb_sorted_reader;

int  lb_sorted_reader_open(lb_sorted_reader *r, int fd);
void lb_sorted_reader_close(lb_sorted_reader *r);
/* 1 = cur valid, 0 = end, -1 = error */
int  lb_sorted_reader_next(lb_sorted_reader *r);

/* True when two records with the same segment and raw local time describe
 * one logical registration (the supplier re-registration bug). */
int lb_same_event(const lb_record *a, const lb_record *b);

#endif
