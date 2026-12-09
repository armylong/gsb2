/*
 * spatial3d_core.c — 三维点云空间检索的 C 核心
 *
 * 提供: 半径球查询 / 轴对齐包围盒查询 / 精确 k 近邻查询。
 *
 * 正确性约定(与 spatial3d/reference.py 的纯 Python 精确参考完全一致):
 *   - 点编号 id 即输入点序列的下标 0..n-1;
 *   - 距离平方按 Python 字节码的逐次舍入顺序计算:
 *       dx = px-qx; dy = py-qy; dz = pz-qz;
 *       d2 = dx*dx; d2 += dy*dy; d2 += dz*dz;
 *     编译使用 -ffp-contract=off 且每个运算单独成句, 不产生 FMA;
 *   - 所有按距离排序的结果均以 (d2, id) 升序为键, d2 相同时按 id 稳定
 *     打破平局; 半径查询为闭区间 d2 <= r*r; 包围盒为各轴闭区间;
 *   - kNN 返回排序后的前 min(k, n) 个点。
 *
 * 安全性: 索引不可变(构建后只读), 查询只使用栈/局部堆; 所有分配均检查,
 * 并提供对应的 free; 批量结果以扁平数组 + offsets 返回, 由调用方释放。
 * 仅依赖 libc/libm, 不使用任何第三方库。
 */
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <float.h>

#pragma STDC FP_CONTRACT OFF

#if defined(_WIN32)
#  define S3D_EXPORT __declspec(dllexport)
#else
#  define S3D_EXPORT __attribute__((visibility("default")))
#endif

/* ---------------- 基础数据结构 ---------------- */

typedef struct {
    double d2;
    int32_t id;
} Hit;

typedef struct {
    double x, y, z;
    double minx, miny, minz; /* 整棵子树的轴对齐包围盒(由点坐标极值得到) */
    double maxx, maxy, maxz;
    int32_t id;
    int32_t left, right;      /* 子节点在 nodes 数组中的下标; -1 表示空 */
    uint8_t dim;              /* 构建时的分裂维 0/1/2 */
} Node;

typedef struct s3d_index {
    Node *nodes;
    int32_t n;
    int32_t count;
    int32_t root;
} s3d_index;

typedef struct {
    Hit *a;
    size_t n, cap;
} HitVec;

typedef struct {
    int32_t *a;
    size_t n, cap;
} IVec;

typedef struct s3d_batch {
    int32_t nq;
    int64_t *off;   /* 长度 nq+1; off[j] 是第 j 个结果在 ids/d2 中的起点 */
    int32_t *ids;
    double  *d2;    /* 包围盒查询为 NULL */
    size_t total;
    size_t cap_ids;
    size_t cap_d2;
} Batch;

static _Thread_local char g_err[256];

static void set_err(const char *msg)
{
    strncpy(g_err, msg, sizeof(g_err) - 1);
    g_err[sizeof(g_err) - 1] = '\0';
}

S3D_EXPORT const char *s3d_last_error(void) { return g_err; }
S3D_EXPORT const char *s3d_version(void) { return "1.0.0"; }

/* ---------------- 构建: 中位数 KD-tree ---------------- */

typedef struct {
    const double *X, *Y, *Z;
    int dim;
} BuildCtx;

static BuildCtx g_bctx; /* 仅在 s3d_build 期间、qsort 回调内使用 */

static int cmp_build(const void *pa, const void *pb)
{
    int32_t ia = *(const int32_t *)pa;
    int32_t ib = *(const int32_t *)pb;
    double va, vb;
    switch (g_bctx.dim) {
        case 1:  va = g_bctx.Y[ia]; vb = g_bctx.Y[ib]; break;
        case 2:  va = g_bctx.Z[ia]; vb = g_bctx.Z[ib]; break;
        default: va = g_bctx.X[ia]; vb = g_bctx.X[ib]; break;
    }
    if (va < vb) return -1;
    if (va > vb) return 1;
    if (ia < ib) return -1;
    if (ia > ib) return 1;
    return 0;
}

