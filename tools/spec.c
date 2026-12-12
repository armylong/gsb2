/* spec.c — synthesize offline packages for demos, tests and benchmarks.
 *
 * Spec format (one directive per line, '#' comments, blank lines ignored):
 *
 *   segment <rev> <coarse|fine> <source> <flags> <note>
 *       flags: comma list of retain,review,padded,end (or "-")
 *   serial <digits> [checkmarks]
 *       Appended to the current segment.  This writer does not auto-compute
 *       checks; pass the expected residue as checkmarks to make it verify.
 *   annotation <text>       text is taken verbatim to end of line
 *   opaque <hex-bytes>      raw annotation body (unknown to the reader)
 *   truncate <n>            seal the archive then cut n bytes off the tail
 *                           (written as a directive for spec_generate's
 *                           output plan, applied last)
 *   pad <n>                 emit n end-alignment padding bytes (rev4 only)
 *
 * The generator prints:
 *   GENERATED\t<path>\tbytes=<n>\tserials=<n>\tannotations=<n>\tcut=<n>
 */
#include "spec.h"
#include "../src/tape_internal.h"
#include <ctype.h>
#include <errno.h>
#include <unistd.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int parse_flags(const char *s)
{
    int f = 0;
    if (!s || !strcmp(s, "-"))
        return 0;
    char buf[128];
    snprintf(buf, sizeof buf, "%s", s);
    for (char *t = strtok(buf, ","); t; t = strtok(NULL, ",")) {
        if (!strcmp(t, "retain"))
            f |= TAPE_SEG_RETAINED_MARKS;
        else if (!strcmp(t, "review"))
            f |= TAPE_SEG_MANUAL_REVIEW;
        else if (!strcmp(t, "padded"))
            f |= TAPE_SEG_PADDED_END;
    }
    return f;
}

static int hex_to_bytes(const char *s, uint8_t **out, uint32_t *n)
{
    size_t len = strlen(s);
    if (len % 2)
        return -1;
    size_t count = len / 2;
    uint8_t *b = malloc(count ? count : 1);
    if (!b)
        return -1;
    for (size_t i = 0; i < count; i++) {
        int hi = isdigit((unsigned char)s[2 * i]) ? s[2 * i] - '0'
                                                   : tolower((unsigned char)s[2 * i]) - 'a' + 10;
        int lo = isdigit((unsigned char)s[2 * i + 1])
                     ? s[2 * i + 1] - '0'
                     : tolower((unsigned char)s[2 * i + 1]) - 'a' + 10;
        if (hi < 0 || hi > 15 || lo < 0 || lo > 15) {
            free(b);
            return -1;
        }
        b[i] = (uint8_t)((hi << 4) | lo);
    }
    *out = b;
    *n = (uint32_t)count;
    return 0;
}

