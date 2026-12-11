/*
 * test_core.cpp — regcheck C ABI 的内置单元测试（无第三方框架）。
 * 构建：make test（或 clang++ -std=c++17 -O2 cpp/test_core.cpp cpp/regcheck.cpp -o build/test_core -lpthread）
 */
#include "regcheck.h"

#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>

static int g_failures = 0;

#define CHECK(cond)                                                                 \
    do {                                                                            \
        if (!(cond)) {                                                              \
            std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);            \
            ++g_failures;                                                           \
        }                                                                           \
    } while (0)

static void check_plate_ok(const uint8_t* img, int W, int H, const uint8_t* inv,
                           uint32_t thr, std::vector<rc_mark_input>& marks,
                           rc_result_set*& rs) {
    int rc = rc_check_plate(img, W, H, inv, thr, marks.data(),
                            static_cast<int32_t>(marks.size()), &rs);
    if (rc != 0) {
        std::printf("rc_check_plate failed rc=%d err=%s\n", rc, rc_last_error());
        std::exit(2);
    }
    CHECK(rs->count == static_cast<int32_t>(marks.size()));
}

/* 在 (ox,oy) 处把校样中“待核对”像素印到图上：深->32，浅->210。
 * 只写待核对像素；校样 0 号位保持扫描原背景（与真实合成数据的盖戳方式一致，
 * 这样两个相邻副本的戳印集合不会被“背景填充”互相覆盖）。 */
static void stamp(std::vector<uint8_t>& img, int W, int H,
                   const std::vector<uint8_t>& proof, int pw, int ph,
                   int ox, int oy) {
    for (int r = 0; r < ph; ++r) {
        for (int c = 0; c < pw; ++c) {
            int x = ox + c, y = oy + r;
            if (x < 0 || x >= W || y < 0 || y >= H) continue;
            uint8_t v = proof[r * pw + c];
            if (v == 1) img[y * W + x] = 32;
            else if (v == 2) img[y * W + x] = 210;
        }
    }
}

/* 确定性伪随机三元校样：约 30% 不核对，其余深浅各半，水平/垂直均有区分度。 */
static std::vector<uint8_t> make_random_proof(int pw, int ph, uint32_t seed) {
    std::vector<uint8_t> p(pw * ph, 0);
    uint32_t s = seed;
    for (int i = 0; i < pw * ph; ++i) {
        s = s * 1664525u + 1013904223u;
        int z = (s >> 16) % 10;
        p[i] = z < 3 ? 0 : (z < 6 ? 1 : 2);
    }
    return p;
}

/* 生成一个 64x64 校样：在给定列集合上放确定性的混合深浅图案。 */
static std::vector<uint8_t> make_proof_cols(const std::vector<int>& cols,
                                            int pw = 64, int ph = 64,
                                            uint8_t seed = 7) {
    std::vector<uint8_t> p(pw * ph, 0);
    uint32_t s = seed * 2654435761u;
    for (int r = 0; r < ph; ++r) {
        for (int c : cols) {
            s ^= (uint32_t(r) * 1103515245u + uint32_t(c) * 12345u + seed);
            s = s * 1664525u + 1013904223u;
            p[r * pw + c] = (s >> 24) & 1u ? 1 : 2;
        }
    }
    return p;
}

static const rc_candidate* find_best(const rc_mark_result& mr, int dx, int dy) {
    for (int i = 0; i < mr.best_count; ++i) {
        if (mr.best[i].dx == dx && mr.best[i].dy == dy) return &mr.best[i];
    }
    return nullptr;
}

