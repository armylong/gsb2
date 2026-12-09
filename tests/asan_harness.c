/* ASan/UBSan 内存安全 + 正确性压力桩: 直接 include 核心源码编译。 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <stdint.h>

#include "../spatial3d/native/spatial3d_core.c"  /* 直接编入核心, 便于 ASan/UBSan 插桩 */

static uint64_t rng_state = 0x123456789abcdef0ULL;
static double frand(void) {
    rng_state ^= rng_state << 13; rng_state ^= rng_state >> 7; rng_state ^= rng_state << 17;
    return (double)(rng_state >> 11) * (1.0 / 9007199254740992.0);
}
static int irand(int n) { return n > 0 ? (int)(frand() * n) : 0; }

typedef struct { double x, y, z; } P;

static double ref_d2(P p, P q) {
    double dx = p.x - q.x, dy = p.y - q.y, dz = p.z - q.z;
    double d2 = dx * dx; d2 += dy * dy; d2 += dz * dz;
    return d2;
}

static int cmp_ref_hit(const void *a, const void *b) {
    const Hit *x = a, *y = b;
    if (x->d2 < y->d2) return -1;
    if (x->d2 > y->d2) return 1;
    return (x->id > y->id) - (x->id < y->id);
}

/* 对一个批量结果做完整校验: 每个查询与暴力参考比对 */
static int check_radius_batch(s3d_index *idx, int nq, P *qs, double *r2s, P *pts, int n) {
    double qx[4096], qy[4096], qz[4096];
    for (int j = 0; j < nq; j++) { qx[j]=qs[j].x; qy[j]=qs[j].y; qz[j]=qs[j].z; }
    Batch *b = s3d_radius_batch(idx, nq, qx, qy, qz, r2s);
    if (!b) { printf("radius batch NULL: %s\n", s3d_last_error()); return 1; }
    Hit *expect = (Hit *)malloc((size_t)(n?n:1)*sizeof(Hit));
    for (int j = 0; j < nq; j++) {
        int ne = 0;
        for (int i = 0; i < n; i++) {
            double d2 = ref_d2(pts[i], qs[j]);
            if (d2 <= r2s[j]) { expect[ne].d2 = d2; expect[ne].id = i; ne++; }
        }
        qsort(expect, ne, sizeof(Hit), cmp_ref_hit);
        int64_t s = b->off[j], e = b->off[j+1];
        int gotn = (int)(e - s);
        if (gotn != ne) { printf("radius mismatch nq=%d j=%d got=%d exp=%d\n", nq, j, gotn, ne); return 1; }
        for (int t = 0; t < ne; t++) {
            if (b->ids[s+t] != expect[t].id || b->d2[s+t] != expect[t].d2) {
                printf("radius item mismatch j=%d t=%d\n", j, t); free(expect); s3d_batch_free(b); return 1;
            }
        }
    }
    free(expect);
    s3d_batch_free(b);
    return 0;
}

static int check_box_batch(s3d_index *idx, int nq, double *lo, double *hi, P *pts, int n) {
    double lx[4096],ly[4096],lz[4096],hx[4096],hy[4096],hz[4096];
    for (int j=0;j<nq;j++){lx[j]=lo[j*3];ly[j]=lo[j*3+1];lz[j]=lo[j*3+2];
                            hx[j]=hi[j*3];hy[j]=hi[j*3+1];hz[j]=hi[j*3+2];}
    Batch *b = s3d_box_batch(idx, nq, lx,ly,lz,hx,hy,hz);
    if (!b) { printf("box batch NULL: %s\n", s3d_last_error()); return 1; }
    int *expect = (int *)malloc((size_t)(n?n:1)*sizeof(int));
    for (int j = 0; j < nq; j++) {
        int ne = 0;
        for (int i = 0; i < n; i++)
            if (lo[j*3]<=pts[i].x && pts[i].x<=hi[j*3] &&
                lo[j*3+1]<=pts[i].y && pts[i].y<=hi[j*3+1] &&
                lo[j*3+2]<=pts[i].z && pts[i].z<=hi[j*3+2])
                expect[ne++] = i;
        int64_t s=b->off[j], e=b->off[j+1];
        if ((int)(e-s)!=ne) { printf("box count mismatch j=%d got=%lld exp=%d\n",j,(long long)(e-s),ne); return 1; }
        for (int t=0;t<ne;t++) if (b->ids[s+t]!=expect[t]) { printf("box item mismatch j=%d t=%d\n",j,t); free(expect); s3d_batch_free(b); return 1; }
    }
    free(expect);
    s3d_batch_free(b);
    return 0;
}

static int check_knn_batch(s3d_index *idx, int nq, P *qs, int k, P *pts, int n) {
    double qx[4096], qy[4096], qz[4096];
    for (int j=0;j<nq;j++){qx[j]=qs[j].x;qy[j]=qs[j].y;qz[j]=qs[j].z;}
    int kk = k < 1 ? 1 : k;
    Batch *b = s3d_knn_batch(idx, nq, qx,qy,qz, kk);
    if (!b) { printf("knn batch NULL: %s\n", s3d_last_error()); return 1; }
    int take = kk < n ? kk : n;
    Hit *all = (Hit *)malloc((size_t)(n?n:1)*sizeof(Hit));
    for (int j = 0; j < nq; j++) {
        int na = 0;
        for (int i=0;i<n;i++){all[na].d2=ref_d2(pts[i],qs[j]);all[na].id=i;na++;}
        qsort(all, na, sizeof(Hit), cmp_ref_hit);
        int64_t s=b->off[j], e=b->off[j+1];
        int gotn=(int)(e-s);
        if (gotn != take) { printf("knn count mismatch j=%d got=%d exp=%d (k=%d n=%d)\n",j,gotn,take,k,n); return 1; }
        for (int t=0;t<take;t++)
            if (b->ids[s+t]!=all[t].id || b->d2[s+t]!=all[t].d2) {
                printf("knn item mismatch j=%d t=%d got id=%d d2=%g exp id=%d d2=%g\n",
                       j,t,b->ids[s+t],b->d2[s+t],all[t].id,all[t].d2);
                free(all); s3d_batch_free(b); return 1;
            }
    }
    free(all);
    s3d_batch_free(b);
    return 0;
}