static int build_rec(s3d_index *idx, int32_t *perm, int lo, int hi, int *ok)
{
    if (lo >= hi) return -1;

    int32_t first = perm[lo];
    double mn0 = g_bctx.X[first], mn1 = g_bctx.Y[first], mn2 = g_bctx.Z[first];
    double mx0 = mn0, mx1 = mn1, mx2 = mn2;

    for (int i = lo + 1; i < hi; ++i) {
        int32_t id = perm[i];
        double c0 = g_bctx.X[id], c1 = g_bctx.Y[id], c2 = g_bctx.Z[id];
        if (c0 < mn0) mn0 = c0;
        if (c0 > mx0) mx0 = c0;
        if (c1 < mn1) mn1 = c1;
        if (c1 > mx1) mx1 = c1;
        if (c2 < mn2) mn2 = c2;
        if (c2 > mx2) mx2 = c2;
    }

    /* 选散布最大的轴作为分裂维; 平局时取编号较小的轴, 保证确定性 */
    int dim = 0;
    double spread = mx0 - mn0;
    if ((mx1 - mn1) > spread) { dim = 1; spread = mx1 - mn1; }
    if ((mx2 - mn2) > spread) { dim = 2; }

    g_bctx.dim = dim;
    qsort(perm + lo, (size_t)(hi - lo), sizeof(int32_t), cmp_build);

    int mid = lo + (hi - lo) / 2;
    int32_t pid = perm[mid];

    if (idx->count >= idx->n) {
        set_err("internal error: node overflow");
        *ok = 0;
        return -1;
    }
    int ni = idx->count++;
    Node *nd = &idx->nodes[ni];
    nd->x = g_bctx.X[pid];
    nd->y = g_bctx.Y[pid];
    nd->z = g_bctx.Z[pid];
    nd->minx = mn0; nd->miny = mn1; nd->minz = mn2;
    nd->maxx = mx0; nd->maxy = mx1; nd->maxz = mx2;
    nd->id = pid;
    nd->dim = (uint8_t)dim;
    nd->left = build_rec(idx, perm, lo, mid, ok);
    nd->right = build_rec(idx, perm, mid + 1, hi, ok);
    return ni;
}

S3D_EXPORT s3d_index *s3d_build(int32_t n,
                                const double *X, const double *Y, const double *Z)
{
    if (n < 0) { set_err("s3d_build: n must be >= 0"); return NULL; }
    if (n > 0 && (X == NULL || Y == NULL || Z == NULL)) {
        set_err("s3d_build: null coordinate arrays"); return NULL;
    }

    s3d_index *idx = (s3d_index *)calloc(1, sizeof(*idx));
    if (idx == NULL) { set_err("s3d_build: out of memory (index)"); return NULL; }
    idx->n = n;
    idx->count = 0;
    idx->root = -1;
    idx->nodes = NULL;

    if (n == 0) return idx;

    double *cx = (double *)malloc((size_t)n * sizeof(double));
    double *cy = (double *)malloc((size_t)n * sizeof(double));
    double *cz = (double *)malloc((size_t)n * sizeof(double));
    int32_t *perm = (int32_t *)malloc((size_t)n * sizeof(int32_t));
    Node *nodes = (Node *)malloc((size_t)n * sizeof(Node));
    if (cx == NULL || cy == NULL || cz == NULL || perm == NULL || nodes == NULL) {
        free(cx); free(cy); free(cz); free(perm); free(nodes);
        free(idx);
        set_err("s3d_build: out of memory (working arrays)");
        return NULL;
    }

    memcpy(cx, X, (size_t)n * sizeof(double));
    memcpy(cy, Y, (size_t)n * sizeof(double));
    memcpy(cz, Z, (size_t)n * sizeof(double));
    for (int32_t i = 0; i < n; ++i) perm[i] = i;

    idx->nodes = nodes;
    g_bctx.X = cx; g_bctx.Y = cy; g_bctx.Z = cz; g_bctx.dim = 0;

    int ok = 1;
    idx->root = build_rec(idx, perm, 0, n, &ok);

    free(cx); free(cy); free(cz); free(perm);

    if (!ok) {
        free(nodes);
        free(idx);
        return NULL;
    }
    return idx;
}

S3D_EXPORT void s3d_free(s3d_index *idx)
{
    if (idx == NULL) return;
    free(idx->nodes);
    free(idx);
}

/* ---------------- 几何计算(与 Python 参考同序同舍入) ---------------- */

static inline double point_d2(double px, double py, double pz,
                              double qx, double qy, double qz)
{
    double dx = px - qx;
    double dy = py - qy;
    double dz = pz - qz;
    double d2 = dx * dx;
    d2 += dy * dy;
    d2 += dz * dz;
    return d2;
}

