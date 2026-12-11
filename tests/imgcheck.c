/*
 * imgcheck.c — 测试用 PPM(P6) 检查器: size / pixel / hash
 * 用法:
 *   imgcheck size  <file.ppm>
 *   imgcheck pixel <file.ppm> <x> <y>
 *   imgcheck hash  <file.ppm>        （只哈希 RGB 光栅字节）
 */
#include "ruga.h"
#include "ruga_internal.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* 读取 P6 头，返回光栅起始偏移与宽高；支持单行/多行空白与 # 注释 */
static int read_ppm_header(FILE *f, uint32_t *w, uint32_t *h, uint32_t *maxval,
                           long *raster_off) {
    char magic[4] = {0};
    if (fscanf(f, "%3s", magic) != 1 || strcmp(magic, "P6") != 0) return -1;
    int c;
    /* 跳过注释/空白，读三个整数 */
    uint32_t vals[3];
    for (int k = 0; k < 3; ++k) {
        do {
            c = fgetc(f);
            if (c == '#') { while (c != '\n' && c != EOF) c = fgetc(f); }
        } while (c == ' ' || c == '\t' || c == '\n' || c == '\r');
        ungetc(c, f);
        if (fscanf(f, "%u", &vals[k]) != 1) return -1;
    }
    *w = vals[0]; *h = vals[1]; *maxval = vals[2];
    /* 单空白分隔符后即光栅 */
    c = fgetc(f);
    (void)c;
    *raster_off = ftell(f);
    return 0;
}

int main(int argc, char **argv) {
    if (argc < 3) {
        fprintf(stderr, "用法: imgcheck size|pixel|hash <file.ppm> [x y]\n");
        return 2;
    }
    const char *cmd = argv[1], *path = argv[2];
    FILE *f = fopen(path, "rb");
    if (!f) { perror("fopen"); return 2; }
    uint32_t w, h, maxv; long off;
    if (read_ppm_header(f, &w, &h, &maxv, &off) != 0) {
        fprintf(stderr, "imgcheck: 不是合法 P6 PPM: %s\n", path);
        fclose(f); return 2;
    }
    if (!strcmp(cmd, "size")) {
        printf("%u %u %u\n", w, h, maxv);
        fclose(f);
        return (w > 0 && h > 0 && maxv == 255) ? 0 : 1;
    }
    if (!strcmp(cmd, "pixel")) {
        if (argc < 5) { fprintf(stderr, "需要 x y\n"); return 2; }
        uint32_t x = (uint32_t)strtoul(argv[3], NULL, 10);
        uint32_t y = (uint32_t)strtoul(argv[4], NULL, 10);
        if (x >= w || y >= h) { fprintf(stderr, "坐标越界\n"); return 1; }
        long pos = off + (long)((size_t)y * w + x) * 3;
        if (fseek(f, pos, SEEK_SET) != 0) { fclose(f); return 2; }
        uint8_t px[3];
        if (fread(px, 1, 3, f) != 3) { fclose(f); return 2; }
        printf("%u %u %u\n", px[0], px[1], px[2]);
        fclose(f);
        return 0;
    }
    if (!strcmp(cmd, "hash")) {
        fseek(f, off, SEEK_SET);
        uint64_t fnv = 0xcbf29ce484222325ULL;
        uint32_t crc_running = 0xffffffffu;
        uint64_t nbytes = 0;
        uint8_t buf[65536];
        size_t n;
        while ((n = fread(buf, 1, sizeof buf, f)) > 0) {
            crc_running = ruga_crc32_stream(crc_running, buf, n);
            for (size_t i = 0; i < n; ++i) { fnv ^= buf[i]; fnv *= 0x100000001b3ULL; }
            nbytes += n;
        }
        fclose(f);
        uint64_t expected = (uint64_t)w * h * 3;
        printf("bytes=%llu expected=%llu crc32=%08x fnv1a64=%016llx\n",
               (unsigned long long)nbytes, (unsigned long long)expected,
               crc_running ^ 0xffffffffu, (unsigned long long)fnv);
        return nbytes == expected ? 0 : 1;
    }
    fprintf(stderr, "未知子命令 %s\n", cmd);
    fclose(f);
    return 2;
}
