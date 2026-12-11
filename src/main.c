/* linebook command-line front end. */
#include "lb.h"

#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void print_usage(FILE *f)
{
    fprintf(f,
            "usage:\n"
            "  linebook import <legacy.bin> <archive.lbx> [--salvage]\n"
            "  linebook verify <archive.lbx> [--jump]\n"
            "  linebook list   <archive.lbx> [--jump] [--limit N]\n"
            "  linebook find   <archive.lbx> <segment>\n"
            "  linebook dups   <archive.lbx>\n"
            "  linebook sample <archive.lbx> [--count N] [--seed N]\n"
            "  linebook export <archive.lbx> <legacy.bin> [--version keep|1|2]\n"
            "  linebook bench  <archive.lbx>\n");
}

static void print_diags(const lb_diag_list *l)
{
    size_t i;
    for (i = 0; i < l->n; i++)
        fprintf(stderr,
                "%s: code=%s fatal=%d offset=%llu physical_page=%llu "
                "declared_page=%llu missing=%llu..%llu: %s\n",
                i == 0 ? "first-uncertain" : "damage",
                lb_diag_code_name(l->v[i].code), l->v[i].fatal,
                (unsigned long long)l->v[i].first_uncertain_offset,
                (unsigned long long)l->v[i].physical_page,
                (unsigned long long)l->v[i].declared_page,
                (unsigned long long)l->v[i].missing_first,
                (unsigned long long)l->v[i].missing_last, l->v[i].detail);
    if (l->dropped)
        fprintf(stderr, "damage: %zu further diagnostics suppressed\n",
                l->dropped);
}

static const char *dir_of(const lb_record *r)
{
    switch (r->direction) {
    case 1: return "+";
    case -1: return "-";
    default: return "?";
    }
}

typedef struct {
    unsigned long long n;
    unsigned long long limit;
    int json;
    FILE *out;
    int via_index;
    int with_bad;
} print_ctx;

static int print_record(void *ctxp, const lb_record *r, uint64_t ord)
{
    print_ctx *c = (print_ctx *)ctxp;
    char utc[32], local[32];
    if (c->limit && c->n >= c->limit)
        return 1; /* stop printing, not an error */
    lb_format_utc(r->abs_time, utc);
    lb_format_local(r->abs_time, r->tz_off_min, local);
    if (c->json) {
        fprintf(c->out,
                "{\"ord\":%llu,\"segment\":%llu,\"dir\":%d,"
                "\"distance_mm\":%lld,\"raw_local_secs\":%u,"
                "\"raw_day_index\":%u,\"day_index\":%llu,"
                "\"tz_off_min\":%d,\"handover_id\":%llu,"
                "\"handover_utc\":%llu,\"abs_utc\":%lld,"
                "\"utc\":\"%s\",\"local\":\"%s\",\"version\":%u,"
                "\"source_page\":%u,\"source_slot\":%u,\"dup\":%d,"
                "\"dup_group\":%u,\"flags\":%u}\n",
                (unsigned long long)ord, (unsigned long long)r->segment,
                (int)r->direction, (long long)r->distance_mm,
                r->raw_local_secs, r->raw_day_index,
                (unsigned long long)r->day_index, (int)r->tz_off_min,
                (unsigned long long)r->handover_id,
                (unsigned long long)r->handover_epoch,
                (long long)r->abs_time, utc, local, r->source_version,
                r->source_page, (unsigned)r->legacy_rec_slot,
                (r->flags & LB_RECF_DUP) ? 1 : 0, r->dup_group, r->flags);
    } else {
        fprintf(c->out,
                "%llu seg=%llu dir=%s dist=%lld mm time=%s local=%s "
                "raw_secs=%u day=%u/%llu tz=%d handover=%llu v%u p%u s%u%s%s\n",
                (unsigned long long)ord, (unsigned long long)r->segment,
                dir_of(r), (long long)r->distance_mm, utc, local,
                r->raw_local_secs, r->raw_day_index,
                (unsigned long long)r->day_index, (int)r->tz_off_min,
                (unsigned long long)r->handover_id, r->source_version,
                r->source_page, (unsigned)r->legacy_rec_slot,
                (r->flags & LB_RECF_DUP) ? " DUP" : "",
                r->dup_group ? "" : "");
    }
    c->n++;
    return 0;
}

/* Verify/list want a compact, order-stable line per record: only the
 * fields both traversal paths agree on. */
typedef struct {
    FILE *out;
    unsigned long long n;
    int include_segment_only;
} order_ctx;

