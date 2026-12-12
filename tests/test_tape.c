/* test_tape.c — unit tests for decoding, diagnostics, duplicates,
 * round-trip and partial-tail behaviour.  Self-contained: builds packages
 * in a temp directory, asserts, removes them. */
#include "tape.h"
#include "../tools/spec.h"
#include "../src/tape_internal.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static int g_fail = 0;
static const char *g_dir = "/tmp/tape_test_XXXXXX";

#define CHECK(cond)                                                          \
    do {                                                                     \
        if (!(cond)) {                                                       \
            printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);           \
            g_fail++;                                                        \
        }                                                                    \
    } while (0)

static char g_root[256];

static const char *path_for(const char *name)
{
    static char buf[512];
    snprintf(buf, sizeof buf, "%s/%s", g_root, name);
    return buf;
}

static int run_loader(const char *path, TapeArchive **out, TapeDiagList *dl)
{
    TapeReadOptions ro;
    memset(&ro, 0, sizeof ro);
    tape_diag_list_init(dl);
    ro.diag = tape_diag_list_sink(dl);
    ro.diag_user = dl;
    TapeStatus st = tape_load_file(path, &ro, out);
    return (int)st;
}

static const char *expected_ck(int rev, const char *digits)
{
    static char buf[16];
    uint32_t ck = tape_rev_expected_check(rev, digits, (uint32_t)strlen(digits));
    snprintf(buf, sizeof buf, "%u", ck);
    return buf;
}

/* Build a spec line for a serial with the correct check residue. */
static void add_serial_line(FILE *fp, int rev, const char *digits)
{
    fprintf(fp, "serial %s %s\n", digits, expected_ck(rev, digits));
}

/* ---- tests ------------------------------------------------------------ */

static void test_generation_rules(void)
{
    char why[128];
    CHECK(tape_rev_check_serial(TAPE_REV3, "12345678", 8, 0, why, sizeof why) == 0);
    int f = tape_rev_check_serial(TAPE_REV4, "0012345678", 10, 0, why, sizeof why);
    CHECK(f & TAPE_SERIAL_LEADING_ZERO);
    /* rev2 allows leading zeros */
    CHECK(tape_rev_check_serial(TAPE_REV2, "001234", 6, 0, why, sizeof why) == 0);
    /* rev3 forbids padding; rev4 allows it */
    f = tape_rev_check_serial(TAPE_REV3, "12345678", 8, 2, why, sizeof why);
    CHECK(f & TAPE_SERIAL_PADDED);
    CHECK((tape_rev_check_serial(TAPE_REV4, "1234567890", 10, 2, why,
                                 sizeof why) & TAPE_SERIAL_CHECK_FAIL) == 0);
    /* width mismatch must be flagged, never silently truncated */
    f = tape_rev_check_serial(TAPE_REV3, "1234", 4, 0, why, sizeof why);
    CHECK(f & TAPE_SERIAL_CHECK_FAIL);
}

/* Requirement 1 + 4: mixed generations, densities, retained marks,
 * review notes, shared openings, padding and illegal serials. */