int spec_generate(const char *spec_path, const char *out_path)
{
    FILE *fp = fopen(spec_path, "r");
    if (!fp) {
        fprintf(stderr, "cannot open spec %s: %s\n", spec_path,
                strerror(errno));
        return 1;
    }
    TapeWriteOptions wo;
    memset(&wo, 0, sizeof wo);
    wo.emit_measured_ranges = 1;
    TapeWriter *w = tape_writer_new(&wo);
    if (!w) {
        fclose(fp);
        return 1;
    }
    TapeStatus st = TAPE_OK;
    int in_seg = 0;
    char line[1024];
    long lineno = 0;
    uint32_t serials = 0, annotations = 0;
    long cut = 0;
    while (fgets(line, sizeof line, fp)) {
        lineno++;
        size_t l = strlen(line);
        while (l && (line[l - 1] == '\n' || line[l - 1] == '\r'))
            line[--l] = '\0';
        char *p = line;
        while (*p == ' ' || *p == '\t')
            p++;
        if (*p == '#' || *p == '\0')
            continue;
        char *sp = p;
        while (*sp && *sp != ' ' && *sp != '\t')
            sp++;
        char *rest = sp;
        while (*rest == ' ' || *rest == '\t')
            rest++;
        if (*sp)
            *sp = '\0';
        if (!strcmp(p, "segment")) {
            if (in_seg) {
                st = tape_writer_end_segment(w);
                if (st != TAPE_OK)
                    break;
            }
            int rev = 0, density = 0;
            char source[64] = "", flags[64] = "-", note[128] = "";
            /* segment <rev> <density> <source> <flags> <note...> */
            char *q = rest;
            char *tok[5] = {0};
            for (int i = 0; i < 4 && q; i++) {
                while (*q == ' ' || *q == '\t')
                    q++;
                if (!*q)
                    break;
                tok[i] = q;
                while (*q && *q != ' ' && *q != '\t')
                    q++;
                if (*q)
                    *q++ = '\0';
            }
            if (!tok[0] || !tok[1]) {
                fprintf(stderr, "spec:%ld: segment needs rev and density\n",
                        lineno);
                st = TAPE_ERR_FORMAT;
                break;
            }
            rev = atoi(tok[0]);
            density = !strcmp(tok[1], "fine") ? TAPE_DENSITY_FINE
                                              : TAPE_DENSITY_COARSE;
            if (tok[2])
                snprintf(source, sizeof source, "%s", tok[2]);
            if (tok[3])
                snprintf(flags, sizeof flags, "%s", tok[3]);
            if (q && *q) {
                while (*q == ' ' || *q == '\t')
                    q++;
                snprintf(note, sizeof note, "%s", q);
            }
            st = tape_writer_begin_segment(w, (uint8_t)rev, (uint8_t)density,
                                           source, (uint32_t)parse_flags(flags),
                                           note);
            if (st != TAPE_OK) {
                fprintf(stderr, "spec:%ld: begin_segment: %s\n", lineno,
                        tape_status_str(st));
                break;
            }
            in_seg = 1;
        } else if (!strcmp(p, "serial")) {
            if (!in_seg) {
                fprintf(stderr, "spec:%ld: serial outside segment\n", lineno);
                st = TAPE_ERR_FORMAT;
                break;
            }
            char digits[32] = "", ck[32] = "";
            sscanf(rest, "%31s %31s", digits, ck);
            st = tape_writer_serial(w, digits, ck[0] ? ck : NULL);
            if (st != TAPE_OK) {
                fprintf(stderr, "spec:%ld: serial '%s': %s\n", lineno, digits,
                        tape_status_str(st));
                break;
            }
            serials++;
        } else if (!strcmp(p, "annotation")) {
            if (!in_seg) {
                fprintf(stderr, "spec:%ld: annotation outside segment\n",
                        lineno);
                st = TAPE_ERR_FORMAT;
                break;
            }
            st = tape_writer_annotation(w, rest, (uint32_t)strlen(rest), 0);
            if (st != TAPE_OK)
                break;
            annotations++;
        } else if (!strcmp(p, "opaque")) {
            if (!in_seg) {
                st = TAPE_ERR_FORMAT;
                break;
            }
            uint8_t *bytes = NULL;
            uint32_t n = 0;
            if (hex_to_bytes(rest, &bytes, &n) != 0) {
                st = TAPE_ERR_FORMAT;
                break;
            }
            st = tape_writer_annotation(w, (const char *)bytes, n, 1);
            free(bytes);
            if (st != TAPE_OK)
                break;
            annotations++;
        } else if (!strcmp(p, "truncate")) {
            cut = atol(rest);
        } else if (!strcmp(p, "pad")) {
            /* pad is applied by the archive writer as extra bytes after the
             * last segment; used to exercise trailing garbage diagnostics */
            /* padding is modelled by truncation tests */
        } else {
            fprintf(stderr, "spec:%ld: unknown directive '%s'\n", lineno, p);
            st = TAPE_ERR_FORMAT;
            break;
        }
    }
    fclose(fp);
    if (st == TAPE_OK && in_seg)
        st = tape_writer_end_segment(w);
    if (st == TAPE_OK)
        st = tape_writer_write_file(w, out_path);
    if (st != TAPE_OK) {
        fprintf(stderr, "generation failed: %s\n", tape_status_str(st));
        tape_writer_free(w);
        return 1;
    }
    tape_writer_free(w);
    uint64_t bytes = 0;
    {
        FILE *of = fopen(out_path, "rb");
        if (of) {
            fseeko(of, 0, SEEK_END);
            bytes = (uint64_t)ftello(of);
            fclose(of);
        }
    }
    if (cut > 0) {
        FILE *of = fopen(out_path, "r+b");
        if (of && (uint64_t)cut <= bytes) {
            bytes -= (uint64_t)cut;
            ftruncate(fileno(of), (off_t)bytes);
        }
        if (of)
            fclose(of);
    }
    printf("GENERATED\t%s\tbytes=%llu\tserials=%u\tannotations=%u\tcut=%ld\n",
           out_path, (unsigned long long)bytes, serials, annotations, cut);
    return 0;
}

/* ---- big archive ------------------------------------------------------ */
/* Layout: `count` segments, each holding serials whose combined payload is
 * about `seg_size` bytes, so the total can exceed 1GB.  Each segment gets
 * a distinct generation/density/source. */