static int emit_order(void *ctxp, const lb_record *r, uint64_t ord)
{
    order_ctx *c = (order_ctx *)ctxp;
    if (c->include_segment_only) {
        fprintf(c->out, "%llu\n", (unsigned long long)r->segment);
    } else {
        fprintf(c->out, "%llu %llu %d %lld %lld %u %u %u %u %u\n",
                (unsigned long long)ord, (unsigned long long)r->segment,
                (int)r->direction, (long long)r->distance_mm,
                (long long)r->abs_time, r->raw_local_secs, r->raw_day_index,
                (unsigned)r->legacy_rec_slot, r->source_version,
                r->flags);
    }
    c->n++;
    return 0;
}

static void print_damage_table(lb_archive *a)
{
    uint64_t i, n = lb_archive_header_get(a)->damage_entries;
    for (i = 0; i < n; i++) {
        lb_damage_entry d;
        if (lb_archive_damage_entry(a, i, &d) != 0)
            break;
        if (d.source_page_first == d.source_page_last)
            fprintf(stderr,
                    "source-hole: page=%u offset=%llu code=%s\n",
                    d.source_page_first, (unsigned long long)d.source_offset,
                    lb_diag_code_name((lb_diag_code)d.code));
        else
            fprintf(stderr,
                    "source-hole: pages=%u..%u offset=%llu code=%s\n",
                    d.source_page_first, d.source_page_last,
                    (unsigned long long)d.source_offset,
                    lb_diag_code_name((lb_diag_code)d.code));
    }
}

static void print_summary(const lb_scan_summary *s)
{
    fprintf(stderr,
            "summary: pages=%llu good=%llu bad=%llu records=%llu "
            "bad_ranges=%llu damage_ranges=%llu gaps=%llu "
            "first_bad=%llu last_bad=%llu index_errors=%llu\n",
            (unsigned long long)s->pages_seen,
            (unsigned long long)s->pages_good,
            (unsigned long long)s->pages_bad,
            (unsigned long long)s->records,
            (unsigned long long)s->bad_ranges,
            (unsigned long long)s->damage_ranges,
            (unsigned long long)s->gap_pages,
            (unsigned long long)s->first_bad_page,
            (unsigned long long)s->last_bad_page,
            (unsigned long long)s->index_errors);
}

static int cmd_import(int argc, char **argv)
{
    lb_import_opts opt;
    lb_diag_list diags;
    lb_legacy_stats stats;
    int i, rc;

    memset(&opt, 0, sizeof(opt));
    memset(&stats, 0, sizeof(stats));
    lb_diags_init(&diags);
    opt.stats = &stats;
    opt.diags = &diags;
    if (argc < 2) {
        print_usage(stderr);
        return 1;
    }
    opt.legacy_path = argv[0];
    opt.archive_path = argv[1];
    for (i = 2; i < argc; i++) {
        if (strcmp(argv[i], "--salvage") == 0)
            opt.tolerant = 1;
        else if (strcmp(argv[i], "--verbose") == 0)
            opt.verbose = 1;
        else if (strcmp(argv[i], "--tmp") == 0 && i + 1 < argc)
            opt.tmp_dir = argv[++i];
        else {
            print_usage(stderr);
            lb_diags_free(&diags);
            return 1;
        }
    }
    rc = lb_import_legacy(&opt);
    print_diags(&diags);
    if (rc == 0 || rc == 2) {
        printf("source=%llu pages=%llu good=%llu bad=%llu holes=%llu "
               "records=%llu truncation=%llu bytes salvage=%d\n",
               (unsigned long long)stats.source_size,
               (unsigned long long)stats.source_pages,
               (unsigned long long)stats.good_pages,
               (unsigned long long)stats.bad_pages,
               (unsigned long long)stats.gap_pages,
               (unsigned long long)stats.records,
               (unsigned long long)stats.truncation_bytes, opt.tolerant);
    }
    lb_diags_free(&diags);
    return rc;
}

static int open_or_die(const char *path, lb_archive **a, lb_diag_list *d)
{
    if (lb_archive_open(path, a, d) != 0) {
        print_diags(d);
        lb_diags_free(d);
        return -1;
    }
    return 0;
}

static int cmd_verify(int argc, char **argv)
{
    lb_diag_list diags;
    lb_archive *a = NULL;
    lb_scan_summary sum;
    order_ctx oc;
    int i, jump = 0, rc;
    const char *path = NULL;

    lb_diags_init(&diags);
    for (i = 0; i < argc; i++) {
        if (strcmp(argv[i], "--jump") == 0)
            jump = 1;
        else if (!path)
            path = argv[i];
    }
    if (!path) {
        print_usage(stderr);
        return 1;
    }
    if (open_or_die(path, &a, &diags) != 0)
        return 1;
    memset(&oc, 0, sizeof(oc));
    oc.out = stdout;
    rc = lb_archive_scan(a, jump, emit_order, &oc, &diags, &sum);
    print_diags(&diags);
    print_damage_table(a);
    print_summary(&sum);
    lb_archive_close(a);
    lb_diags_free(&diags);
    return rc == 0 ? (sum.pages_bad ? 2 : 0) : 1;
}