static void test_perfect_unique() {
    const int W = 256, H = 128, PW = 64, PH = 64;
    std::vector<uint8_t> img(W * H, 190);
    std::vector<uint8_t> proof(PW * PH, 0);
    // 全网格棋盘式深浅浅图案（密度 100% 中取规则图案）
    for (int r = 0; r < PH; ++r)
        for (int c = 0; c < PW; ++c)
            proof[r * PW + c] = ((r + c) & 1) ? 1 : 2;
    const int ox = 40, oy = 30;
    stamp(img, W, H, proof, PW, PH, ox, oy);

    rc_mark_input m{1, ox, oy, 3, PW, PH, proof.data()};
    std::vector<rc_mark_input> marks{m};
    rc_result_set* rs = nullptr;
    check_plate_ok(img.data(), W, H, nullptr, 128, marks, rs);

    const rc_mark_result& mr = rs->marks[0];
    CHECK(mr.status == RC_UNIQUE);
    CHECK(mr.best_count == 1);
    CHECK(mr.best[0].dx == 0 && mr.best[0].dy == 0);
    CHECK(mr.best[0].total_checked == PW * PH);
    CHECK(mr.best[0].valid == PW * PH);
    CHECK(mr.best[0].matches == PW * PH);
    CHECK(mr.best[0].ratio == 1.0);
    CHECK(mr.valid_candidate_count == 49);  // 7x7 全部通过
    rc_free_result_set(rs);

    // 分界值边界：gray==threshold 应判浅。把一个浅像素改成恰好 128，threshold=128。
    img[oy * W + ox] = 128;  // proof(0,0)=(0+0)&1==0 -> 2 浅
    rc_result_set* rs2 = nullptr;
    check_plate_ok(img.data(), W, H, nullptr, 128, marks, rs2);
    CHECK(rs2->marks[0].best[0].matches == PW * PH);
    rc_free_result_set(rs2);

    // threshold=129 时 128 判深 -> 该像素错配，唯一最佳仍在原位但 matches 少 1。
    rc_result_set* rs3 = nullptr;
    check_plate_ok(img.data(), W, H, nullptr, 129, marks, rs3);
    CHECK(rs3->marks[0].status == RC_UNIQUE);
    CHECK(rs3->marks[0].best[0].matches == PW * PH - 1);
    rc_free_result_set(rs3);
    std::printf("test_perfect_unique OK\n");
}

static void test_ghost_tie() {
    const int W = 320, H = 160, PW = 64, PH = 64;
    std::vector<uint8_t> img(W * H, 190);
    // 条带列集合：每 16 列取前 8 列；平移 8 后两组戳印位置互不相交。
    std::vector<int> cols;
    for (int base = 0; base < PW; base += 16)
        for (int k = 0; k < 8; ++k) cols.push_back(base + k);
    std::vector<uint8_t> proof = make_proof_cols(cols, PW, PH, 11);

    const int E = 96, Y = 48;          // 预计左上角
    stamp(img, W, H, proof, PW, PH, E, Y);          // 副本 A：dx=0
    stamp(img, W, H, proof, PW, PH, E + 8, Y);      // 副本 B：dx=+8

    rc_mark_input m{2, E, Y, 8, PW, PH, proof.data()};
    std::vector<rc_mark_input> marks{m};
    rc_result_set* rs = nullptr;
    check_plate_ok(img.data(), W, H, nullptr, 128, marks, rs);

    const rc_mark_result& mr = rs->marks[0];
    std::printf("  ghost status=%d best_count=%d valid_cand=%d\n",
                mr.status, mr.best_count, mr.valid_candidate_count);
    for (int i = 0; i < mr.best_count; ++i) {
        std::printf("    best dx=%d dy=%d V=%d M=%d ratio=%.6f\n",
                    mr.best[i].dx, mr.best[i].dy, mr.best[i].valid,
                    mr.best[i].matches, mr.best[i].ratio);
    }
    CHECK(mr.status == RC_AMBIGUOUS);
    CHECK(mr.best_count == 2);
    CHECK(find_best(mr, 0, 0) != nullptr);
    CHECK(find_best(mr, 8, 0) != nullptr);
    const rc_candidate* a = find_best(mr, 0, 0);
    const rc_candidate* b = find_best(mr, 8, 0);
    CHECK(a && b);
    if (a && b) {
        CHECK(a->valid == a->total_checked);
        CHECK(a->matches == a->valid);
        CHECK(b->valid == b->total_checked);
        CHECK(b->matches == b->valid);
        CHECK(a->ratio == b->ratio);
    }
    rc_free_result_set(rs);
    std::printf("test_ghost_tie OK\n");
}