int main(void) {
    /* 1) 大量随机小规模迭代: 反复构建/查询/释放, 压测分配与遍历 */
    for (int it = 0; it < 400; it++) {
        int n = irand(300);
        P *pts = malloc((size_t)(n?n:1)*sizeof(P));
        int mode = it % 4;
        int nunique = n>0 ? (mode==1 ? 1 + irand(5) : n) : 0;
        P uniq[8];
        for (int u=0;u<nunique && u<8;u++) uniq[u]=(P){frand(),frand(),frand()};
        for (int i=0;i<n;i++) {
            if (mode==1 && nunique>0) pts[i]=uniq[irand(nunique<8?nunique:8)];
            else if (mode==2 && n>1 && i>0 && frand()<0.5) pts[i]=pts[irand(i)];
            else pts[i]=(P){frand()*10-5, frand()*10-5, frand()*10-5};
        }
        double *X=malloc((size_t)(n?n:1)*sizeof(double));
        double *Y=malloc((size_t)(n?n:1)*sizeof(double));
        double *Z=malloc((size_t)(n?n:1)*sizeof(double));
        for (int i=0;i<n;i++){X[i]=pts[i].x;Y[i]=pts[i].y;Z[i]=pts[i].z;}
        s3d_index *idx = s3d_build(n, X,Y,Z);
        if (!idx) { printf("build failed it=%d: %s\n",it,s3d_last_error()); return 1; }

        int nq = 1 + irand(12);
        P qs[16]; double r2s[16];
        double lo[48], hi[48];
        for (int j=0;j<nq;j++){
            qs[j]=(P){frand()*10-5,frand()*10-5,frand()*10-5};
            double r = frand()*3.0;
            if (it%7==0) r=0.0;
            r2s[j]=r*r;
            double cx=frand()*10-5, cy=frand()*10-5, cz=frand()*10-5;
            double hw=frand()*2.0+0.01;
            lo[j*3]=cx-hw; lo[j*3+1]=cy-hw; lo[j*3+2]=cz-hw;
            hi[j*3]=cx+hw; hi[j*3+1]=cy+hw; hi[j*3+2]=cz+hw;
            if (it%11==0) { /* 偶尔倒置盒 */ double t=lo[j*3]; lo[j*3]=hi[j*3]; hi[j*3]=t; }
        }
        int kk = (it%3==0) ? n + irand(20) : 1 + irand(20);
        if (check_radius_batch(idx,nq,qs,r2s,pts,n)) return 2;
        if (check_box_batch(idx,nq,lo,hi,pts,n)) return 3;
        if (check_knn_batch(idx,nq,qs,kk,pts,n)) return 4;

        s3d_free(idx);
        free(X); free(Y); free(Z); free(pts);
    }

    /* 2) 空索引与零查询批 */
    s3d_index *empty = s3d_build(0, NULL,NULL,NULL);
    if (!empty) return 5;
    {
        double qx[1]={0},qy[1]={0},qz[1]={0},r2[1]={0};
        Batch *b=s3d_radius_batch(empty,1,qx,qy,qz,r2);
        if (!b || b->total!=0 || b->off[0]!=0 || b->off[1]!=0) { printf("empty radius bad\n"); return 6; }
        s3d_batch_free(b);
        double l[6]={-1,-1,-1,1,1,1};
        b=s3d_box_batch(empty,1,l,l+1,l+2,l+3,l+4,l+5);
        if (!b || b->total!=0){printf("empty box bad\n");return 7;}
        s3d_batch_free(b);
        b=s3d_knn_batch(empty,1,qx,qy,qz,3);
        if (!b || b->total!=0){printf("empty knn bad\n");return 8;}
        s3d_batch_free(b);
        /* nq=0 */
        b=s3d_radius_batch(empty,0,NULL,NULL,NULL,NULL);
        if (!b || b->nq!=0 || b->off[0]!=0){printf("nq0 bad\n");return 9;}
        s3d_batch_free(b);
    }
    s3d_free(empty);

    /* 3) 大规模一轮(100k 均匀 + 100 次查询, 只校验不崩 + 抽样数量合理) */
    int n = 100000;
    P *big = malloc((size_t)n*sizeof(P));
    double *X=malloc((size_t)n*sizeof(double)),*Y=malloc((size_t)n*sizeof(double)),*Z=malloc((size_t)n*sizeof(double));
    for (int i=0;i<n;i++){big[i]=(P){frand(),frand(),frand()};X[i]=big[i].x;Y[i]=big[i].y;Z[i]=big[i].z;}
    s3d_index *bi = s3d_build(n,X,Y,Z);
    if (!bi){printf("big build fail\n");return 10;}
    int nq=100; P qs[100]; double r2[100];
    for (int j=0;j<nq;j++){qs[j]=(P){frand(),frand(),frand()};double r=0.05;r2[j]=r*r;}
    if (check_radius_batch(bi,nq,qs,r2,big,n)) return 11;
    if (check_knn_batch(bi,nq,qs,10,big,n)) return 12;
    s3d_free(bi);
    free(big);free(X);free(Y);free(Z);

    printf("ASAN_STRESS_OK: 400 randomized iterations + empty/nq0 + 100k scale all matched brute force\n");
    return 0;
}