static int cmd_list(int argc, char **argv)
{
    lb_diag_list diags;
    lb_archive *a = NULL;
    lb_scan_summary sum;
    print_ctx pc;
    int i, jump = 0, rc;
    const char *path = NULL;
    int json = 0;

    lb_diags_init(&diags);
    memset(&pc, 0, sizeof(pc));
    pc.out = stdout;
    for (i = 0; i < argc; i++) {
        if (strcmp(argv[i], "--jump") == 0)
            jump = 1;
        else if (strcmp(argv[i], "--json") == 0)
            json = 1;
        else if (strcmp(argv[i], "--limit") == 0 && i + 1 < argc)
            pc.limit = strtoull(argv[++i], NULL, 10);
        else if (!path)
            path = argv[i];
    }
    (void)json;
    if (!path) {
        print_usage(stderr);
        return 1;
    }
    if (open_or_die(path, &a, &diags) != 0)
        return 1;
    pc.json = json;
    rc = lb_archive_scan(a, jump, print_record, &pc, &diags, &sum);
    print_diags(&diags);
    print_damage_table(a);
    print_summary(&sum);
    lb_archive_close(a);
    lb_diags_free(&diags);
    return rc == 0 ? (sum.pages_bad ? 2 : 0) : 1;
}

static int cmd_find(int argc, char **argv)
{
    lb_diag_list diags;
    lb_archive *a = NULL;
    lb_scan_summary sum;
    print_ctx pc;
    int rc;
    uint64_t seg;
    char *end = NULL;

    lb_diags_init(&diags);
    if (argc < 2) {
        print_usage(stderr);
        return 1;
    }
    seg = strtoull(argv[1], &end, 10);
    if (!end || *end) {
        fprintf(stderr, "invalid segment: %s\n", argv[1]);
        return 1;
    }
    if (open_or_die(argv[0], &a, &diags) != 0)
        return 1;
    memset(&pc, 0, sizeof(pc));
    pc.out = stdout;
    pc.json = 0;
    rc = lb_archive_get(a, seg, print_record, &pc, &diags, &sum);
    print_diags(&diags);
    print_damage_table(a);
    print_summary(&sum);
    if (pc.n == 0)
        fprintf(stderr, "no records for segment %llu\n",
                (unsigned long long)seg);
    lb_archive_close(a);
    lb_diags_free(&diags);
    return rc == 0 ? (pc.n ? 0 : 3) : 1;
}

typedef struct {
    FILE *out;
    unsigned long long groups;
    unsigned long long members;
} dup_ctx;

static int emit_dup(void *ctxp, const lb_record *r, uint64_t ord)
{
    dup_ctx *c = (dup_ctx *)ctxp;
    char utc[32], local[32];
    (void)ord;
    if (r->dup_group == 0)
        return 0;
    lb_format_utc(r->abs_time, utc);
    lb_format_local(r->abs_time, r->tz_off_min, local);
    fprintf(c->out,
            "group=%u member=%s seg=%llu dir=%s dist=%lld mm time=%s "
            "local=%s v%u handover_id=%llu handover_utc=%lld "
            "handover_day=%llu raw_secs=%u raw_day=%u src_page=%u slot=%u\n",
            r->dup_group, (r->flags & LB_RECF_DUP) ? "later" : "first",
            (unsigned long long)r->segment, dir_of(r),
            (long long)r->distance_mm, utc, local, r->source_version,
            (unsigned long long)r->handover_id,
            (long long)r->handover_epoch, (unsigned long long)r->day_index,
            r->raw_local_secs, r->raw_day_index, r->source_page,
            (unsigned)r->legacy_rec_slot);
    c->members++;
    return 0;
}

static int cmd_dups(int argc, char **argv)
{
    lb_diag_list diags;
    lb_archive *a = NULL;
    lb_scan_summary sum;
    dup_ctx dc;
    int rc;

    lb_diags_init(&diags);
    if (argc < 1) {
        print_usage(stderr);
        return 1;
    }
    if (open_or_die(argv[0], &a, &diags) != 0)
        return 1;
    memset(&dc, 0, sizeof(dc));
    dc.out = stdout;
    dc.groups = lb_archive_header_get(a)->dup_groups;
    rc = lb_archive_scan(a, 0, emit_dup, &dc, &diags, &sum);
    print_diags(&diags);
    fprintf(stderr, "duplicate groups: %llu (records shown: %llu)\n",
            (unsigned long long)dc.groups,
            (unsigned long long)dc.members);
    lb_archive_close(a);
    lb_diags_free(&diags);
    return rc == 0 ? 0 : 1;
}