static void test_seam_no_valid() {
    const int W = 256, H = 128, PW = 64, PH = 64;
    std::vector<uint8_t> proof = make_random_proof(PW, PH, 4242);
    const int ox = 40, oy = 30;

    // 场景一：接缝失效带把整个候选窗口区域盖掉 -> 无有效位置。
    {
        std::vector<uint8_t> img(W * H, 190);
        std::vector<uint8_t> inv(W * H, 0);
        stamp(img, W, H, proof, PW, PH, ox, oy);
        for (int y = 20; y < 100; ++y)
            for (int x = 30; x < 120; ++x) {
                inv[y * W + x] = 1;
                img[y * W + x] = 245;  // 接缝亮带
            }
        rc_mark_input m{3, ox, oy, 2, PW, PH, proof.data()};
        std::vector<rc_mark_input> marks{m};
        rc_result_set* rs = nullptr;
        check_plate_ok(img.data(), W, H, inv.data(), 128, marks, rs);
        const rc_mark_result& mr = rs->marks[0];
        CHECK(mr.status == RC_NO_VALID);
        CHECK(mr.best_count == 0);
        CHECK(mr.valid_candidate_count == 0);
        rc_free_result_set(rs);
    }

    // 场景二：只遮掉最后 12/64 列（约 19%），可见比例约 81%，稳妥高于 3/4 门槛；
    // 最佳仍在原位，有效像素少于 T，但剩下的全部对上。
    {
        std::vector<uint8_t> img(W * H, 190);
        std::vector<uint8_t> inv(W * H, 0);
        stamp(img, W, H, proof, PW, PH, ox, oy);
        for (int y = oy; y < oy + PH; ++y)
            for (int x = ox + 52; x < ox + 64; ++x) inv[y * W + x] = 1;
        rc_mark_input m{31, ox, oy, 2, PW, PH, proof.data()};
        std::vector<rc_mark_input> marks{m};
        rc_result_set* rs = nullptr;
        check_plate_ok(img.data(), W, H, inv.data(), 128, marks, rs);
        const rc_mark_result& mr = rs->marks[0];
        std::printf("  partial seam status=%d dx=%d V=%d T=%d M=%d\n",
                    mr.status, mr.best_count ? mr.best[0].dx : 999,
                    mr.best_count ? mr.best[0].valid : -1,
                    mr.best_count ? mr.best[0].total_checked : -1,
                    mr.best_count ? mr.best[0].matches : -1);
        CHECK(mr.status == RC_UNIQUE);
        CHECK(mr.best_count == 1);
        CHECK(mr.best[0].dx == 0 && mr.best[0].dy == 0);
        CHECK(mr.best[0].valid < mr.best[0].total_checked);
        CHECK(mr.best[0].valid * 4 >= mr.best[0].total_checked * 3);
        CHECK(mr.best[0].matches == mr.best[0].valid);
        rc_free_result_set(rs);
    }
    std::printf("test_seam_no_valid OK\n");
}