/* 查询点到节点子树包围盒的最近距离平方(包围盒外分量取钳制差) */
static inline double bbox_d2(const Node *nd,
                             double qx, double qy, double qz)
{
    double dx = 0.0, dy = 0.0, dz = 0.0;
    if (qx < nd->minx)      dx = nd->minx - qx;
    else if (qx > nd->maxx) dx = qx - nd->maxx;
    if (qy < nd->miny)      dy = nd->miny - qy;
    else if (qy > nd->maxy) dy = qy - nd->maxy;
    if (qz < nd->minz)      dz = nd->minz - qz;
    else if (qz > nd->maxz) dz = qz - nd->maxz;
    double b = dx * dx;
    b += dy * dy;
    b += dz * dz;
    return b;
}

/*
 * 剪枝容差: 包围盒下界经过若干次 double 舍入, 留 32 eps 的相对余量,
 * 保证任何应被参考实现保留的点都不会因浮点误差被错误剪掉。
 * 容差只影响遍历多少节点, 不影响最终逐点精确判定与排序。
 */
static inline double prune_tol(double scale)
{
    double base = scale > 1.0 ? scale : 1.0;
    return 32.0 * DBL_EPSILON * base;
}

/* ---------------- 动态向量与排序 ---------------- */

static int hv_push(HitVec *v, int32_t id, double d2)
{
    if (v->n == v->cap) {
        size_t cap = v->cap ? v->cap * 2 : 16;
        Hit *p = (Hit *)realloc(v->a, cap * sizeof(Hit));
        if (p == NULL) return -1;
        v->a = p;
        v->cap = cap;
    }
    v->a[v->n].d2 = d2;
    v->a[v->n].id = id;
    ++v->n;
    return 0;
}

static void hv_free(HitVec *v) { free(v->a); v->a = NULL; v->n = v->cap = 0; }

static int cmp_hit_asc(const void *pa, const void *pb)
{
    const Hit *a = (const Hit *)pa;
    const Hit *b = (const Hit *)pb;
    if (a->d2 < b->d2) return -1;
    if (a->d2 > b->d2) return 1;
    if (a->id < b->id) return -1;
    if (a->id > b->id) return 1;
    return 0;
}

static void hv_sort(HitVec *v)
{
    if (v->n > 1) qsort(v->a, v->n, sizeof(Hit), cmp_hit_asc);
}

static int iv_push(IVec *v, int32_t id)
{
    if (v->n == v->cap) {
        size_t cap = v->cap ? v->cap * 2 : 16;
        int32_t *p = (int32_t *)realloc(v->a, cap * sizeof(int32_t));
        if (p == NULL) return -1;
        v->a = p;
        v->cap = cap;
    }
    v->a[v->n++] = id;
    return 0;
}

static void iv_free(IVec *v) { free(v->a); v->a = NULL; v->n = v->cap = 0; }

static int cmp_int_asc(const void *pa, const void *pb)
{
    int32_t a = *(const int32_t *)pa;
    int32_t b = *(const int32_t *)pb;
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
}

static void iv_sort(IVec *v)
{
    if (v->n > 1) qsort(v->a, v->n, sizeof(int32_t), cmp_int_asc);
}

/* ---------------- 半径查询 ---------------- */

static void radius_walk(const Node *nodes, int ni,
                        double qx, double qy, double qz,
                        double r2, double tol, HitVec *out, int *ok)
{
    if (ni < 0 || !*ok) return;
    const Node *nd = &nodes[ni];

    double d2 = point_d2(nd->x, nd->y, nd->z, qx, qy, qz);
    if (d2 <= r2) {
        if (hv_push(out, nd->id, d2) != 0) { *ok = 0; return; }
    }

    int l = nd->left, r = nd->right;
    if (l >= 0) {
        double b = bbox_d2(&nodes[l], qx, qy, qz);
        if (!(b > r2 + tol))
            radius_walk(nodes, l, qx, qy, qz, r2, tol, out, ok);
    }
    if (r >= 0 && *ok) {
        double b = bbox_d2(&nodes[r], qx, qy, qz);
        if (!(b > r2 + tol))
            radius_walk(nodes, r, qx, qy, qz, r2, tol, out, ok);
    }
}

/* ---------------- 包围盒查询 ---------------- */

