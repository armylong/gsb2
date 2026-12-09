/*
 * fs.c - see fs.h.
 */
#include "fs.h"
#include "util.h"

#include <dirent.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

/* ------------------------------------------------------------------ */
/* path validation                                                    */
/* ------------------------------------------------------------------ */

int zc_validate_relpath(const uint8_t *path, uint32_t len,
                        const zarc_limits_t *limits)
{
    if (len == 0 || len >= limits->max_path_len)
        return ZARC_E_PATH;

    uint32_t components = 0;
    uint32_t comp_start = 0;

    /* No leading separator / drive letter / UNC style prefix. */
    if (path[0] == '/' || path[0] == '\\' ||
        ((len >= 2 && path[1] == ':')))
        return ZARC_E_PATH;

    for (uint32_t i = 0; i <= len; i++) {
        uint8_t ch = (i == len) ? '/' : path[i];
        if (i < len && ch == 0)
            return ZARC_E_PATH;          /* embedded NUL */
        if (ch == '\\')
            return ZARC_E_PATH;          /* Windows separator not allowed */

        if (ch == '/' || i == len) {
            uint32_t comp_len = i - comp_start;
            if (comp_len == 0)
                return ZARC_E_PATH;      /* empty component, incl. trailing / */
            if (comp_len > ZARC_DEFAULT_MAX_NAME_COMPONENT)
                return ZARC_E_PATH;
            if (comp_len == 1 && path[comp_start] == '.')
                return ZARC_E_PATH;
            if (comp_len == 2 && path[comp_start] == '.' &&
                path[comp_start + 1] == '.')
                return ZARC_E_PATH;      /* ".." anywhere is rejected */
            components++;
            if (components > limits->max_path_components)
                return ZARC_E_LIMIT;
            comp_start = i + 1;
        }
    }
    return ZARC_OK;
}

int zc_join_path(char *dst, size_t dst_size, const char *root,
                 const uint8_t *rel, uint32_t rel_len)
{
    size_t root_len = strlen(root);
    int need_sep = (root_len > 0 && root[root_len - 1] != '/');
    size_t total = root_len + (size_t)need_sep + rel_len + 1u;
    if (total > dst_size)
        return ZARC_E_LIMIT;

    size_t off = 0;
    memcpy(dst, root, root_len);
    off = root_len;
    if (need_sep)
        dst[off++] = '/';
    memcpy(dst + off, rel, rel_len);
    off += rel_len;
    dst[off] = '\0';
    return ZARC_OK;
}

/* ------------------------------------------------------------------ */
/* directory creation / rollback                                      */
/* ------------------------------------------------------------------ */

int zc_mkdir_p(const char *path, uint16_t mode)
{
    size_t len = strlen(path);
    if (len == 0 || len > ZARC_DEFAULT_MAX_PATH_LEN * 2u)
        return ZARC_E_PATH;

    char *tmp = (char *)malloc(len + 1);
    if (!tmp)
        return ZARC_E_MEMORY;
    memcpy(tmp, path, len + 1);

    int rc = ZARC_OK;
    for (char *p = tmp + 1; *p; p++) {
        if (*p != '/')
            continue;
        *p = '\0';
        if (mkdir(tmp, (mode_t)mode) != 0 && errno != EEXIST) {
            rc = ZARC_E_IO;
            break;
        }
        *p = '/';
    }
    if (rc == ZARC_OK && mkdir(tmp, (mode_t)mode) != 0 && errno != EEXIST)
        rc = ZARC_E_IO;

    free(tmp);
    return rc;
}

int zc_created_add(zc_created_t *c, const char *path, int is_dir)
{
    if (c->count == c->cap) {
        size_t ncap = c->cap ? c->cap * 2 : 16;
        if (ncap < c->cap)
            return ZARC_E_LIMIT;
        zc_created_entry_t *ni = (zc_created_entry_t *)realloc(
            c->items, ncap * sizeof(*ni));
        if (!ni)
            return ZARC_E_MEMORY;
        c->items = ni;
        c->cap = ncap;
    }
    char *dup = strdup(path);
    if (!dup)
        return ZARC_E_MEMORY;
    c->items[c->count].path = dup;
    c->items[c->count].is_dir = is_dir;
    c->count++;
    return ZARC_OK;
}

void zc_created_reset(zc_created_t *c)
{
    for (size_t i = 0; i < c->count; i++)
        free(c->items[i].path);
    free(c->items);
    c->items = NULL;
    c->count = c->cap = 0;
}

void zc_created_rollback(zc_created_t *c)
{
    /* Files first (order does not matter), then directories reversed. */
    for (size_t i = 0; i < c->count; i++) {
        if (!c->items[i].is_dir)
            (void)unlink(c->items[i].path);
    }
    for (size_t i = c->count; i > 0; i--) {
        if (c->items[i - 1].is_dir)
            (void)rmdir(c->items[i - 1].path);
    }
    zc_created_reset(c);
}

/* ------------------------------------------------------------------ */
/* recursive collection                                               */
/* ------------------------------------------------------------------ */

