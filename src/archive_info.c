/* archive_info.c — public inspection accessors. */
#include "tape_internal.h"

void tape_info(const TapeArchive *arch, TapeInfo *out)
{
    if (!arch || !out)
        return;
    *out = arch->info;
    out->segment_count = arch->seg_count;
    out->serial_count = arch->all_count;
    out->annotation_count = arch->all_ann_count;
    out->duplicate_count = arch->dup_count;
}

int tape_serial_at(const TapeArchive *arch, uint32_t index, TapeSerial *out)
{
    if (!arch || !out || index >= arch->all_count)
        return 0;
    *out = arch->all_serials[index];
    return 1;
}

int tape_annotation_at(const TapeArchive *arch, uint32_t index,
                       TapeAnnotation *out)
{
    if (!arch || !out || index >= arch->all_ann_count)
        return 0;
    *out = arch->all_anns[index];
    return 1;
}

int tape_duplicate_at(const TapeArchive *arch, uint32_t index,
                      TapeDuplicate *out)
{
    if (!arch || !out || index >= arch->dup_count)
        return 0;
    *out = arch->dups[index];
    return 1;
}

int tape_segment_count(const TapeArchive *arch)
{
    return arch ? (int)arch->seg_count : 0;
}

int tape_segment_at(const TapeArchive *arch, uint32_t index, TapeSegment *out)
{
    if (!arch || !out || index >= arch->seg_count)
        return 0;
    *out = arch->segs[index].desc;
    /* descriptor counters were reset before decode; report actual counts */
    out->serial_count = arch->segs[index].desc.serial_count;
    out->annotation_count = arch->segs[index].desc.annotation_count;
    out->block_count = arch->segs[index].block_n;
    return 1;
}
