/*
 * tide_memtest.c — 记账分配器硬上限单测
 * 直接包含实现以访问 static 分配器, 独立于主测试套件链接。
 */
#include "../src/tide_archive.c"

#include <stdio.h>
#include <assert.h>

int main(void) {
    /* 单次申请超过硬上限立即拒绝 */
    assert(xmalloc(TIDE_MEMORY_LIMIT + 1) == NULL);
    assert(xcalloc(TIDE_MEMORY_LIMIT + 1) == NULL);

    /* 累计触顶: 峰值必须精确停在硬上限, 不得逾越 */
    enum { CHUNK = 1024 * 1024 };
    void *blocks[64];
    int n = 0;
    for (;;) {
        void *p = xmalloc(CHUNK);
        if (!p) break;
        blocks[n++] = p;
        assert(n < 64);
        assert(g_mem_cur <= TIDE_MEMORY_LIMIT);
    }
    assert(g_mem_peak == TIDE_MEMORY_LIMIT);
    printf("held %d MiB, peak capped at %u bytes\n", n, TIDE_MEMORY_LIMIT);

    /* 触顶后释放空间, 应能立即重新分配 (记账回退正确) */
    for (int i = 0; i < n; i += 2) { xfree(blocks[i]); blocks[i] = NULL; }
    void *q = xmalloc(CHUNK);
    assert(q != NULL);
    xfree(q);

    /* xrealloc 增长记账 */
    size_t mark = g_mem_cur;
    void *r = xmalloc(1000);
    assert(r);
    size_t after_malloc = g_mem_cur;
    void *r2 = xrealloc(r, 5000);
    assert(r2);
    assert(g_mem_cur == after_malloc - 1000 + 5000);
    xfree(r2);
    assert(g_mem_cur == mark);

    /* 全部释放后归零, 无泄漏 */
    for (int i = 0; i < n; i++)
        if (blocks[i]) xfree(blocks[i]);
    assert(g_mem_cur == 0);
    printf("allocator hard-cap test passed, current=%zu peak=%zu\n",
           tide_memory_current(), tide_memory_peak());
    return 0;
}
