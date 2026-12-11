/*
 * lbmk - build deterministic legacy supplier books for tests and demos.
 *
 * usage: lbmk <out.bin> [options]
 *   --pages N          number of logical pages (default 4)
 *   --seed S           record contents seed (default 1)
 *   --mix              alternate V1/V2 pages (default V2)
 *   --dup-bug          add the cross-day re-registration duplicate
 *   --gap FIRST,LAST   omit physical page numbers FIRST..LAST from the book
 *   --truncate N       drop N bytes from the end of the file
 *   --corrupt PAGE     break the page checksum of logical page PAGE
 *   --swap A,B         swap the declared numbers of two logical pages
 *   --dirs             V2 pages carry alternating directions
 *
 * Without --gap/--swap/--corrupt the book is streamed page by page, so any
 * --pages count works without holding the whole book in memory.
 */
#include "lb.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static int truncate_file(const char *path, uint64_t size)
{
    return truncate(path, (off_t)size);
}

typedef struct {
    lb_record rec[60];
    size_t n;
    uint8_t version;
    uint32_t day_index;
    uint64_t handover_id;
    uint64_t handover_epoch;
    int32_t tz;
} page_spec;

static uint64_t rng_state;

static uint64_t rnd(void)
{
    uint64_t z = (rng_state += 0x9E3779B97F4A7C15ull);
    z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ull;
    z = (z ^ (z >> 27)) * 0x94D049BB133111EBull;
    return z ^ (z >> 31);
}

static void fill_page(page_spec *p, uint32_t page_no, int mix, int dirs)
{
    size_t i, want;
    memset(p, 0, sizeof(*p));
    p->version = (mix && (page_no % 2 == 0)) ? 1 : 2;
    p->day_index = 100 + page_no / 2;
    p->handover_id = 7000 + page_no;
    p->handover_epoch = 1700000000ull + (uint64_t)(page_no / 2) * 86400ull;
    p->tz = 480;
    want = p->version == 1 ? 20 : 12;
    for (i = 0; i < want; i++) {
        lb_record *r = &p->rec[p->n++];
        r->segment = 1000u + page_no * 10u + (uint32_t)i;
        r->distance_mm = (int64_t)(rnd() % 200000) - 100000;
        r->raw_local_secs = (uint32_t)(((uint64_t)page_no * 3600 + i * 97) % 86400);
        r->direction = dirs ? (int8_t)((i & 1) ? 1 : -1) : 0;
        if (p->version == 1)
            r->direction = 0;
        r->source_version = p->version;
    }
}

static void add_dup_bug(uint8_t *book, uint64_t *npages, int mix)
{
    /* Re-use the first segment/raw time of page 1 on page 2 under the other
     * supplier version and a different day counter/handover. */
    uint8_t *pg1 = book;
    uint8_t *pg2 = book + LB_LEGACY_PAGE_SIZE;
    lb_legacy_page a, b;
    lb_diag_list diags;
    lb_record r;
    lb_record all[60];
    size_t i, n;
    uint8_t v2 = mix ? 1 : 2;
    uint8_t v1 = mix ? 2 : 1;
    uint64_t h1 = 1700000000ull;
    uint64_t h2 = h1 + 86400ull;
    uint32_t raw;

    if (*npages < 2)
        return;
    lb_diags_init(&diags);
    lb_legacy_parse_page(pg1, LB_LEGACY_PAGE_SIZE, 0, &a, &diags);
    lb_legacy_decode_record(&a, 0, 0, &r, &diags);
    raw = r.raw_local_secs;
    /* Rewrite both pages so the duplicate has identical segment+raw time. */
    n = 0;
    for (i = 0; i < a.record_count; i++) {
        lb_record t;
        lb_legacy_decode_record(&a, (uint32_t)i, 0, &t, &diags);
        t.source_version = v2;
        all[n++] = t;
    }
    lb_legacy_build_page(pg1, v2, 1, 100, 7001, h1, 480, all, n);
    lb_legacy_parse_page(pg2, LB_LEGACY_PAGE_SIZE, 0, &b, &diags);
    n = 0;
    {
        lb_record t;
        t = r;
        t.source_version = v1;
        t.raw_local_secs = raw;
        all[n++] = t;
    }
    for (i = 0; i < b.record_count; i++) {
        lb_record t;
        lb_legacy_decode_record(&b, (uint32_t)i, 0, &t, &diags);
        t.source_version = v1;
        all[n++] = t;
    }
    lb_legacy_build_page(pg2, v1, 2, 101, 7002, h2, 480, all, n);
    lb_diags_free(&diags);
}

