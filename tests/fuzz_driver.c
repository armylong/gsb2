/*
 * fuzz_driver.c - structure-aware fuzzing entry point.
 *
 * Drives the full decode path through the public API with tight resource
 * limits, so any malformed/corrupt input must produce an error code rather
 * than a crash, hang, or out-of-bounds access.  Run under ASan/UBSan:
 *
 *   make fuzz && ./zarc-fuzz <corrupt-file>
 */
#include "zarc.h"

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static uint8_t *read_all(FILE *f, size_t *out_len)
{
    size_t cap = 1u << 16, len = 0;
    uint8_t *buf = (uint8_t *)malloc(cap);
    if (!buf)
        return NULL;
    for (;;) {
        if (len == cap) {
            cap *= 2;
            uint8_t *nb = (uint8_t *)realloc(buf, cap);
            if (!nb) { free(buf); return NULL; }
            buf = nb;
        }
        size_t got = fread(buf + len, 1, cap - len, f);
        if (got == 0)
            break;
        len += got;
    }
    *out_len = len;
    return buf;
}

int LLVMFuzzerTestOneInput(const uint8_t *data, size_t size)
{
    char path[] = "/tmp/zarc-fuzz-XXXXXX";
    int fd = mkstemp(path);
    if (fd < 0)
        return 0;
    FILE *f = fdopen(fd, "wb+");
    if (!f) { close(fd); unlink(path); return 0; }
    if (size > 0)
        fwrite(data, 1, size, f);
    fclose(f);

    zarc_limits_t lim;
    zarc_default_limits(&lim);
    lim.max_archive_size = 1u << 20;
    lim.max_total_uncompressed = 4u << 20;
    lim.max_total_compressed = 1u << 20;
    lim.max_entry_size = 1u << 20;
    lim.max_compression_ratio = 64;
    lim.max_entries = 1024;

    char err[256];
    FILE *devnull = fopen("/dev/null", "w");
    (void)zarc_list_archive(path, devnull, err, sizeof(err));
    (void)zarc_test_archive(path, &lim, err, sizeof(err));
    if (devnull)
        fclose(devnull);
    unlink(path);
    return 0;
}

int main(int argc, char **argv)
{
    FILE *in = stdin;
    if (argc > 1) {
        in = fopen(argv[1], "rb");
        if (!in) { fprintf(stderr, "cannot open %s\n", argv[1]); return 2; }
    }
    size_t len;
    uint8_t *buf = read_all(in, &len);
    if (!buf)
        return 2;
    int rc = LLVMFuzzerTestOneInput(buf, len);
    free(buf);
    if (in != stdin)
        fclose(in);
    return rc;
}
