/* tapecli.c — command line front end.
 *
 *   tapecli inspect   <archive>            decoded report to stdout
 *   tapecli segment   <archive> <index>    report for one segment
 *   tapecli index     <archive>            header-only segment table
 *   tapecli seal      <archive> <out> [--partial]
 *   tapecli roundtrip <archive>            byte-for-byte round-trip check
 *   tapecli gen       <spec> <out>         build a package from a draw spec
 *   tapecli big       <dir> <count> <segsize>  synthesize >1GB archive
 *   tapecli read3     <archive> <a> <b> <c>    parallel three-segment read
 */
#include "tape.h"
#include "../tools/spec.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void print_diag(void *user, const TapeDiagnostic *d)
{
    (void)user;
    char line[512];
    tape_format_diagnostic(d, line, sizeof line);
    printf("DIAG\t%s\n", line);
}

static int cmd_inspect(const char *path)
{
    TapeReadOptions ro;
    memset(&ro, 0, sizeof ro);
    ro.diag = print_diag;
    TapeDiagList dl;
    tape_diag_list_init(&dl);
    ro.diag = tape_diag_list_sink(&dl);
    ro.diag_user = &dl;
    TapeArchive *a = NULL;
    TapeStatus st = tape_load_file(path, &ro, &a);
    if (st != TAPE_OK && !a) {
        fprintf(stderr, "load failed: %s\n", tape_status_str(st));
        tape_diag_list_free(&dl);
        return 1;
    }
    tape_write_report_with_diags(a, &dl, stdout);
    tape_free(a);
    tape_diag_list_free(&dl);
    return 0;
}

static int cmd_segment(const char *path, const char *which)
{
    TapeIndex *idx = NULL;
    TapeStatus st = tape_index_open(path, &idx);
    if (st != TAPE_OK) {
        fprintf(stderr, "index open failed: %s\n", tape_status_str(st));
        return 1;
    }
    unsigned long seg = strtoul(which, NULL, 10);
    TapeReadOptions ro;
    memset(&ro, 0, sizeof ro);
    ro.diag = print_diag;
    TapeArchive *a = NULL;
    st = tape_index_read_segment(idx, (uint32_t)seg, 1, &a);
    if (st != TAPE_OK) {
        fprintf(stderr, "read segment %lu failed: %s\n", seg,
                tape_status_str(st));
        tape_index_close(idx);
        return 1;
    }
    tape_write_report(a, stdout);
    tape_free(a);
    tape_index_close(idx);
    return 0;
}

static int cmd_index(const char *path)
{
    TapeIndex *idx = NULL;
    TapeStatus st = tape_index_open(path, &idx);
    if (st != TAPE_OK)
        return 1;
    uint32_t n = tape_index_segments(idx);
    printf("FILE\tsize=%llu\tsegments=%u\n",
           (unsigned long long)tape_index_file_size(idx), n);
    for (uint32_t i = 0; i < n; i++) {
        TapeArchive *a = NULL;
        if (tape_index_read_segment(idx, i, 0, &a) == TAPE_OK && a) {
            TapeSegment s;
            tape_segment_at(a, 0, &s);
            char line[512];
            tape_format_segment(&s, line, sizeof line);
            printf("SEG\t%s\n", line);
            tape_free(a);
        }
    }
    tape_index_close(idx);
    return 0;
}

static int cmd_seal(const char *path, const char *out, int partial)
{
    TapeReadOptions ro;
    memset(&ro, 0, sizeof ro);
    TapeDiagList dl;
    tape_diag_list_init(&dl);
    ro.diag = tape_diag_list_sink(&dl);
    ro.diag_user = &dl;
    TapeArchive *a = NULL;
    TapeStatus st = tape_load_file(path, &ro, &a);
    if (st != TAPE_OK && !a) {
        tape_diag_list_free(&dl);
        return 1;
    }
    TapeWriteOptions wo;
    memset(&wo, 0, sizeof wo);
    wo.emit_measured_ranges = 1;
    st = tape_seal(a, out, &wo, partial);
    if (st != TAPE_OK) {
        fprintf(stderr, "seal failed: %s\n", tape_status_str(st));
        tape_free(a);
        tape_diag_list_free(&dl);
        return 1;
    }
    printf("SEALED\t%s\n", out);
    tape_free(a);
    tape_diag_list_free(&dl);
    return 0;
}

static int cmd_roundtrip(const char *path)
{
    TapeWriteOptions wo;
    memset(&wo, 0, sizeof wo);
    wo.emit_measured_ranges = 1;
    TapeRoundTripReport r;
    TapeStatus st = tape_roundtrip(path, &wo, &r);
    if (st != TAPE_OK) {
        fprintf(stderr, "roundtrip failed: %s\n", tape_status_str(st));
        return 1;
    }
    printf("ROUNDTRIP\tidentical=%d\tserials=%u\tannotations=%u\topaque=%u\t"
           "mismatches=%u\n",
           r.byte_identical, r.serials_written, r.annotations_written,
           r.opaque_annotations, r.mismatches);
    return r.byte_identical ? 0 : 2;
}

int main(int argc, char **argv)
{
    if (argc < 2) {
        fprintf(stderr,
                "usage: %s inspect|segment|index|seal|roundtrip|gen|big|read3 "
                "...\n",
                argv[0]);
        return 2;
    }
    const char *cmd = argv[1];
    if (!strcmp(cmd, "inspect") && argc == 3)
        return cmd_inspect(argv[2]);
    if (!strcmp(cmd, "segment") && argc == 4)
        return cmd_segment(argv[2], argv[3]);
    if (!strcmp(cmd, "index") && argc == 3)
        return cmd_index(argv[2]);
    if (!strcmp(cmd, "seal") && argc >= 4) {
        int partial = (argc >= 5 && !strcmp(argv[4], "--partial"));
        return cmd_seal(argv[2], argv[3], partial);
    }
    if (!strcmp(cmd, "roundtrip") && argc == 3)
        return cmd_roundtrip(argv[2]);
    if (!strcmp(cmd, "gen") && argc == 4)
        return spec_generate(argv[2], argv[3]);
    if (!strcmp(cmd, "big"))
        return spec_big(argc, argv);
    if (!strcmp(cmd, "read3"))
        return spec_read3(argc, argv);
    fprintf(stderr, "bad arguments\n");
    return 2;
}