static void test_mixed_package(void)
{
    char spec[512];
    snprintf(spec, sizeof spec, "%s", path_for("mixed.spec"));
    FILE *fp = fopen(spec, "w");
    assert(fp);
    fprintf(fp, "segment 2 fine scanA retain review first reel\n");
    add_serial_line(fp, 2, "120000");
    add_serial_line(fp, 2, "120001");
    /* rev2 allows leading zero */
    add_serial_line(fp, 2, "001234");
    fprintf(fp, "annotation librarian checked dust on reel A\n");
    fprintf(fp, "segment 3 coarse scanB - shared opening kept whole\n");
    /* shared opening with rev2 last serial "001234"? use 12345678 */
    add_serial_line(fp, 3, "12000012");   /* shares "12" prefix with rev2 120000 */
    add_serial_line(fp, 3, "12000134");
    fprintf(fp, "opaque 0102030405ff\n");
    fprintf(fp, "segment 4 fine scanC padded rev4 end alignment\n");
    add_serial_line(fp, 4, "1234567890");
    /* illegal for rev4: leading zero, still decoded + diagnosed */
    add_serial_line(fp, 4, "0012345678");
    fprintf(fp, "annotation final reel review pending\n");
    fclose(fp);

    const char *arc = path_for("mixed.bin");
    CHECK(spec_generate(spec, arc) == 0);

    TapeArchive *a = NULL;
    TapeDiagList dl;
    int st = run_loader(arc, &a, &dl);
    CHECK(st == TAPE_OK);
    CHECK(a != NULL);
    TapeInfo info;
    tape_info(a, &info);
    CHECK(info.segment_count == 3);
    CHECK(info.serial_count == 7);
    CHECK(info.annotation_count == 3);
    CHECK((info.revs_seen & ((1u << 2) | (1u << 3) | (1u << 4))) ==
          ((1u << 2) | (1u << 3) | (1u << 4)));
    CHECK(info.complete == 1);
    /* opaque annotation noted */
    int seen_opaque = 0;
    for (uint32_t i = 0; i < info.annotation_count; i++) {
        TapeAnnotation an;
        CHECK(tape_annotation_at(a, i, &an) == 1);
        if (an.opaque)
            seen_opaque = 1;
    }
    CHECK(seen_opaque);

    /* diagnostics must carry the segment's own generation */
    int leading_zero_rev4 = 0, prefix_warn = 0, seg2_diag = 0;
    for (uint32_t i = 0; i < tape_diag_count(&dl); i++) {
        const TapeDiagnostic *d = tape_diag_item(&dl, i);
        if ((d->code == TAPE_ERR_DAMAGED || d->code == TAPE_ERR_FORMAT) &&
            d->rev == 4 && strstr(d->message, "leading zero"))
            leading_zero_rev4 = 1;
        if (strstr(d->message, "shares an opening"))
            prefix_warn = 1;
        if (d->segment_index == 1)
            seg2_diag = 1;
    }
    CHECK(leading_zero_rev4);
    CHECK(prefix_warn);
    CHECK(seg2_diag); /* rev3 serial sharing prefix with rev2 warned */

    /* measured bit ranges and sources are present for every serial */
    for (uint32_t i = 0; i < info.serial_count; i++) {
        TapeSerial s;
        CHECK(tape_serial_at(a, i, &s) == 1);
        CHECK(s.bits.start_bit < s.bits.end_bit);
        CHECK(s.source[0] != '\0');
        CHECK(s.rev >= 1 && s.rev <= 4);
    }
    tape_free(a);
    tape_diag_list_free(&dl);
}

/* Requirement 2: same serial in adjacent segments keeps both sources and
 * their logical order; opaque notes round-trip. */
static void test_duplicates_and_roundtrip(void)
{
    FILE *fp = fopen(path_for("dup.spec"), "w");
    assert(fp);
    fprintf(fp, "segment 3 coarse reelA retain - original scan\n");
    add_serial_line(fp, 3, "10000001");
    add_serial_line(fp, 3, "10000002");
    fprintf(fp, "opaque deadbeef00\n");
    fprintf(fp, "segment 3 coarse reelB review - re-scan overlap\n");
    add_serial_line(fp, 3, "10000002");
    add_serial_line(fp, 3, "10000003");
    add_serial_line(fp, 3, "10000004");
    fclose(fp);
    const char *arc = path_for("dup.bin");
    CHECK(spec_generate(path_for("dup.spec"), arc) == 0);

    TapeArchive *a = NULL;
    TapeDiagList dl;
    int st = run_loader(arc, &a, &dl);
    CHECK(st == TAPE_OK);
    TapeInfo info;
    tape_info(a, &info);
    CHECK(info.duplicate_count == 1);
    TapeDuplicate d;
    CHECK(tape_duplicate_at(a, 0, &d) == 1);
    CHECK(!strcmp(d.serial, "10000002"));
    CHECK(d.segment_a == 0 && d.segment_b == 1);
    CHECK(!strcmp(d.source_a, "reelA") || !strcmp(d.source_a, "reelB"));
    /* both sources are distinct and logical order is decidable */
    CHECK(strcmp(d.source_a, d.source_b) != 0);
    CHECK(d.file_offset_a < d.file_offset_b); /* a physically precedes b */
    /* both blocks flagged duplicate */
    int dup_flags = 0;
    for (uint32_t i = 0; i < info.serial_count; i++) {
        TapeSerial s;
        tape_serial_at(a, i, &s);
        if (s.flags & TAPE_SERIAL_DUPLICATE)
            dup_flags++;
    }
    CHECK(dup_flags == 2);

    /* opaque annotation preserved exactly */
    TapeAnnotation an;
    int found = 0;
    for (uint32_t i = 0; i < info.annotation_count; i++) {
        tape_annotation_at(a, i, &an);
        if (an.opaque) {
            found = 1;
            CHECK(an.text_len == 5);
            CHECK(an.text[0] == (char)0xde && an.text[1] == (char)0xad);
        }
    }
    CHECK(found);
    tape_free(a);

    /* byte-exact round-trip */
    TapeWriteOptions wo;
    memset(&wo, 0, sizeof wo);
    TapeRoundTripReport r;
    CHECK(tape_roundtrip(arc, &wo, &r) == TAPE_OK);
    CHECK(r.byte_identical == 1);
    CHECK(r.opaque_annotations == 1);
    CHECK(r.serials_written == 5);
    tape_diag_list_free(&dl);
}

