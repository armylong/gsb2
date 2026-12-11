/*
 * io.c — 基于 POSIX fd 的文件封装：随机精确读、顺序/定位写、字节计数。
 * 读取路径绝不整档入内存；所有大块拷贝由调用方提供 64KiB 级缓冲。
 */
#include "ruga_internal.h"

ruga_status ruga_io_open_read(const char *path, ruga_io *io, char *err, size_t errlen) {
    memset(io, 0, sizeof(*io));
    io->fd = open(path, O_RDONLY);
    if (io->fd < 0) {
        if (err && errlen)
            snprintf(err, errlen, "无法打开档文件 %s: %s", path, strerror(errno));
        return RUGA_ERR_IO;
    }
    struct stat st;
    if (fstat(io->fd, &st) != 0) {
        if (err && errlen)
            snprintf(err, errlen, "无法获取文件大小 %s: %s", path, strerror(errno));
        close(io->fd);
        io->fd = -1;
        return RUGA_ERR_IO;
    }
    io->size = (uint64_t)st.st_size;
    io->path = ruga_xstrdup(path);
    io->is_write = 0;
    return RUGA_OK;
}

ruga_status ruga_io_open_write(const char *path, ruga_io *io, char *err, size_t errlen) {
    memset(io, 0, sizeof(*io));
    io->fd = open(path, O_RDWR | O_CREAT | O_TRUNC, 0644);
    if (io->fd < 0) {
        if (err && errlen)
            snprintf(err, errlen, "无法创建档文件 %s: %s", path, strerror(errno));
        return RUGA_ERR_IO;
    }
    io->size = 0;
    io->path = ruga_xstrdup(path);
    io->is_write = 1;
    return RUGA_OK;
}

void ruga_io_close(ruga_io *io) {
    if (!io) return;
    if (io->fd >= 0) {
        close(io->fd);
        io->fd = -1;
    }
    free(io->path);
    io->path = NULL;
}

ssize_t ruga_io_pread_some(ruga_io *io, uint64_t off, void *buf, size_t n) {
    size_t got = 0;
    uint8_t *p = (uint8_t *)buf;
    while (got < n) {
        ssize_t r = pread(io->fd, p + got, n - got, (off_t)(off + got));
        if (r == 0) break;
        if (r < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        got += (size_t)r;
    }
    io->bytes_read += got;
    return (ssize_t)got;
}

ruga_status ruga_io_pread_exact(ruga_io *io, uint64_t off, void *buf, size_t n) {
    if (n == 0) return RUGA_OK;
    ssize_t r = ruga_io_pread_some(io, off, buf, n);
    if (r < 0) return RUGA_ERR_IO;
    if ((size_t)r != n) return RUGA_ERR_TRUNC;
    return RUGA_OK;
}

ruga_status ruga_io_write_all(ruga_io *io, const void *buf, size_t n) {
    const uint8_t *p = (const uint8_t *)buf;
    size_t done = 0;
    while (done < n) {
        ssize_t r = write(io->fd, p + done, n - done);
        if (r < 0) {
            if (errno == EINTR) continue;
            return RUGA_ERR_IO;
        }
        done += (size_t)r;
    }
    io->bytes_written += n;
    if (io->is_write) {
        off_t cur = lseek(io->fd, 0, SEEK_CUR);
        if (cur >= 0 && (uint64_t)cur > io->size) io->size = (uint64_t)cur;
    }
    return RUGA_OK;
}

ruga_status ruga_io_pwrite_all(ruga_io *io, uint64_t off, const void *buf, size_t n) {
    const uint8_t *p = (const uint8_t *)buf;
    size_t done = 0;
    while (done < n) {
        ssize_t r = pwrite(io->fd, p + done, n - done, (off_t)(off + done));
        if (r < 0) {
            if (errno == EINTR) continue;
            return RUGA_ERR_IO;
        }
        done += (size_t)r;
    }
    io->bytes_written += n;
    return RUGA_OK;
}

ruga_status ruga_io_truncate(ruga_io *io, uint64_t size) {
    if (ftruncate(io->fd, (off_t)size) != 0) return RUGA_ERR_IO;
    io->size = size;
    return RUGA_OK;
}

ruga_status ruga_io_fsync(ruga_io *io) {
    if (fsync(io->fd) != 0) return RUGA_ERR_IO;
    return RUGA_OK;
}
