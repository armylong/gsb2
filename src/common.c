/* common.c — CRC, generation rules, diagnostics, small helpers. */
#include "tape_internal.h"
#include <stdarg.h>
#include <stdio.h>

/* ---- CRC-32 ----------------------------------------------------------- */
uint32_t tape_crc32_cont(uint32_t crc, const void *data, size_t len)
{
    const uint8_t *p = (const uint8_t *)data;
    crc = ~crc;
    for (size_t i = 0; i < len; i++) {
        crc ^= p[i];
        for (int b = 0; b < 8; b++) {
            uint32_t mask = (uint32_t)-(int32_t)(crc & 1u);
            crc = (crc >> 1) ^ (0xEDB88320u & mask);
        }
    }
    return ~crc;
}

uint32_t tape_crc32(const void *data, size_t len)
{
    return tape_crc32_cont(0u, data, len);
}

/* ---- generation rules ------------------------------------------------- */
static const TapeRevRule k_rules[] = {
    {0, 0, 0, 0, 0},                              /* unused */
    {TAPE_REV1, 4, 97, 1, 0},                      /* rev1: 4 digits, mod97 */
    {TAPE_REV2, 6, 11, 1, 0},                      /* rev2: 6 digits, mod11 */
    {TAPE_REV3, 8, 97, 0, 0},                      /* rev3: 8, no lead zero */
    {TAPE_REV4, 10, 97, 0, 1},                     /* rev4: 10, end pad ok */
};

const TapeRevRule *tape_rev_rule(int rev)
{
    if (rev < TAPE_REV1 || rev > TAPE_REV4)
        return NULL;
    return &k_rules[rev];
}

static int all_digits(const char *d, uint32_t len)
{
    if (len == 0)
        return 0;
    for (uint32_t i = 0; i < len; i++)
        if (d[i] < '0' || d[i] > '9')
            return 0;
    return 1;
}

uint64_t tape_digits_value(const char *digits, uint32_t len)
{
    uint64_t v = 0;
    for (uint32_t i = 0; i < len; i++) {
        uint64_t nv = v * 10u + (uint64_t)(digits[i] - '0');
        if (nv / 10u != v) /* overflow */
            return UINT64_MAX;
        v = nv;
    }
    return v;
}

int tape_is_prefix(const char *shorter, uint32_t slen, const char *longer,
                   uint32_t llen)
{
    if (slen == 0 || slen >= llen)
        return 0;
    return memcmp(shorter, longer, slen) == 0;
}

uint32_t tape_rev_expected_check(int rev, const char *digits, uint32_t len)
{
    const TapeRevRule *r = tape_rev_rule(rev);
    if (!r)
        return 0;
    uint64_t v = tape_digits_value(digits, len);
    if (v == UINT64_MAX)
        return 0;
    /* Shift_hint: the residue is the value folded into the generation's
     * modulus, plus the digit width (so rev width changes the residue even
     * when the numeric value is shared — this is the trap that made the
     * legacy tool halve a rev3 serial using a rev2 length). */
    return (uint32_t)((v + (uint64_t)len) % r->check_base);
}

/* Returns 0 or TAPE_SERIAL_* violation bit(s).  `pad_len` counts stripped
 * end-alignment padding bytes that the reader observed before the digits. */
int tape_rev_check_serial(int rev, const char *digits, uint32_t len,
                          uint32_t pad_len, char *why, size_t why_len)
{
    const TapeRevRule *r = tape_rev_rule(rev);
    if (why && why_len)
        why[0] = '\0';
    if (!r) {
        if (why && why_len)
            snprintf(why, why_len, "unknown generation %d", rev);
        return TAPE_SERIAL_CHECK_FAIL;
    }
    if (!all_digits(digits, len)) {
        if (why && why_len)
            snprintf(why, why_len, "non-digit in serial");
        return TAPE_SERIAL_CHECK_FAIL;
    }
    if (len != r->width) {
        if (why && why_len)
            snprintf(why, why_len,
                     "%s serial must be %u digits, saw %u (width mismatch)",
                     tape_rev_str(rev), (unsigned)r->width, (unsigned)len);
        return TAPE_SERIAL_CHECK_FAIL;
    }
    if (!r->allow_leading_zero && digits[0] == '0') {
        if (why && why_len)
            snprintf(why, why_len,
                     "%s forbids leading zero (serial %.*s)", tape_rev_str(rev),
                     (int)len, digits);
        return TAPE_SERIAL_LEADING_ZERO;
    }
    if (pad_len && !r->allow_end_padding) {
        if (why && why_len)
            snprintf(why, why_len,
                     "%s forbids end-alignment padding (%u bytes)",
                     tape_rev_str(rev), (unsigned)pad_len);
        return TAPE_SERIAL_PADDED;
    }
    if (pad_len && r->allow_end_padding) {
        if (why && why_len)
            snprintf(why, why_len, "end-aligned padding stripped (%u bytes)",
                     (unsigned)pad_len);
        return TAPE_SERIAL_PADDED;
    }
    return 0;
}

