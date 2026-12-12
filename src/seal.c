/* seal.c — produce fixed archives (complete and partially missing). */
#include "tape_internal.h"
#include <stdio.h>

TapeStatus tape_seal(const TapeArchive *a, const char *path,
                     const TapeWriteOptions *opts, int include_partial)
{
    if (!a || !path)
        return TAPE_ERR_ARG;
    if (a->info.has_partial_tail && !include_partial)
        return TAPE_ERR_TRUNCATED; /* caller must ask explicitly */

    TapeWriter *w = tape_writer_new(opts);
    if (!w)
        return TAPE_ERR_NO_MEMORY;
    TapeStatus st = TAPE_OK;
    for (uint32_t i = 0; i < a->seg_count; i++) {
        const StoredSegment *sg = &a->segs[i];
        const TapeSegment *d = &sg->desc;
        char note[128];
        snprintf(note, sizeof note, "%s", d->note);
        /* A partially present segment gets a note marking where it stops.
         * The note travels with the sealed archive so a later reader can
         * locate the first incomplete byte without re-deriving it. */
        if ((d->flags & TAPE_SEG_DAMAGED) || sg->block_n == 0) {
            if (a->info.has_partial_tail &&
                a->info.first_incomplete_segment == i) {
                char extra[96];
                snprintf(extra, sizeof extra, "partial_off=%llu",
                         (unsigned long long)a->info.first_incomplete_offset);
                if (note[0]) {
                    size_t l = strlen(note);
                    snprintf(note + l, sizeof note - l, " %s", extra);
                } else {
                    snprintf(note, sizeof note, "%s", extra);
                }
            }
        }
        st = tape_writer_begin_segment(w, d->rev, d->density, d->source,
                                       d->flags & SEG_FLAG_KNOWN, note);
        if (st != TAPE_OK)
            break;
        for (uint32_t j = 0; j < sg->block_n; j++) {
            const BlockRef *b = &sg->blocks[j];
            st = tape_writer_raw_block(w, b->tag, b->body_len, b->body);
            if (st != TAPE_OK)
                break;
        }
        if (st != TAPE_OK)
            break;
        st = tape_writer_end_segment(w);
        if (st != TAPE_OK)
            break;
    }
    if (st == TAPE_OK)
        st = tape_writer_write_file(w, path);
    tape_writer_free(w);
    return st;
}