static int bbox_intersects(const Node *c,
                            double lx, double ly, double lz,
                            double hx, double hy, double hz)
{
    /* 闭区间相交: 任一方轴上严格分离才剪枝 */
    return !(c->maxx < lx || c->minx > hx ||
             c->maxy < ly || c->miny > hy ||
             c->maxz < lz || c->minz > hz);
}

static void box_walk(const Node *nodes, int ni,
                     double lx, double ly, double lz,
                     double hx, double hy, double hz,
                     IVec *out, int *ok)
{
    if (ni < 0 || !*ok) return;
    const Node *nd = &nodes[ni];

    if (nd->x >= lx && nd->x <= hx &&
        nd->y >= ly && nd->y <= hy &&
        nd->z >= lz && nd->z <= hz) {
        if (iv_push(out, nd->id) != 0) { *ok = 0; return; }
    }

    int l = nd->left, r = nd->right;
    if (l >= 0 && bbox_intersects(&nodes[l], lx, ly, lz, hx, hy, hz))
        box_walk(nodes, l, lx, ly, lz, hx, hy, hz, out, ok);
    if (r >= 0 && *ok && bbox_intersects(&nodes[r], lx, ly, lz, hx, hy, hz))
        box_walk(nodes, r, lx, ly, lz, hx, hy, hz, out, ok);
}

/* ---------------- 精确 kNN (最大堆维护当前最优 k 个键) ---------------- */

/* 键的优劣: 升序 (d2,id) 越小越优; 堆顶保存当前 k 个中最差的键 */
static inline int hit_less(const Hit *a, const Hit *b)
{
    if (a->d2 != b->d2) return a->d2 < b->d2;
    return a->id < b->id;
}

static inline int hit_worse(const Hit *a, const Hit *b)
{
    return hit_less(b, a);
}

static void heap_sift_up(Hit *h, int i)
{
    while (i > 0) {
        int p = (i - 1) / 2;
        /* 根保存当前最差(键最大)的元素: 子节点比父节点更差时上浮 */
        if (!hit_worse(&h[i], &h[p])) break;
        Hit tmp = h[p]; h[p] = h[i]; h[i] = tmp;
        i = p;
    }
}

static void heap_sift_down(Hit *h, int n, int i)
{
    for (;;) {
        int l = 2 * i + 1;
        int r = l + 1;
        int worst = i;
        if (l < n && hit_worse(&h[l], &h[worst])) worst = l;
        if (r < n && hit_worse(&h[r], &h[worst])) worst = r;
        if (worst == i) break;
        Hit tmp = h[i]; h[i] = h[worst]; h[worst] = tmp;
        i = worst;
    }
}

static int heap_push(Hit *h, int *size, int cap, Hit cand)
{
    if (*size >= cap) return -1;
    h[*size] = cand;
    heap_sift_up(h, *size);
    ++(*size);
    return 0;
}

typedef struct {
    Hit *h;
    int k;
    int size;
} Heap;

static inline int knn_child_allowed(double bd2, const Heap *hp)
{
    if (hp->size < hp->k) return 1; /* 堆未满, 任何子树都要遍历 */
    double wd = hp->h[0].d2;         /* 堆顶 = 当前第 k 优(最差)键 */
    double tol = prune_tol(wd);
    return !(bd2 > wd + tol);
}

static void knn_walk(const Node *nodes, int ni,
                      double qx, double qy, double qz,
                      Heap *hp, int *ok)
{
    if (ni < 0 || !*ok) return;
    const Node *nd = &nodes[ni];

    Hit cand;
    cand.d2 = point_d2(nd->x, nd->y, nd->z, qx, qy, qz);
    cand.id = nd->id;

    if (hp->size < hp->k) {
        if (heap_push(hp->h, &hp->size, hp->k, cand) != 0) { *ok = 0; return; }
    } else if (hit_less(&cand, &hp->h[0])) {
        hp->h[0] = cand;
        heap_sift_down(hp->h, hp->k, 0);
    }

    int l = nd->left, r = nd->right;
    double bl = (l >= 0) ? bbox_d2(&nodes[l], qx, qy, qz) : INFINITY;
    double br = (r >= 0) ? bbox_d2(&nodes[r], qx, qy, qz) : INFINITY;

    /* 先访问更近的子树, 尽快收紧堆顶, 提升剪枝率 */
    if (bl <= br) {
        if (l >= 0 && knn_child_allowed(bl, hp))
            knn_walk(nodes, l, qx, qy, qz, hp, ok);
        if (*ok && r >= 0 && knn_child_allowed(br, hp))
            knn_walk(nodes, r, qx, qy, qz, hp, ok);
    } else {
        if (r >= 0 && knn_child_allowed(br, hp))
            knn_walk(nodes, r, qx, qy, qz, hp, ok);
        if (*ok && l >= 0 && knn_child_allowed(bl, hp))
            knn_walk(nodes, l, qx, qy, qz, hp, ok);
    }
}