/* ---- diagnostic emission --------------------------------------------- */
void tape_emit(const TapeReadOptions *opts, TapeStatus code, TapeSeverity sev,
               int rev, int density, int segment_index, uint64_t offset,
               const char *field, const char *fmt, ...)
{
    if (!opts || !opts->diag)
        return;
    TapeDiagnostic d;
    memset(&d, 0, sizeof d);
    d.code = code;
    d.severity = sev;
    d.rev = rev;
    d.density = density;
    d.segment_index = segment_index;
    d.offset = offset;
    if (field)
        snprintf(d.field, sizeof d.field, "%s", field);
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(d.message, sizeof d.message, fmt, ap);
    va_end(ap);
    opts->diag(opts->diag_user, &d);
}

/* ---- status strings --------------------------------------------------- */
const char *tape_status_str(TapeStatus st)
{
    switch (st) {
    case TAPE_OK: return "ok";
    case TAPE_ERR_ARG: return "bad-argument";
    case TAPE_ERR_IO: return "io-error";
    case TAPE_ERR_FORMAT: return "format-error";
    case TAPE_ERR_TRUNCATED: return "truncated";
    case TAPE_ERR_NO_MEMORY: return "out-of-memory";
    case TAPE_ERR_RANGE: return "out-of-range";
    case TAPE_ERR_DAMAGED: return "damaged";
    default: return "unknown";
    }
}

const char *tape_rev_str(int rev)
{
    switch (rev) {
    case TAPE_REV1: return "rev1";
    case TAPE_REV2: return "rev2";
    case TAPE_REV3: return "rev3";
    case TAPE_REV4: return "rev4";
    default: return "rev?";
    }
}

const char *tape_density_str(int density)
{
    switch (density) {
    case TAPE_DENSITY_COARSE: return "coarse";
    case TAPE_DENSITY_FINE: return "fine";
    default: return "?";
    }
}

/* ---- diagnostic list sink -------------------------------------------- */
static void diag_list_push(TapeDiagList *l, const TapeDiagnostic *d)
{
    if (l->count == l->cap) {
        size_t ncap = l->cap ? l->cap * 2 : 16;
        TapeDiagnostic *ni = realloc(l->items, ncap * sizeof *ni);
        if (!ni)
            return; /* silently drop when out of memory; diagnostics best effort */
        l->items = ni;
        l->cap = ncap;
    }
    l->items[l->count++] = *d;
    if (d->code == TAPE_ERR_TRUNCATED) {
        l->has_partial = 1;
        l->partial_offset = d->offset;
    }
}

static void diag_list_cb(void *user, const TapeDiagnostic *d)
{
    diag_list_push((TapeDiagList *)user, d);
}

TapeDiagFn tape_diag_list_sink(TapeDiagList *l)
{
    l->count = 0;
    return diag_list_cb;
}

void tape_diag_list_init(TapeDiagList *l)
{
    memset(l, 0, sizeof *l);
}

void tape_diag_list_free(TapeDiagList *l)
{
    free(l->items);
    memset(l, 0, sizeof *l);
}

uint32_t tape_diag_count(const TapeDiagList *l)
{
    return l ? (uint32_t)l->count : 0;
}

const TapeDiagnostic *tape_diag_item(const TapeDiagList *l, uint32_t i)
{
    if (!l || i >= l->count)
        return NULL;
    return &l->items[i];
}
