/*
 * zarc.c - command line front end for the ZARC library.
 *
 * Usage:
 *   zarc pack   [-L 0..9] <dir> <archive.zarc>
 *   zarc unpack [-opts] <archive.zarc> <dest-dir>
 *   zarc list   <archive.zarc>
 *   zarc test   [-opts] <archive.zarc>
 *   zarc selftest
 */
#include "zarc.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void usage(FILE *f)
{
    fprintf(f,
        "zarc - safe custom archive tool\n"
        "usage:\n"
        "  zarc pack   [-L level] <dir> <archive>\n"
        "  zarc unpack [options] <archive> <dest-dir>\n"
        "  zarc list   <archive>\n"
        "  zarc test   [options] <archive>\n"
        "  zarc selftest\n"
        "options (unpack/test):\n"
        "  --max-archive <bytes>      --max-total <bytes>\n"
        "  --max-entry <bytes>        --max-ratio <n>\n"
        "  --max-entries <n>          --max-path <bytes>\n");
}

static int parse_u64(const char *s, uint64_t *out)
{
    if (!s || !*s)
        return -1;
    char *end = NULL;
    unsigned long long v = strtoull(s, &end, 10);
    if (*end != '\0')
        return -1;
    *out = (uint64_t)v;
    return 0;
}

static int parse_u32(const char *s, uint32_t *out)
{
    uint64_t v;
    if (parse_u64(s, &v) != 0 || v > UINT32_MAX)
        return -1;
    *out = (uint32_t)v;
    return 0;
}

static int apply_limit_flag(const char *flag, const char *val,
                            zarc_limits_t *lim)
{
    if (strcmp(flag, "--max-archive") == 0)
        return parse_u64(val, &lim->max_archive_size);
    if (strcmp(flag, "--max-total") == 0)
        return parse_u64(val, &lim->max_total_uncompressed);
    if (strcmp(flag, "--max-entry") == 0)
        return parse_u64(val, &lim->max_entry_size);
    if (strcmp(flag, "--max-ratio") == 0)
        return parse_u64(val, &lim->max_compression_ratio);
    if (strcmp(flag, "--max-entries") == 0)
        return parse_u32(val, &lim->max_entries);
    if (strcmp(flag, "--max-path") == 0)
        return parse_u32(val, &lim->max_path_len);
    return -1;
}

int main(int argc, char **argv)
{
    char err[512];
    err[0] = 0;

    if (argc < 2) {
        usage(stderr);
        return 2;
    }
    const char *cmd = argv[1];

    if (strcmp(cmd, "selftest") == 0) {
        int rc = zarc_selftest(err, sizeof(err));
        if (rc != ZARC_OK) {
            fprintf(stderr, "selftest FAILED: %s\n", err);
            return 1;
        }
        printf("selftest OK\n");
        return 0;
    }

    if (strcmp(cmd, "pack") == 0) {
        int level = 6;
        int i = 2;
        if (i < argc && strcmp(argv[i], "-L") == 0) {
            if (i + 1 >= argc) { usage(stderr); return 2; }
            level = atoi(argv[i + 1]);
            if (level < 0 || level > 9) {
                fprintf(stderr, "level must be 0..9\n");
                return 2;
            }
            i += 2;
        }
        if (i + 2 > argc) { usage(stderr); return 2; }
        const char *dir = argv[i];
        const char *arc = argv[i + 1];
        int rc = zarc_pack(dir, arc, level, err, sizeof(err));
        if (rc != ZARC_OK) {
            fprintf(stderr, "pack failed [%s]: %s\n",
                    zarc_strerror(rc), err);
            return 1;
        }
        printf("packed '%s' -> '%s'\n", dir, arc);
        return 0;
    }

    if (strcmp(cmd, "unpack") == 0 || strcmp(cmd, "test") == 0) {
        zarc_limits_t lim;
        zarc_default_limits(&lim);
        int i = 2;
        while (i < argc && argv[i][0] == '-' && argv[i][1] == '-') {
            if (i + 1 >= argc ||
                apply_limit_flag(argv[i], argv[i + 1], &lim) != 0) {
                usage(stderr);
                return 2;
            }
            i += 2;
        }
        if (strcmp(cmd, "unpack") == 0) {
            if (i + 2 > argc) { usage(stderr); return 2; }
            int rc = zarc_unpack(argv[i], argv[i + 1], &lim,
                                 err, sizeof(err));
            if (rc != ZARC_OK) {
                fprintf(stderr, "unpack failed [%s]: %s\n",
                        zarc_strerror(rc), err);
                return 1;
            }
            printf("unpacked '%s' -> '%s'\n", argv[i], argv[i + 1]);
            return 0;
        }
        if (i + 1 > argc) { usage(stderr); return 2; }
        int rc = zarc_test_archive(argv[i], &lim, err, sizeof(err));
        if (rc != ZARC_OK) {
            fprintf(stderr, "test failed [%s]: %s\n",
                    zarc_strerror(rc), err);
            return 1;
        }
        printf("archive OK: %s\n", argv[i]);
        return 0;
    }

    if (strcmp(cmd, "list") == 0) {
        if (argc != 3) { usage(stderr); return 2; }
        int rc = zarc_list_archive(argv[2], stdout, err, sizeof(err));
        if (rc != ZARC_OK) {
            fprintf(stderr, "list failed [%s]: %s\n",
                    zarc_strerror(rc), err);
            return 1;
        }
        return 0;
    }

    usage(stderr);
    return 2;
}