/* k >= n 时等价于全量扫描排序: 直接遍历整棵树收集所有点 */
static void collect_all_walk(const Node *nodes, int ni,
                             double qx, double qy, double qz,
                             HitVec *out, int *ok)
{
    if (ni < 0 || !*ok) return;
    const Node *nd = &nodes[ni];
    if (hv_push(out, nd->id,
                point_d2(nd->x, nd->y, nd->z, qx, qy, qz)) != 0) {
        *ok = 0;
        return;
    }
    collect_all_walk(nodes, nd->left, qx, qy, qz, out, ok);
    if (*ok) collect_all_walk(nodes, nd->right, qx, qy, qz, out, ok);
}

static int knn_search(const s3d_index *idx,
                      double qx, double qy, double qz,
                      int32_t k, HitVec *out)
{
    int n = idx->n;
    if (k <= 0 || n == 0) return 0;
    int kk = (k < n) ? k : n;
    int ok = 1;

    if (kk >= n) {
        collect_all_walk(idx->nodes, idx->root, qx, qy, qz, out, &ok);
        if (!ok) return -1;
        hv_sort(out);
        return 0;
    }

    Hit *heap = (Hit *)malloc((size_t)kk * sizeof(Hit));
    if (heap == NULL) { set_err("s3d_knn: out of memory (heap)"); return -1; }
    Heap hp;
    hp.h = heap; hp.k = kk; hp.size = 0;

    knn_walk(idx->nodes, idx->root, qx, qy, qz, &hp, &ok);
    if (!ok) { free(heap); set_err("s3d_knn: out of memory (result)"); return -1; }

    for (int i = 0; i < hp.size; ++i) {
        if (hv_push(out, heap[i].id, heap[i].d2) != 0) {
            free(heap);
            set_err("s3d_knn: out of memory (output)");
            return -1;
        }
    }
    free(heap);
    hv_sort(out);
    return 0;
}

/* ---------------- 批量结果容器 ---------------- */

static Batch *batch_alloc(int32_t nq, int need_d2)
{
    Batch *b = (Batch *)calloc(1, sizeof(*b));
    if (b == NULL) { set_err("batch: out of memory"); return NULL; }
    b->nq = nq;
    b->off = (int64_t *)malloc((size_t)(nq + 1) * sizeof(int64_t));
    if (b->off == NULL) { free(b); set_err("batch: out of memory (offsets)"); return NULL; }
    b->off[0] = 0;
    if (need_d2) {
        /* d2 缓冲随命中一起增长; 先不分配, append 时按需 */
    }
    return b;
}

static int batch_append_hits(Batch *b, const HitVec *v)
{
    size_t need = b->total + v->n;
    if (need > b->cap_ids) {
        size_t cap = b->cap_ids ? b->cap_ids : 1024;
        while (cap < need) cap <<= 1;
        int32_t *p = (int32_t *)realloc(b->ids, cap * sizeof(int32_t));
        if (p == NULL) return -1;
        b->ids = p;
        b->cap_ids = cap;
    }
    if (need > b->cap_d2) {
        size_t cap = b->cap_d2 ? b->cap_d2 : 1024;
        while (cap < need) cap <<= 1;
        double *p = (double *)realloc(b->d2, cap * sizeof(double));
        if (p == NULL) return -1;
        b->d2 = p;
        b->cap_d2 = cap;
    }
    for (size_t i = 0; i < v->n; ++i) {
        b->ids[b->total + i] = v->a[i].id;
        b->d2[b->total + i] = v->a[i].d2;
    }
    b->total = need;
    return 0;
}

static int batch_append_ints(Batch *b, const int32_t *a, size_t n)
{
    size_t need = b->total + n;
    if (need > b->cap_ids) {
        size_t cap = b->cap_ids ? b->cap_ids : 1024;
        while (cap < need) cap <<= 1;
        int32_t *p = (int32_t *)realloc(b->ids, cap * sizeof(int32_t));
        if (p == NULL) return -1;
        b->ids = p;
        b->cap_ids = cap;
    }
    memcpy(b->ids + b->total, a, n * sizeof(int32_t));
    b->total = need;
    return 0;
}