int main(int argc, char **argv)
{
    const char *out;
    uint32_t pages = 4, corrupt = 0, swap_a = 0, swap_b = 0;
    uint64_t seed = 1, truncate = 0;
    int mix = 0, dup_bug = 0, dirs = 0;
    uint32_t gap_first = 0, gap_last = 0;
    uint8_t *book;
    size_t cap;
    int i;

    if (argc < 2) {
        fprintf(stderr, "usage: %s out.bin [options]\n", argv[0]);
        return 1;
    }
    out = argv[1];
    for (i = 2; i < argc; i++) {
        if (!strcmp(argv[i], "--pages") && i + 1 < argc)
            pages = (uint32_t)strtoul(argv[++i], NULL, 10);
        else if (!strcmp(argv[i], "--seed") && i + 1 < argc)
            seed = strtoull(argv[++i], NULL, 10);
        else if (!strcmp(argv[i], "--mix"))
            mix = 1;
        else if (!strcmp(argv[i], "--dup-bug"))
            dup_bug = 1;
        else if (!strcmp(argv[i], "--dirs"))
            dirs = 1;
        else if (!strcmp(argv[i], "--gap") && i + 1 < argc)
            sscanf(argv[++i], "%u,%u", &gap_first, &gap_last);
        else if (!strcmp(argv[i], "--truncate") && i + 1 < argc)
            truncate = strtoull(argv[++i], NULL, 10);
        else if (!strcmp(argv[i], "--corrupt") && i + 1 < argc)
            corrupt = (uint32_t)strtoul(argv[++i], NULL, 10);
        else if (!strcmp(argv[i], "--swap") && i + 1 < argc)
            sscanf(argv[++i], "%u,%u", &swap_a, &swap_b);
        else {
            fprintf(stderr, "bad option %s\n", argv[i]);
            return 1;
        }
    }
    if (pages == 0)
        pages = 1;
    rng_state = seed;

    if (!gap_first && !swap_a && !corrupt) {
        /* Stream the book out page by page.  With --dup-bug the bug needs
         * the second page to repeat the first page's first record, which is
         * easy to do without buffering the whole file. */
        FILE *f = fopen(out, "wb");
        lb_record dup_rec;
        int have_dup = 0;
        if (!f) {
            perror(out);
            return 1;
        }
        for (i = 0; i < (int)pages; i++) {
            page_spec p;
            uint8_t page[LB_LEGACY_PAGE_SIZE];
            uint32_t declared = (uint32_t)i + 1;
            fill_page(&p, declared, mix, dirs);
            if (dup_bug && i == 1) {
                /* Prepend the page-1 canonical record under the other
                 * supplier version and a later handover boundary. */
                p.version = (uint8_t)(dup_rec.source_version == 1 ? 2 : 1);
                p.day_index += 1;
                p.handover_id += 100000;
                p.handover_epoch += 86400;
                memmove(&p.rec[1], &p.rec[0],
                        (p.n < 59 ? p.n : 59) * sizeof(p.rec[0]));
                if (p.n < 60)
                    p.n++;
                p.rec[0] = dup_rec;
                p.rec[0].source_version = p.version;
                p.rec[0].direction = 0;
                if (p.version == 1 && p.n > LB_LEGACY_V1_PER_PAGE)
                    p.n = LB_LEGACY_V1_PER_PAGE;
            }
            if (lb_legacy_build_page(page, p.version, declared, p.day_index,
                                     p.handover_id, p.handover_epoch, p.tz,
                                     p.rec, p.n) != 0) {
                fprintf(stderr, "build failed at page %d\n", i + 1);
                fclose(f);
                return 1;
            }
            if (!have_dup && i == 0 && p.n) {
                dup_rec = p.rec[0];
                have_dup = 1;
            }
            if (fwrite(page, 1, sizeof(page), f) != sizeof(page)) {
                perror(out);
                fclose(f);
                return 1;
            }
        }
        fclose(f);
        if (truncate) {
            uint64_t full = (uint64_t)pages * LB_LEGACY_PAGE_SIZE;
            uint64_t want = truncate >= full ? 0 : full - truncate;
            if (truncate_file(out, want) != 0) {
                perror("truncate");
                return 1;
            }
        }
        return 0;
    }

    cap = (size_t)pages * LB_LEGACY_PAGE_SIZE;
    book = (uint8_t *)calloc(1, cap);
    if (!book)
        return 1;

    for (i = 0; i < (int)pages; i++) {
        page_spec p;
        uint32_t declared = (uint32_t)i + 1;
        uint8_t *slot = book + (size_t)i * LB_LEGACY_PAGE_SIZE;
        if (swap_a && declared == swap_a)
            declared = swap_b;
        else if (swap_b && declared == swap_b)
            declared = swap_a;
        if (gap_first && declared >= gap_first && declared <= gap_last) {
            /* Omit this page entirely; later pages keep their numbers so a
             * hole appears at the expected byte offset. */
            continue;
        }
        fill_page(&p, declared, mix, dirs);
        if (lb_legacy_build_page(slot, p.version, declared, p.day_index,
                                 p.handover_id, p.handover_epoch, p.tz, p.rec,
                                 p.n) != 0) {
            fprintf(stderr, "build failed at page %d\n", i + 1);
            return 1;
        }
        if (corrupt && declared == corrupt) {
            /* Flip a payload byte without updating the checksum. */
            slot[LB_LEGACY_HEADER_SIZE + 5] ^= 0xFF;
        }
    }
    if (gap_first && gap_last) {
        /* Compact away the omitted slots by writing only pages that were
         * built; the declared numbering still shows the hole. */
        size_t w = 0;
        for (i = 0; i < (int)pages; i++) {
            uint32_t declared = (uint32_t)i + 1;
            if (swap_a && declared == swap_a)
                declared = swap_b;
            else if (swap_b && declared == swap_b)
                declared = swap_a;
            if (declared >= gap_first && declared <= gap_last)
                continue;
            if (w != (size_t)i)
                memmove(book + w * LB_LEGACY_PAGE_SIZE,
                        book + (size_t)i * LB_LEGACY_PAGE_SIZE,
                        LB_LEGACY_PAGE_SIZE);
            w++;
        }
        cap = w * LB_LEGACY_PAGE_SIZE;
    }

    if (dup_bug && pages >= 2)
        add_dup_bug(book, &(uint64_t){ pages }, mix);

    if (truncate) {
        if (truncate >= cap)
            cap = 0;
        else
            cap -= (size_t)truncate;
    }
    {
        FILE *f = fopen(out, "wb");
        if (!f) {
            perror(out);
            return 1;
        }
        if (cap && fwrite(book, 1, cap, f) != cap) {
            perror(out);
            fclose(f);
            return 1;
        }
        fclose(f);
    }
    free(book);
    return 0;
}