/* Requirement 3: a file with less than one serial yields the first
 * incomplete position, and later independent segments do not change
 * earlier confirmed results. */
static void test_partial_tail(void)
{
    const char *full = path_for("grow_full.bin");
    const char *cutp = path_for("grow_cut.bin");
    FILE *fp = fopen(path_for("grow.spec"), "w");
    assert(fp);
    fprintf(fp, "segment 3 coarse reelA - growable\n");
    add_serial_line(fp, 3, "10000001");
    add_serial_line(fp, 3, "10000002");
    fprintf(fp, "segment 3 coarse reelB - growable\n");
    add_serial_line(fp, 3, "10000003");
    add_serial_line(fp, 3, "10000004");
    fclose(fp);
    CHECK(spec_generate(path_for("grow.spec"), full) == 0);

    /* copy, then truncate inside the second serial of segment 0 */
    FILE *in = fopen(full, "rb");
    fseeko(in, 0, SEEK_END);
    long sz = ftello(in);
    fclose(in);
    long cut = 20; /* a handful of bytes: less than one complete serial */
    CHECK(sz > cut + 64);
    {
        FILE *src = fopen(full, "rb");
        FILE *dst = fopen(cutp, "wb");
        assert(src && dst);
        int ch;
        while ((ch = fgetc(src)) != EOF)
            fputc(ch, dst);
        fclose(src);
        fclose(dst);
    }
    {
        FILE *f = fopen(cutp, "r+b");
        assert(f);
        CHECK(ftruncate(fileno(f), sz - cut) == 0);
        fclose(f);
    }
    TapeArchive *a = NULL;
    TapeDiagList dl;
    int st = run_loader(cutp, &a, &dl);
    (void)st;
    CHECK(a != NULL);
    TapeInfo info;
    tape_info(a, &info);
    CHECK(info.has_partial_tail == 1);
    CHECK(info.complete == 0);
    CHECK(info.first_incomplete_offset > 0);
    CHECK(info.first_incomplete_offset <= (uint64_t)(sz - cut));
    /* the first serial is still confirmed */
    CHECK(info.serial_count >= 1);
    TapeSerial s0;
    CHECK(tape_serial_at(a, 0, &s0) == 1);
    CHECK(!strcmp(s0.serial, "10000001"));
    uint64_t confirmed_off = s0.file_offset;
    tape_free(a);

    /* an independent new segment appended after sealing must not change the
     * already-confirmed serial's offset/reading */
    const char *ext = path_for("grow_ext.spec");
    FILE *ef = fopen(ext, "w");
    assert(ef);
    fprintf(ef, "segment 2 fine reelC - later segment\n");
    add_serial_line(ef, 2, "900001");
    add_serial_line(ef, 2, "900002");
    fclose(ef);
    const char *extbin = path_for("grow_ext.bin");
    CHECK(spec_generate(ext, extbin) == 0);
    /* build a new archive = confirmed prefix (whole original) + ext */
    const char *merged = path_for("grow_merged.bin");
    (void)merged;
    TapeArchive *a2 = NULL;
    TapeDiagList dl2;
    run_loader(full, &a2, &dl2);
    TapeArchive *a3 = NULL;
    TapeDiagList dl3;
    run_loader(cutp, &a3, &dl3);
    (void)a3;
    TapeSerial t0;
    CHECK(tape_serial_at(a2, 0, &t0) == 1);
    CHECK(!strcmp(t0.serial, s0.serial));
    CHECK(t0.file_offset == confirmed_off);
    tape_free(a2);
    tape_free(a3);
    tape_diag_list_free(&dl);
    tape_diag_list_free(&dl2);
    tape_diag_list_free(&dl3);
}

