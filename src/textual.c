/* textual.c — human/machine readable report formatting. */
#include "tape_internal.h"
#include <stdio.h>

/* Compact status vocabulary used by the CLI and reports. */
static const char *flag_words(uint16_t f, char *buf, size_t n)
{
    size_t p = 0;
    buf[0] = '\0';
    struct {
        uint16_t bit;
        const char *name;
    } tab[] = {
        {TAPE_SERIAL_LEADING_ZERO, "leading-zero"},
        {TAPE_SERIAL_PADDED, "padded"},
        {TAPE_SERIAL_DUPLICATE, "duplicate"},
        {TAPE_SERIAL_CHECK_FAIL, "check-fail"},
    };
    for (size_t i = 0; i < sizeof tab / sizeof tab[0]; i++) {
        if (f & tab[i].bit) {
            size_t l = strlen(tab[i].name);
            if (p && p + 1 < n)
                buf[p++] = ',';
            if (p + l >= n)
                break;
            memcpy(buf + p, tab[i].name, l);
            p += l;
            buf[p] = '\0';
        }
    }
    return buf;
}

/* Append one decoded serial as a tab-separated line:
 *  serial rev density source segment block file_offset len bits=[s,e)
 */
int tape_format_serial(const TapeSerial *s, char *buf, size_t n)
{
    if (!s || !buf)
        return -1;
    char fw[64];
    uint8_t f = (uint8_t)s->flags;
    return snprintf(buf, n,
                    "%s\trev%u\t%s\t%s\tseg=%u\tblk=%u\toff=%llu\tlen=%llu\t"
                    "bits=[%llu,%llu)\tflags=%s",
                    s->serial, (unsigned)s->rev, tape_density_str(s->density),
                    s->source, (unsigned)s->segment_index,
                    (unsigned)s->block_index,
                    (unsigned long long)s->file_offset,
                    (unsigned long long)s->length,
                    (unsigned long long)s->bits.start_bit,
                    (unsigned long long)s->bits.end_bit,
                    flag_words(f, fw, sizeof fw));
}

int tape_format_diagnostic(const TapeDiagnostic *d, char *buf, size_t n)
{
    if (!d || !buf)
        return -1;
    const char *sev = d->severity == TAPE_DIAG_ERROR   ? "error"
                      : d->severity == TAPE_DIAG_WARN ? "warn"
                                                      : "info";
    char revbuf[8];
    if (d->rev >= 1 && d->rev <= 4)
        snprintf(revbuf, sizeof revbuf, "rev%d", d->rev);
    else
        snprintf(revbuf, sizeof revbuf, "rev?");
    return snprintf(buf, n, "%s\t%s\t%s\tseg=%d\t" "off=%llu\t%s\t%s", sev,
                    tape_status_str(d->code), revbuf, d->segment_index,
                    (unsigned long long)d->offset,
                    d->field[0] ? d->field : "-", d->message);
}

int tape_format_segment(const TapeSegment *s, char *buf, size_t n)
{
    if (!s || !buf)
        return -1;
    return snprintf(buf, n,
                    "seg=%u\trev%u\t%s\tsource=%s\tnote=%s\toff=%llu\t"
                    "data=%llu\tlen=%llu\tblocks=%llu\tserials=%u\tanns=%u\t"
                    "flags=0x%x",
                    (unsigned)s->index, (unsigned)s->rev,
                    tape_density_str(s->density), s->source, s->note,
                    (unsigned long long)s->file_offset,
                    (unsigned long long)s->data_offset,
                    (unsigned long long)s->length,
                    (unsigned long long)s->block_count,
                    (unsigned)s->serial_count, (unsigned)s->annotation_count,
                    (unsigned)s->flags);
}

int tape_format_info(const TapeInfo *i, char *buf, size_t n)
{
    if (!i || !buf)
        return -1;
    return snprintf(buf, n,
                    "segments=%u\tserials=%u\tdiagnostics=%u\tduplicates=%u\t"
                    "annotations=%u\trevs=0x%x\tfile_size=%llu\tdata_bits=%llu\t"
                    "complete=%d\tpartial=%d\tfirst_incomplete_off=%llu\t"
                    "first_incomplete_bit=%llu\tfirst_incomplete_seg=%u\t"
                    "reserved_tail=%llu",
                    i->segment_count, i->serial_count, i->diagnostic_count,
                    i->duplicate_count, i->annotation_count, i->revs_seen,
                    (unsigned long long)i->file_size,
                    (unsigned long long)i->data_bits, i->complete,
                    i->has_partial_tail,
                    (unsigned long long)i->first_incomplete_offset,
                    (unsigned long long)i->first_incomplete_bit,
                    i->first_incomplete_segment,
                    (unsigned long long)i->reserved_tail_bytes);
}

/* Generic report builder: lines preceded by a one-word kind so tests and
 * the CLI can parse without guessing. */
int tape_write_report(const TapeArchive *a, FILE *fp)
{
    return tape_write_report_with_diags(a, NULL, fp);
}

int tape_write_report_with_diags(const TapeArchive *a,
                                 const TapeDiagList *diags, FILE *fp)
{
    if (!a || !fp)
        return -1;
    TapeInfo info;
    tape_info(a, &info);
    if (diags)
        info.diagnostic_count = tape_diag_count(diags);
    char line[512];
    tape_format_info(&info, line, sizeof line);
    fprintf(fp, "INFO\t%s\n", line);
    if (diags) {
        for (uint32_t i = 0; i < tape_diag_count(diags); i++) {
            tape_format_diagnostic(tape_diag_item(diags, i), line, sizeof line);
            fprintf(fp, "DIAG\t%s\n", line);
        }
    }
    for (uint32_t i = 0; i < info.segment_count; i++) {
        TapeSegment s;
        tape_segment_at(a, i, &s);
        tape_format_segment(&s, line, sizeof line);
        fprintf(fp, "SEG\t%s\n", line);
    }
    for (uint32_t i = 0; i < info.serial_count; i++) {
        TapeSerial s;
        tape_serial_at(a, i, &s);
        tape_format_serial(&s, line, sizeof line);
        fprintf(fp, "SERIAL\t%s\n", line);
    }
    for (uint32_t i = 0; i < info.annotation_count; i++) {
        TapeAnnotation an;
        tape_annotation_at(a, i, &an);
        fprintf(fp, "ANNOT\tseg=%u\toff=%llu\tlen=%u\topaque=%u\ttext=%s\n",
                an.segment_index, (unsigned long long)an.file_offset,
                an.text_len, an.opaque, an.text ? an.text : "");
    }
    for (uint32_t i = 0; i < info.duplicate_count; i++) {
        TapeDuplicate d;
        tape_duplicate_at(a, i, &d);
        fprintf(fp,
                "DUP\t%s\tseg=%u/%u\tsource=%s/%s\toff=%llu/%llu"
                "\torder=%s\n",
                d.serial, d.segment_a, d.segment_b, d.source_a, d.source_b,
                (unsigned long long)d.file_offset_a,
                (unsigned long long)d.file_offset_b,
                d.file_offset_a <= d.file_offset_b ? "a-then-b" : "b-then-a");
    }
    return ferror(fp) ? -1 : 0;
}
