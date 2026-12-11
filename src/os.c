/* Small OS helpers. */
#include "lb_internal.h"

#include <stdio.h>
#include <stdlib.h>
#include <sys/stat.h>

int lb_file_size_fd(int fd, uint64_t *size)
{
    struct stat st;
    if (fstat(fd, &st) != 0)
        return -1;
    *size = (uint64_t)st.st_size;
    return 0;
}

#if defined(__APPLE__)
#include <mach/mach.h>
#include <sys/resource.h>
uint64_t lb_rss_bytes(void)
{
    struct mach_task_basic_info info;
    mach_msg_type_number_t count = MACH_TASK_BASIC_INFO_COUNT;
    if (task_info(mach_task_self(), MACH_TASK_BASIC_INFO,
                  (task_info_t)&info, &count) == KERN_SUCCESS)
        return (uint64_t)info.resident_size;
    return 0;
}
#else
uint64_t lb_rss_bytes(void)
{
    long pages = sysconf(_SC_PHYS_PAGES);
    (void)pages;
    {
        struct stat st;
        (void)st;
    }
    return 0;
}
#endif

/* Records survive an export only when they are written on a page whose
 * handover header matches their own; group on the full page header state
 * first, then on the original page/slot order. */
static int cmp_records_export(const void *a, const void *b)
{
    const lb_record *x = (const lb_record *)a, *y = (const lb_record *)b;
    if (x->source_version != y->source_version)
        return x->source_version < y->source_version ? -1 : 1;
    if (x->handover_epoch != y->handover_epoch)
        return x->handover_epoch < y->handover_epoch ? -1 : 1;
    if (x->handover_id != y->handover_id)
        return x->handover_id < y->handover_id ? -1 : 1;
    if (x->raw_day_index != y->raw_day_index)
        return x->raw_day_index < y->raw_day_index ? -1 : 1;
    if (x->tz_off_min != y->tz_off_min)
        return x->tz_off_min < y->tz_off_min ? -1 : 1;
    /* Keep the original supplier order inside one page. */
    if (x->source_page != y->source_page)
        return x->source_page < y->source_page ? -1 : 1;
    if (x->legacy_rec_slot != y->legacy_rec_slot)
        return x->legacy_rec_slot < y->legacy_rec_slot ? -1 : 1;
    if (x->abs_time != y->abs_time)
        return x->abs_time < y->abs_time ? -1 : 1;
    return 0;
}

static int same_page_header(const lb_record *x, const lb_record *y)
{
    return x->source_version == y->source_version &&
           x->handover_epoch == y->handover_epoch &&
           x->handover_id == y->handover_id &&
           x->raw_day_index == y->raw_day_index &&
           x->tz_off_min == y->tz_off_min;
}

typedef struct {
    lb_record *v;
    size_t n, cap;
    int err;
} rec_vec;

static int vec_add(void *ctx, const lb_record *r, uint64_t ord)
{
    rec_vec *v = (rec_vec *)ctx;
    (void)ord;
    if (v->n == v->cap) {
        size_t nc = v->cap ? v->cap * 2 : 4096;
        lb_record *nv = (lb_record *)realloc(v->v, nc * sizeof(*nv));
        if (!nv) {
            v->err = 1;
            return -1;
        }
        v->v = nv;
        v->cap = nc;
    }
    v->v[v->n++] = *r;
    return 0;
}

int lb_archive_export_legacy(lb_archive *a, const char *path, int version_mode,
                             lb_diag_list *diags)
{
    rec_vec vec;
    int fd = -1;
    int rc = -1;
    size_t i;
    uint32_t out_page = 0;

    memset(&vec, 0, sizeof(vec));
    if (lb_archive_scan(a, 0, vec_add, &vec, diags, NULL) != 0 || vec.err)
        goto out;
    qsort(vec.v, vec.n, sizeof(lb_record), cmp_records_export);
    fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    if (fd < 0) {
        lb_diags_add(diags, LB_DIAG_IO, 1, 0, 0, 0, 0, 0,
                     "cannot create %s: %s", path, strerror(errno));
        goto out;
    }
    i = 0;
    while (i < vec.n) {
        size_t group_end = i + 1;
        size_t g;
        while (group_end < vec.n &&
               same_page_header(&vec.v[i], &vec.v[group_end]))
            group_end++;
        g = i;
        while (g < group_end) {
            uint8_t page[LB_LEGACY_PAGE_SIZE];
            lb_record chunk[LB_LEGACY_V1_PER_PAGE];
            uint32_t maxrec;
            size_t take, j;
            uint8_t version = vec.v[g].source_version;

            if (version_mode == 1)
                version = 1;
            else if (version_mode == 2)
                version = 2;
            if (version != 1 && version != 2)
                version = 1;
            maxrec = version == 1 ? LB_LEGACY_V1_PER_PAGE
                                  : LB_LEGACY_V2_PER_PAGE;
            take = group_end - g < maxrec ? group_end - g : maxrec;
            for (j = 0; j < take; j++) {
                chunk[j] = vec.v[g + j];
                if (version == 1 &&
                    (chunk[j].segment > 0xFFFFFFFFull ||
                     chunk[j].distance_mm < INT32_MIN ||
                     chunk[j].distance_mm > INT32_MAX)) {
                    lb_diags_add(diags, LB_DIAG_LENGTH_CONFLICT, 0,
                                 (uint64_t)out_page * LB_LEGACY_PAGE_SIZE, 0,
                                 0, 0, 0,
                                 "record for segment %llu does not fit V1",
                                 (unsigned long long)chunk[j].segment);
                    goto out;
                }
            }
            if (lb_legacy_build_page(page, version, out_page + 1,
                                     vec.v[g].raw_day_index,
                                     vec.v[g].handover_id,
                                     vec.v[g].handover_epoch,
                                     vec.v[g].tz_off_min, chunk, take) != 0) {
                lb_diags_add(diags, LB_DIAG_IO, 1,
                             (uint64_t)out_page * LB_LEGACY_PAGE_SIZE, 0, 0,
                             0, 0, "cannot encode legacy page");
                goto out;
            }
            if (lb_pwrite_full(fd, page, sizeof(page),
                               (uint64_t)out_page * LB_LEGACY_PAGE_SIZE) != 0)
                goto out;
            out_page++;
            g += take;
        }
        i = group_end;
    }
    fsync(fd);
    rc = 0;
out:
    if (fd >= 0)
        close(fd);
    free(vec.v);
    return rc;
}