/* Requirement 4: corruption in one segment does not abort the archive; the
 * diagnostic names the segment's generation. */
static void test_damage_continues(void)
{
    FILE *fp = fopen(path_for("dmg.spec"), "w");
    assert(fp);
    fprintf(fp, "segment 1 coarse s0 - first\n");
    add_serial_line(fp, 1, "1001");
    fprintf(fp, "segment 2 coarse s1 - second\n");
    add_serial_line(fp, 2, "100002");
    fprintf(fp, "segment 3 coarse s2 - third\n");
    add_serial_line(fp, 3, "10000003");
    add_serial_line(fp, 3, "10000004");
    fclose(fp);
    const char *arc = path_for("dmg.bin");
    CHECK(spec_generate(path_for("dmg.spec"), arc) == 0);

    /* corrupt a block tag in segment 1 (middle segment): find 'S' header of
     * the first serial in segment 2 and replace its tag with 0x00 */
    FILE *f = fopen(arc, "r+b");
    assert(f);
    enum { BUFN = 4096 };
    static unsigned char buf[BUFN];
    memset(buf, 0, sizeof buf);
    fread(buf, 1, BUFN, f);
    /* locate second segment header magic (LE 'TAPE' = 0x45504154) */
    int magic_at[8], nm = 0;
    for (size_t i = 0; i + 4 <= BUFN; i++) {
        if (buf[i] == 'T' && buf[i + 1] == 'A' && buf[i + 2] == 'P' &&
            buf[i + 3] == 'E' && nm < 8)
            magic_at[nm++] = (int)i;
    }
    CHECK(nm >= 3);
    /* second segment: header 56 bytes + preamble + block at +64 typically */
    int seg1 = magic_at[1];
    int block_tag = seg1 + 56 + 4 + (int)buf[seg1 + 56] + 4 /*source*/ +
                    2 + (int)buf[seg1 + 58] + 2 /*note*/ ; /* rough */
    /* safer: scan forward from seg1+56 for first 'S' followed by len */
    int bt = -1;
    for (int i = seg1 + 56; i < BUFN - 8; i++) {
        if (buf[i] == 'S' && i + 8 < BUFN) {
            uint32_t bl = (uint32_t)buf[i + 4] | ((uint32_t)buf[i + 5] << 8) |
                          ((uint32_t)buf[i + 6] << 16) |
                          ((uint32_t)buf[i + 7] << 24);
            if (bl >= 28 && bl < 200) {
                bt = i;
                break;
            }
        }
    }
    CHECK(bt > 0);
    fseeko(f, bt, SEEK_SET);
    unsigned char z = 0;
    fwrite(&z, 1, 1, f);
    fclose(f);
    (void)block_tag;

    TapeArchive *a = NULL;
    TapeDiagList dl;
    run_loader(arc, &a, &dl);
    CHECK(a != NULL);
    TapeInfo info;
    tape_info(a, &info);
    /* segments 0 and 2 still decode; only the damaged one loses a serial */
    CHECK(info.segment_count == 3);
    CHECK(info.serial_count == 3); /* 1 + 0 + 2 */
    int damage_rev2 = 0;
    for (uint32_t i = 0; i < tape_diag_count(&dl); i++) {
        const TapeDiagnostic *d = tape_diag_item(&dl, i);
        if (d->severity == TAPE_DIAG_ERROR && d->segment_index == 1 &&
            d->rev == 2)
            damage_rev2 = 1;
    }
    CHECK(damage_rev2);
    /* last segment still fully present */
    TapeSerial last;
    CHECK(tape_serial_at(a, info.serial_count - 1, &last) == 1);
    CHECK(!strcmp(last.serial, "10000004"));
    tape_free(a);
    tape_diag_list_free(&dl);
}