static int list_push(zentry_list_t *list, const zentry_t *e)
{
    if (list->count == list->cap) {
        size_t ncap = list->cap ? list->cap * 2 : 64;
        if (ncap < list->cap)
            return ZARC_E_LIMIT;
        zentry_t *ni = (zentry_t *)realloc(list->items, ncap * sizeof(*ni));
        if (!ni)
            return ZARC_E_MEMORY;
        list->items = ni;
        list->cap = ncap;
    }
    list->items[list->count++] = *e;
    return ZARC_OK;
}

static int collect_walk(const char *abs_root, const char *rel_prefix,
                        zentry_list_t *list, uint32_t max_entries,
                        char *errbuf, size_t errbuf_size)
{
    DIR *d = opendir(abs_root);
    if (!d) {
        zc_seterr(errbuf, errbuf_size, "cannot open directory '%s'",
                  abs_root);
        return ZARC_E_IO;
    }

    /* Read all names first so we can sort deterministically. */
    char **names = NULL;
    size_t nnames = 0, ncap = 0;
    struct dirent *de;
    while ((de = readdir(d)) != NULL) {
        if (strcmp(de->d_name, ".") == 0 || strcmp(de->d_name, "..") == 0)
            continue;
        if (nnames == ncap) {
            ncap = ncap ? ncap * 2 : 32;
            char **nn = (char **)realloc(names, ncap * sizeof(*nn));
            if (!nn) {
                closedir(d);
                for (size_t i = 0; i < nnames; i++) free(names[i]);
                free(names);
                return ZARC_E_MEMORY;
            }
            names = nn;
        }
        names[nnames] = strdup(de->d_name);
        if (!names[nnames]) {
            closedir(d);
            for (size_t i = 0; i < nnames; i++) free(names[i]);
            free(names);
            return ZARC_E_MEMORY;
        }
        nnames++;
    }
    closedir(d);

    /* Simple insertion sort: directory listings are typically small. */
    for (size_t i = 1; i < nnames; i++) {
        char *key = names[i];
        size_t j = i;
        while (j > 0 && strcmp(names[j - 1], key) > 0) {
            names[j] = names[j - 1];
            j--;
        }
        names[j] = key;
    }

    int rc = ZARC_OK;
    for (size_t i = 0; i < nnames && rc == ZARC_OK; i++) {
        char child_abs[ZARC_DEFAULT_MAX_PATH_LEN * 2u];
        char child_rel[ZARC_DEFAULT_MAX_PATH_LEN * 2u];
        if (zc_snprintf(child_abs, sizeof(child_abs), "%s/%s",
                        abs_root, names[i]) != ZARC_OK ||
            (rel_prefix[0]
                 ? zc_snprintf(child_rel, sizeof(child_rel), "%s/%s",
                               rel_prefix, names[i])
                 : zc_snprintf(child_rel, sizeof(child_rel), "%s",
                               names[i])) != ZARC_OK) {
            rc = ZARC_E_LIMIT;
            break;
        }

        struct stat st;
        if (lstat(child_abs, &st) != 0) {
            zc_seterr(errbuf, errbuf_size, "stat failed: %s", child_abs);
            rc = ZARC_E_IO;
            break;
        }

        /* Skip symlinks and non-regular/non-directory entries by design. */
        if (S_ISLNK(st.st_mode) ||
            (!S_ISREG(st.st_mode) && !S_ISDIR(st.st_mode)))
            continue;

        if (list->count >= max_entries) {
            zc_seterr(errbuf, errbuf_size, "entry count exceeds limit %u",
                      max_entries);
            rc = ZARC_E_LIMIT;
            break;
        }

        zentry_t e;
        memset(&e, 0, sizeof(e));
        e.path = strdup(child_rel);
        if (!e.path) { rc = ZARC_E_MEMORY; break; }
        e.path_len = (uint32_t)strlen(child_rel);
        e.mode = (uint16_t)(st.st_mode & 07777);

        if (S_ISDIR(st.st_mode)) {
            e.type = ZARC_TYPE_DIR;
            e.size = 0;
            rc = list_push(list, &e);
            if (rc != ZARC_OK) { free(e.path); break; }
            rc = collect_walk(child_abs, child_rel, list, max_entries,
                              errbuf, errbuf_size);
        } else {
            e.type = ZARC_TYPE_FILE;
            e.size = (uint64_t)st.st_size;
            rc = list_push(list, &e);
            if (rc != ZARC_OK) { free(e.path); break; }
        }
    }

    for (size_t i = 0; i < nnames; i++)
        free(names[i]);
    free(names);
    return rc;
}

int zc_fs_collect(const char *root_dir, zentry_list_t *list,
                  uint32_t max_entries, char *errbuf, size_t errbuf_size)
{
    struct stat st;
    if (stat(root_dir, &st) != 0 || !S_ISDIR(st.st_mode)) {
        zc_seterr(errbuf, errbuf_size, "source is not a directory: %s",
                  root_dir);
        return ZARC_E_USAGE;
    }
    return collect_walk(root_dir, "", list, max_entries, errbuf, errbuf_size);
}

void zc_fs_list_free(zentry_list_t *list)
{
    for (size_t i = 0; i < list->count; i++)
        free(list->items[i].path);
    free(list->items);
    list->items = NULL;
    list->count = list->cap = 0;
}