S3D_EXPORT void s3d_batch_free(Batch *b)
{
    if (b == NULL) return;
    free(b->off);
    free(b->ids);
    free(b->d2);
    free(b);
}

/* ---------------- 批量查询入口(一次封送处理整批) ---------------- */

S3D_EXPORT Batch *s3d_radius_batch(const s3d_index *idx, int32_t nq,
                                   const double *qx, const double *qy,
                                   const double *qz, const double *r2)
{
    if (idx == NULL) { set_err("radius_batch: null index"); return NULL; }
    if (nq < 0) { set_err("radius_batch: nq < 0"); return NULL; }
    if (nq > 0 && (qx == NULL || qy == NULL || qz == NULL || r2 == NULL)) {
        set_err("radius_batch: null query arrays"); return NULL;
    }

    Batch *b = batch_alloc(nq, 1);
    if (b == NULL) return NULL;

    for (int32_t j = 0; j < nq; ++j) {
        HitVec v;
        v.a = NULL; v.n = 0; v.cap = 0;
        int ok = 1;
        double rr = r2[j];
        double tol = prune_tol(rr > 0.0 ? rr : 0.0);
        radius_walk(idx->nodes, idx->root, qx[j], qy[j], qz[j], rr, tol, &v, &ok);
        if (ok) hv_sort(&v);
        if (!ok || batch_append_hits(b, &v) != 0) {
            hv_free(&v);
            s3d_batch_free(b);
            if (ok) set_err("radius_batch: out of memory");
            return NULL;
        }
        b->off[j + 1] = (int64_t)b->total;
        hv_free(&v);
    }
    return b;
}

S3D_EXPORT Batch *s3d_box_batch(const s3d_index *idx, int32_t nq,
                                const double *lx, const double *ly, const double *lz,
                                const double *hx, const double *hy, const double *hz)
{
    if (idx == NULL) { set_err("box_batch: null index"); return NULL; }
    if (nq < 0) { set_err("box_batch: nq < 0"); return NULL; }
    if (nq > 0 && (lx == NULL || ly == NULL || lz == NULL ||
                   hx == NULL || hy == NULL || hz == NULL)) {
        set_err("box_batch: null query arrays"); return NULL;
    }

    Batch *b = batch_alloc(nq, 0);
    if (b == NULL) return NULL;

    for (int32_t j = 0; j < nq; ++j) {
        IVec v;
        v.a = NULL; v.n = 0; v.cap = 0;
        int ok = 1;
        box_walk(idx->nodes, idx->root,
                 lx[j], ly[j], lz[j], hx[j], hy[j], hz[j], &v, &ok);
        if (ok) iv_sort(&v);
        if (!ok || batch_append_ints(b, v.a, v.n) != 0) {
            iv_free(&v);
            s3d_batch_free(b);
            if (ok) set_err("box_batch: out of memory");
            return NULL;
        }
        b->off[j + 1] = (int64_t)b->total;
        iv_free(&v);
    }
    return b;
}

S3D_EXPORT Batch *s3d_knn_batch(const s3d_index *idx, int32_t nq,
                                const double *qx, const double *qy, const double *qz,
                                int32_t k)
{
    if (idx == NULL) { set_err("knn_batch: null index"); return NULL; }
    if (nq < 0) { set_err("knn_batch: nq < 0"); return NULL; }
    if (k < 1) { set_err("knn_batch: k must be >= 1"); return NULL; }
    if (nq > 0 && (qx == NULL || qy == NULL || qz == NULL)) {
        set_err("knn_batch: null query arrays"); return NULL;
    }

    Batch *b = batch_alloc(nq, 1);
    if (b == NULL) return NULL;

    for (int32_t j = 0; j < nq; ++j) {
        HitVec v;
        v.a = NULL; v.n = 0; v.cap = 0;
        int rc = knn_search(idx, qx[j], qy[j], qz[j], k, &v);
        if (rc != 0 || batch_append_hits(b, &v) != 0) {
            hv_free(&v);
            s3d_batch_free(b);
            if (rc == 0) set_err("knn_batch: out of memory");
            return NULL;
        }
        b->off[j + 1] = (int64_t)b->total;
        hv_free(&v);
    }
    return b;
}