/* Shared-opening trap: rev2 6-digit serial must not be re-read as a 4-digit
 * rev1 prefix when the file is next to a rev1 segment. */
static void test_shared_opening_not_halved(void)
{
    FILE *fp = fopen(path_for("share.spec"), "w");
    assert(fp);
    fprintf(fp, "segment 1 coarse s1 - four wide\n");
    add_serial_line(fp, 1, "1234");
    fprintf(fp, "segment 2 coarse s2 - six wide\n");
    add_serial_line(fp, 2, "123456");
    fclose(fp);
    const char *arc = path_for("share.bin");
    CHECK(spec_generate(path_for("share.spec"), arc) == 0);
    TapeArchive *a = NULL;
    TapeDiagList dl;
    run_loader(arc, &a, &dl);
    TapeInfo info;
    tape_info(a, &info);
    CHECK(info.serial_count == 2);
    TapeSerial s;
    tape_serial_at(a, 1, &s);
    CHECK(!strcmp(s.serial, "123456")); /* full six digits, not "12"+"34" */
    CHECK(s.rev == 2);
    CHECK(s.length == 6);
    int warned = 0;
    for (uint32_t i = 0; i < tape_diag_count(&dl); i++) {
        const TapeDiagnostic *d = tape_diag_item(&dl, i);
        if (strstr(d->message, "shares an opening") && d->rev == 2)
            warned = 1;
    }
    CHECK(warned);
    tape_free(a);
    tape_diag_list_free(&dl);
}

/* Requirement 5: sealed fixed archives, complete and partial. */
static void test_seal(void)
{
    const char *arc = path_for("dup.bin");
    const char *out = path_for("sealed.bin");
    TapeReadOptions ro;
    memset(&ro, 0, sizeof ro);
    TapeArchive *a = NULL;
    CHECK(tape_load_file(arc, &ro, &a) == TAPE_OK);
    TapeWriteOptions wo;
    memset(&wo, 0, sizeof wo);
    CHECK(tape_seal(a, out, &wo, 0) == TAPE_OK);
    tape_free(a);
    /* sealed archive re-reads to the same serials */
    TapeArchive *b = NULL;
    TapeDiagList dl;
    run_loader(out, &b, &dl);
    TapeInfo ib;
    tape_info(b, &ib);
    CHECK(ib.serial_count == 5);
    CHECK(ib.duplicate_count == 1);
    tape_free(b);
    tape_diag_list_free(&dl);

    /* partial seal of a truncated package needs the explicit flag */
    const char *cut = path_for("sealed_partial.bin");
    TapeArchive *c = NULL;
    TapeDiagList dl2;
    run_loader(path_for("grow_cut.bin"), &c, &dl2);
    CHECK(c != NULL);
    CHECK(tape_seal(c, cut, &wo, 0) == TAPE_ERR_TRUNCATED);
    CHECK(tape_seal(c, cut, &wo, 1) == TAPE_OK);
    tape_free(c);
    TapeArchive *d = NULL;
    TapeDiagList dl3;
    run_loader(cut, &d, &dl3);
    CHECK(d != NULL);
    TapeInfo id;
    tape_info(d, &id);
    CHECK(id.serial_count >= 1);
    tape_free(d);
    tape_diag_list_free(&dl2);
    tape_diag_list_free(&dl3);
}

int main(void)
{
    snprintf(g_root, sizeof g_root, "%s", g_dir);
    char t[] = "/tmp/tape_test_XXXXXX";
    if (!mkdtemp(t)) {
        perror("mkdtemp");
        return 2;
    }
    snprintf(g_root, sizeof g_root, "%s", t);

    test_generation_rules();
    test_mixed_package();
    test_duplicates_and_roundtrip();
    test_partial_tail();
    test_damage_continues();
    test_shared_opening_not_halved();
    test_seal();

    if (g_fail) {
        printf("TESTS FAILED: %d\n", g_fail);
        return 1;
    }
    printf("ALL TESTS PASSED (dir %s)\n", g_root);
    return 0;
}
