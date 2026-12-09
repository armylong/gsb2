/*
 * fs.h - filesystem traversal, safe path handling and rollback helpers.
 *
 * Everything here is POSIX (dirent/stat/unistd); no third-party libraries.
 */
#ifndef ZARC_FS_H
#define ZARC_FS_H

#include <stdint.h>
#include <sys/types.h>
#include "zarc.h"

typedef struct zentry {
    char *path;        /* archive-relative path, NUL terminated */
    uint32_t path_len; /* length excluding the NUL terminator */
    uint8_t type;      /* ZARC_TYPE_FILE / ZARC_TYPE_DIR */
    uint16_t mode;     /* permission bits */
    uint64_t size;     /* regular file size in bytes (0 for dirs) */
} zentry_t;

typedef struct zentry_list {
    zentry_t *items;
    size_t count;
    size_t cap;
} zentry_list_t;

/* Recursively collect regular files and directories under root_dir.
 * Symlinks and special files are skipped.  Returns ZARC_E_LIMIT if the
 * configured entry count is exceeded. */
int zc_fs_collect(const char *root_dir, zentry_list_t *list,
                  uint32_t max_entries, char *errbuf, size_t errbuf_size);
void zc_fs_list_free(zentry_list_t *list);

/* Reject absolute paths, path traversal (".."), backslashes, NUL bytes,
 * empty components and over-long names.  The accepted set is deliberately
 * conservative so the same archive is safe on POSIX and Windows. */
int zc_validate_relpath(const uint8_t *path, uint32_t len,
                        const zarc_limits_t *limits);

/* Join a validated relative path under root into dst. */
int zc_join_path(char *dst, size_t dst_size, const char *root,
                 const uint8_t *rel, uint32_t rel_len);

/* mkdir -p on an absolute path. */
int zc_mkdir_p(const char *path, uint16_t mode);

/* Rollback bookkeeping: paths created during extraction. */
typedef struct zc_created_entry {
    char *path;
    int is_dir;
} zc_created_entry_t;

typedef struct zc_created {
    zc_created_entry_t *items;
    size_t count;
    size_t cap;
} zc_created_t;

int zc_created_add(zc_created_t *c, const char *path, int is_dir);
/* Remove every recorded path (files first, then dirs in reverse order). */
void zc_created_rollback(zc_created_t *c);
void zc_created_reset(zc_created_t *c);

#endif /* ZARC_FS_H */