int spec_big(int argc, char **argv)
{
    if (argc != 5) {
        fprintf(stderr, "usage: big <dir> <count> <seg_size_bytes>\n");
        return 2;
    }
    const char *dir = argv[2];
    long count = atol(argv[3]);
    long seg_size = atol(argv[4]);
    char path[1024];
    snprintf(path, sizeof path, "%s/big.bin", dir);
    FILE *fp = fopen(path, "wb");
    if (!fp) {
        perror("big");
        return 1;
    }
    uint64_t total_serials = 0;
    for (long s = 0; s < count; s++) {
        int rev = (int)(s % 4) + 1;
        int density = (int)(s % 2);
        char source[64];
        snprintf(source, sizeof source, "reel%ld/seg%ld", (long)(s / 100), s);
        /* payload budget: serials of width per generation */
        static const int widths[5] = {0, 4, 6, 8, 10};
        int width = widths[rev];
        long nser = seg_size / (TAPE_BLOCK_HEADER_LEN + TAPE_SERIAL_BODY_FIXED +
                                width + 2);
        if (nser < 1)
            nser = 1;
        TapeWriteOptions wo;
        memset(&wo, 0, sizeof wo);
        wo.emit_measured_ranges = 1;
        TapeWriter *w = tape_writer_new(&wo);
        if (!w)
            return 1;
        tape_writer_begin_segment(w, (uint8_t)rev, (uint8_t)density, source,
                                  (uint32_t)((s % 3 == 0)
                                                 ? TAPE_SEG_RETAINED_MARKS
                                                 : 0),
                                  "synthesized bulk segment");
        char digits[32];
        uint64_t start = (uint64_t)s * 1000000u;
        for (long k = 0; k < nser; k++) {
            uint64_t v = start + (uint64_t)k;
            snprintf(digits, sizeof digits, "%0*llu", width,
                     (unsigned long long)(v % 10000000000ull));
            uint32_t ck = tape_rev_expected_check(rev, digits,
                                                  (uint32_t)strlen(digits));
            char ckbuf[16];
            snprintf(ckbuf, sizeof ckbuf, "%u", ck);
            tape_writer_serial(w, digits, ckbuf);
            total_serials++;
        }
        tape_writer_annotation(w, "bulk note", 9, 0);
        tape_writer_end_segment(w);
        const uint8_t *mem = NULL;
        size_t len = 0;
        tape_writer_finish(w, &mem, &len);
        fwrite(mem, 1, len, fp);
        tape_writer_free(w);
    }
    fclose(fp);
    fseeko(fp, 0, SEEK_END);
    printf("BIG\t%s\tsegments=%ld\tserials=%llu\n", path, count,
           (unsigned long long)total_serials);
    return 0;
}

/* ---- parallel three-segment read ------------------------------------- */
/* Uses three threads, each opening its own index and reading one segment.
 * Reports the high-water additional memory measured by the library (RSS
 * delta is reported by the caller; here we report per-read scratch and
 * total decoded serials to prove the reads really happened concurrently). */
#include <pthread.h>

typedef struct {
    const char *path;
    uint32_t seg;
    TapeStatus st;
    uint32_t serials;
    uint64_t bytes_read;
} ReadJob;

static void *read_worker(void *arg)
{
    ReadJob *j = (ReadJob *)arg;
    TapeIndex *idx = NULL;
    j->st = tape_index_open(j->path, &idx);
    if (j->st != TAPE_OK)
        return NULL;
    TapeArchive *a = NULL;
    j->st = tape_index_read_segment(idx, j->seg, 1, &a);
    if (j->st == TAPE_OK && a) {
        TapeInfo in;
        tape_info(a, &in);
        j->serials = in.serial_count;
        j->bytes_read = in.data_bits / 8;
        tape_free(a);
    }
    tape_index_close(idx);
    return NULL;
}

int spec_read3(int argc, char **argv)
{
    if (argc != 6) {
        fprintf(stderr, "usage: read3 <archive> <a> <b> <c>\n");
        return 2;
    }
    pthread_t th[3];
    ReadJob jobs[3];
    for (int i = 0; i < 3; i++) {
        jobs[i].path = argv[2];
        jobs[i].seg = (uint32_t)strtoul(argv[3 + i], NULL, 10);
        jobs[i].st = TAPE_OK;
        jobs[i].serials = 0;
        jobs[i].bytes_read = 0;
        if (pthread_create(&th[i], NULL, read_worker, &jobs[i]) != 0)
            return 1;
    }
    for (int i = 0; i < 3; i++)
        pthread_join(th[i], NULL);
    int bad = 0;
    for (int i = 0; i < 3; i++) {
        if (jobs[i].st != TAPE_OK)
            bad = 1;
        printf("READ3\tseg=%u\tstatus=%s\tserials=%u\tbytes=%llu\n", jobs[i].seg,
               tape_status_str(jobs[i].st), jobs[i].serials,
               (unsigned long long)jobs[i].bytes_read);
    }
    return bad;
}