static int cmd_sample(int argc, char **argv)
{
    lb_diag_list diags;
    lb_archive *a = NULL;
    lb_scan_summary sum;
    uint64_t count = 10, seed = 0x5eed;
    uint64_t picked = 0;
    int i, rc;
    const char *path = NULL;

    lb_diags_init(&diags);
    for (i = 0; i < argc; i++) {
        if (strcmp(argv[i], "--count") == 0 && i + 1 < argc)
            count = strtoull(argv[++i], NULL, 10);
        else if (strcmp(argv[i], "--seed") == 0 && i + 1 < argc)
            seed = strtoull(argv[++i], NULL, 10);
        else if (!path)
            path = argv[i];
    }
    if (!path) {
        print_usage(stderr);
        return 1;
    }
    if (open_or_die(path, &a, &diags) != 0)
        return 1;
    rc = lb_archive_sample(a, count, seed, &diags, &sum, &picked);
    print_diags(&diags);
    print_damage_table(a);
    print_summary(&sum);
    printf("sampled=%llu pages\n", (unsigned long long)picked);
    lb_archive_close(a);
    lb_diags_free(&diags);
    return rc == 0 ? (sum.pages_bad ? 2 : 0) : 1;
}

static int cmd_export(int argc, char **argv)
{
    lb_diag_list diags;
    lb_archive *a = NULL;
    int version = 0, i, rc;
    const char *path = NULL, *out = NULL;

    lb_diags_init(&diags);
    for (i = 0; i < argc; i++) {
        if (strcmp(argv[i], "--version") == 0 && i + 1 < argc) {
            const char *v = argv[++i];
            if (strcmp(v, "keep") == 0)
                version = 0;
            else if (strcmp(v, "1") == 0)
                version = 1;
            else if (strcmp(v, "2") == 0)
                version = 2;
            else {
                print_usage(stderr);
                return 1;
            }
        } else if (!path)
            path = argv[i];
        else if (!out)
            out = argv[i];
    }
    if (!path || !out) {
        print_usage(stderr);
        return 1;
    }
    if (open_or_die(path, &a, &diags) != 0)
        return 1;
    rc = lb_archive_export_legacy(a, out, version, &diags);
    print_diags(&diags);
    lb_archive_close(a);
    lb_diags_free(&diags);
    return rc == 0 ? 0 : 1;
}

static int cmd_bench(int argc, char **argv)
{
    lb_diag_list diags;
    lb_archive *a = NULL;
    double mbps = 0;
    uint64_t bytes = 0;
    int rc;

    lb_diags_init(&diags);
    if (argc < 1) {
        print_usage(stderr);
        return 1;
    }
    if (open_or_die(argv[0], &a, &diags) != 0)
        return 1;
    rc = lb_archive_bench_sequential(a, &mbps, &bytes);
    if (rc == 0)
        printf("%.1f MiB/s over %llu bytes\n", mbps,
               (unsigned long long)bytes);
    lb_archive_close(a);
    lb_diags_free(&diags);
    return rc == 0 ? 0 : 1;
}

int main(int argc, char **argv)
{
    if (argc < 2) {
        print_usage(stderr);
        return 1;
    }
    if (strcmp(argv[1], "import") == 0)
        return cmd_import(argc - 2, argv + 2);
    if (strcmp(argv[1], "verify") == 0)
        return cmd_verify(argc - 2, argv + 2);
    if (strcmp(argv[1], "list") == 0)
        return cmd_list(argc - 2, argv + 2);
    if (strcmp(argv[1], "find") == 0)
        return cmd_find(argc - 2, argv + 2);
    if (strcmp(argv[1], "dups") == 0)
        return cmd_dups(argc - 2, argv + 2);
    if (strcmp(argv[1], "sample") == 0)
        return cmd_sample(argc - 2, argv + 2);
    if (strcmp(argv[1], "export") == 0)
        return cmd_export(argc - 2, argv + 2);
    if (strcmp(argv[1], "bench") == 0)
        return cmd_bench(argc - 2, argv + 2);
    if (strcmp(argv[1], "--help") == 0 || strcmp(argv[1], "-h") == 0) {
        print_usage(stdout);
        return 0;
    }
    print_usage(stderr);
    return 1;
}