static void test_edge_clip_best() {
    const int W = 256, H = 128, PW = 64, PH = 64;
    std::vector<uint8_t> img(W * H, 190);
    std::vector<uint8_t> proof = make_random_proof(PW, PH, 99);
    // 真实印记左上角在 x=-6（左边 6 列被图边切掉），预计位置 x=0，半径 8。
    stamp(img, W, H, proof, PW, PH, -6, 20);
    rc_mark_input m{4, 0, 20, 8, PW, PH, proof.data()};
    std::vector<rc_mark_input> marks{m};
    rc_result_set* rs = nullptr;
    check_plate_ok(img.data(), W, H, nullptr, 128, marks, rs);
    const rc_mark_result& mr = rs->marks[0];
    std::printf("  edge status=%d dx=%d V=%d T=%d M=%d ties=%d\n", mr.status,
                mr.best_count ? mr.best[0].dx : 999,
                mr.best_count ? mr.best[0].valid : -1,
                mr.best_count ? mr.best[0].total_checked : -1,
                mr.best_count ? mr.best[0].matches : -1, mr.best_count);
    CHECK(mr.status == RC_UNIQUE);
    CHECK(mr.best_count == 1);
    CHECK(mr.best[0].dx == -6);
    CHECK(mr.best[0].dy == 0);
    CHECK(mr.best[0].valid < PW * PH && mr.best[0].valid > 0);
    CHECK(mr.best[0].valid * 4 >= mr.best[0].total_checked * 3);
    CHECK(mr.best[0].matches == mr.best[0].valid);
    rc_free_result_set(rs);
    std::printf("test_edge_clip_best OK\n");
}

static void test_thread_determinism() {
    const int W = 512, H = 256, PW = 64, PH = 64;
    std::vector<uint8_t> img(W * H, 180);
    std::vector<uint8_t> inv(W * H, 0);
    std::vector<rc_mark_input> marks;
    std::vector<std::vector<uint8_t>> proofs;
    for (int i = 0; i < 24; ++i) {
        proofs.emplace_back(PW * PH);
        auto& p = proofs.back();
        uint32_t s = 0x1234u + i * 7919u;
        for (auto& v : p) {
            s = s * 1664525u + 1013904223u;
            int z = (s >> 16) % 10;
            v = z < 3 ? 0 : (z < 6 ? 1 : 2);
        }
        int gx = 16 + (i % 8) * 60;
        int gy = 16 + (i / 8) * 80;
        int tx = ((i * 13) % 9) - 4;
        int ty = ((i * 7) % 9) - 4;
        stamp(img, W, H, p, PW, PH, gx + tx, gy + ty);
        if (i % 5 == 0) {  // 给部分版加失效条
            for (int y = gy; y < gy + PH; ++y)
                for (int x = gx + 30; x < gx + 38; ++x)
                    if (x >= 0 && x < W && y >= 0 && y < H) inv[y * W + x] = 1;
        }
        marks.push_back({i + 1, gx, gy, 8, PW, PH, p.data()});
    }

    rc_set_threads(1);
    rc_result_set* serial = nullptr;
    check_plate_ok(img.data(), W, H, inv.data(), 128, marks, serial);
    rc_set_threads(8);
    rc_result_set* parallel = nullptr;
    check_plate_ok(img.data(), W, H, inv.data(), 128, marks, parallel);
    CHECK(serial->count == parallel->count);
    bool identical = true;
    for (int i = 0; i < serial->count; ++i) {
        const rc_mark_result& a = serial->marks[i];
        const rc_mark_result& b = parallel->marks[i];
        if (a.mark_id != b.mark_id || a.status != b.status ||
            a.best_count != b.best_count ||
            a.valid_candidate_count != b.valid_candidate_count) {
            identical = false;
            std::printf("  mismatch mark %d\n", i);
            break;
        }
        for (int j = 0; j < a.best_count; ++j) {
            const rc_candidate& x = a.best[j];
            const rc_candidate& y = b.best[j];
            if (x.dx != y.dx || x.dy != y.dy || x.valid != y.valid ||
                x.matches != y.matches) {
                identical = false;
            }
        }
    }
    CHECK(identical);
    rc_free_result_set(serial);
    rc_free_result_set(parallel);
    rc_set_threads(0);
    std::printf("test_thread_determinism OK\n");
}

int main() {
    std::printf("regcheck %s, threads=%d\n", rc_version(), rc_get_threads());
    test_perfect_unique();
    test_ghost_tie();
    test_seam_no_valid();
    test_edge_clip_best();
    test_thread_determinism();
    if (g_failures) {
        std::printf("\n%d CHECK(S) FAILED\n", g_failures);
        return 1;
    }
    std::printf("\nALL C++ TESTS PASSED\n");
    return 0;
}
