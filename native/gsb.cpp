// gsb.cpp — 展板盖片遮挡统计引擎
//
// 语义约定（与 Python 封装、README 一致）：
//   * 矩形为半开区间 [x0,x1) x [y0,y1)，只贴边不算交叠。
//   * 盖片超出展板的部分不计入（提交时即裁剪，完全在外的直接丢弃：
//     其可见面积恒为 0，与“没放过”结果一致）。
//   * 层序：z 大者在上；z 相同则编号大者在上（确定性归属）。
//   * 版次：0 为空版面；每次 commit 在指定父版次上应用一整批更新，
//     生成新版次；旧版次永久保留、可随时查询。
//   * 查询 (version, 窗口, 编号) -> (该编号实际露出像素, 任意盖片覆盖像素, 空白像素)。
//     窗口先与展板求交；空窗 / 未知编号 / 空版面都有确定结果（见下）。
//
// 实现要点：
//   * 每个版次：盖片按 (z,id) 排序，序号即优先级 rank；id->rank 用有序数组二分。
//   * covered：版次位图（扫描线一次性构建）+ 64px 块二维前缀和，窗口查询 O(1)+边缘 popcount。
//   * visible：x 方向线段树区间索引枚举与窗相交且 rank 更高的候选，
//     在窗口内做扫描线并集面积；visible = area(片∩窗) - 并集面积。
//   * 全部确定性：无哈希迭代序、无随机；同一输入逐位相同。

#include <cstdint>
#include <cstring>
#include <vector>
#include <algorithm>
#include <memory>
#include <deque>

extern "C" {

struct GsbUpdate { uint32_t id; int32_t op; int32_t x0, y0, x1, y1, z; }; // op: 0=撤下 1=放置/更新
struct GsbQuery  { int32_t version; int32_t x0, y0, x1, y1; uint32_t id; };
struct GsbResult { int64_t visible, covered, blank; };

uint64_t gsb_open(int32_t w, int32_t h);
int32_t  gsb_commit(uint64_t h, int32_t parent, const GsbUpdate* ups, int32_t n);
int32_t  gsb_query(uint64_t h, const GsbQuery* q, int32_t n, GsbResult* out);
int32_t  gsb_version_count(uint64_t h);
void     gsb_close(uint64_t h);

} // extern "C"

static_assert(sizeof(GsbUpdate) == 28, "GsbUpdate layout");
static_assert(sizeof(GsbQuery)  == 24, "GsbQuery layout");
static_assert(sizeof(GsbResult) == 24, "GsbResult layout");

namespace {

struct Rect {              // 16 B，坐标已裁剪到展板内且非空
  uint16_t x0, y0, x1, y1; // 半开区间
  uint32_t id;
  int32_t  z;
};

struct Version {
  std::vector<Rect> rects;                        // 按 (z,id) 升序；下标即 rank（越大越靠上）
  std::vector<std::pair<uint32_t,uint32_t>> byId; // 按 id 升序: id -> rank
  // 懒构建：x 区间线段树索引（CSR 扁平存储），节点 node 的 rect rank 列表为
  // bktVal[bktOff[node], bktOff[node+1])
  std::vector<uint32_t> bktOff, bktVal;
  bool indexBuilt = false;
  // 懒构建：覆盖位图 + 64px 块前缀和
  std::vector<uint64_t> bitmap;   // H 行，每行 strideW 个 uint64
  std::vector<int64_t> bsum;      // (BY+1)*(BX+1) 二维前缀和
  bool covBuilt = false;
};

struct Engine {
  int W = 0, H = 0;
  int XP = 1, YP = 1;    // >= W / >= H 的 2 的幂
  int strideW = 0;       // 位图每行字数
  int BX = 0, BY = 0;    // 64px 块数
  std::deque<std::unique_ptr<Version>> versions; // deque: 指针稳定

  // 复用 scratch（单线程）
  std::vector<int32_t> heads, nxt, cov, len, xdiff;
  std::vector<uint32_t> cand, seen;
  uint32_t stamp = 0;
  struct Ev { int32_t x, y0, y1, d; };
  std::vector<Ev> ev;
};

static int pow2ge(int v) { int p = 1; while (p < v) p <<= 1; return p; }

// ---------- 区间索引（x 方向线段树，CSR 存储 rank） ----------

// cnt 模式：统计各规范节点的 rect 数；fill 模式：按 cur 游标写入 rank
static void indexWalk(Version& v, int node, int l, int r, int x0, int x1,
                      uint32_t rk, uint32_t* cur) {
  if (x0 <= l && r <= x1) {
    if (cur) v.bktVal[cur[node]++] = rk;
    else v.bktOff[node + 1]++;
    return;
  }
  int m = (l + r) >> 1;
  if (x0 < m) indexWalk(v, node*2,   l, m, x0, x1, rk, cur);
  if (m < x1) indexWalk(v, node*2+1, m, r, x0, x1, rk, cur);
}

static void ensureIndex(Engine& e, Version& v) {
  if (v.indexBuilt) return;
  int NN = 2 * e.XP;
  v.bktOff.assign(NN + 1, 0);
  for (uint32_t i = 0; i < v.rects.size(); ++i)
    indexWalk(v, 1, 0, e.XP, v.rects[i].x0, v.rects[i].x1, i, nullptr);
  for (int n = 0; n < NN; ++n) v.bktOff[n + 1] += v.bktOff[n];
  v.bktVal.assign(v.bktOff[NN], 0);
  std::vector<uint32_t> cur(v.bktOff.begin(), v.bktOff.end() - 1);
  for (uint32_t i = 0; i < v.rects.size(); ++i)
    indexWalk(v, 1, 0, e.XP, v.rects[i].x0, v.rects[i].x1, i, cur.data());
  v.indexBuilt = true;
}

// 枚举与 [x0,x1)x[y0,y1) 相交且 rank > rankLo 的盖片，追加到 e.cand。
// 遍历所有与查询窗相交的节点：存在某节点的盖片必覆盖该节点区间，故 x 必相交，
// 只需过滤 y 与 rank；同一盖片存于多个规范节点，用戳记去重。
static void collectRec(Engine& e, const Version& v, int node, int l, int r,
                       int x0, int x1, int y0, int y1, uint32_t rankLo, uint32_t stamp) {
  for (uint32_t p = v.bktOff[node], pe = v.bktOff[node + 1]; p < pe; ++p) {
    uint32_t rk = v.bktVal[p];
    if (rk <= rankLo || e.seen[rk] == stamp) continue;
    const Rect& rc = v.rects[rk];
    if ((int)rc.y0 < y1 && y0 < (int)rc.y1) {
      e.seen[rk] = stamp;
      e.cand.push_back(rk);
    }
  }
  if (r - l <= 1) return;
  int m = (l + r) >> 1;
  if (x0 < m) collectRec(e, v, node*2,   l, m, x0, x1, y0, y1, rankLo, stamp);
  if (m < x1) collectRec(e, v, node*2+1, m, r, x0, x1, y0, y1, rankLo, stamp);
}

// ---------- y 方向覆盖线段树（lazy cover count，查询后自动归零） ----------

static void yadd(Engine& e, int node, int l, int r, int y0, int y1, int d) {
  if (y0 <= l && r <= y1) {
    e.cov[node] += d;
  } else {
    int m = (l + r) >> 1;
    if (y0 < m) yadd(e, node*2,   l, m, y0, y1, d);
    if (m < y1) yadd(e, node*2+1, m, r, y0, y1, d);
  }
  if (e.cov[node] > 0) e.len[node] = r - l;
  else if (r - l == 1) e.len[node] = 0;
  else e.len[node] = e.len[node*2] + e.len[node*2+1];
}

// e.ev 中事件的并集面积（事件坐标均已裁剪到查询窗内）。返回后 cov/len 自动归零。
static int64_t unionArea(Engine& e) {
  int n = (int)e.ev.size();
  if (n == 0) return 0;
  int minx = e.W, maxx = 0;
  for (auto& t : e.ev) { if (t.x < minx) minx = t.x; if (t.x > maxx) maxx = t.x; }
  // 计数排序（x ∈ [0, W]）
  std::fill(e.heads.begin(), e.heads.end(), -1);
  e.nxt.resize(n);
  for (int i = 0; i < n; ++i) { e.nxt[i] = e.heads[e.ev[i].x]; e.heads[e.ev[i].x] = i; }
  int64_t area = 0;
  int prevx = minx;
  for (int x = minx; x <= maxx; ++x) {
    int i = e.heads[x];
    if (i < 0) continue;
    area += (int64_t)(x - prevx) * e.len[1];
    prevx = x;
    for (; i >= 0; i = e.nxt[i]) yadd(e, 1, 0, e.YP, e.ev[i].y0, e.ev[i].y1, e.ev[i].d);
  }
  return area;
}

// ---------- 覆盖位图 + 块前缀和 ----------

static void ensureCovered(Engine& e, Version& v) {
  if (v.covBuilt) return;
  const int W = e.W, H = e.H, stride = e.strideW;
  v.bitmap.assign((size_t)stride * H, 0);
  // 扫描线构建位图：边事件按 y 计数排序，xdiff 自然归零
  size_t m = v.rects.size();
  std::vector<int32_t> ey(4*m), ex(4*m), ed(4*m), enxt(4*m);
  std::vector<int32_t> ehead(H + 1, -1);
  size_t k = 0;
  for (const Rect& r : v.rects) {
    ey[k] = r.y0; ex[k] = r.x0; ed[k] = +1; ++k;
    ey[k] = r.y0; ex[k] = r.x1; ed[k] = -1; ++k;
    ey[k] = r.y1; ex[k] = r.x0; ed[k] = -1; ++k;
    ey[k] = r.y1; ex[k] = r.x1; ed[k] = +1; ++k;
  }
  for (size_t i = 0; i < k; ++i) { enxt[i] = ehead[ey[i]]; ehead[ey[i]] = (int32_t)i; }
  std::fill(e.xdiff.begin(), e.xdiff.end(), 0);
  for (int y = 0; y < H; ++y) {
    for (int32_t i = ehead[y]; i >= 0; i = enxt[i]) e.xdiff[ex[i]] += ed[i];
    uint64_t* row = &v.bitmap[(size_t)y * stride];
    int run = 0;
    for (int x = 0; x < W; ++x) {
      run += e.xdiff[x];
      if (run > 0) row[x >> 6] |= (1ull << (x & 63));
    }
  }
  // 64px 块覆盖计数 -> 二维前缀和
  const int BX = e.BX, BY = e.BY;
  v.bsum.assign((size_t)(BY + 1) * (BX + 1), 0);
  for (int by = 0; by < BY; ++by) {
    int yEnd = std::min(H, (by + 1) * 64);
    for (int bx = 0; bx < BX; ++bx) {
      int64_t c = 0;
      for (int y = by * 64; y < yEnd; ++y)
        c += __builtin_popcountll(v.bitmap[(size_t)y * stride + bx]);
      v.bsum[(size_t)(by + 1) * (BX + 1) + (bx + 1)] =
          c + v.bsum[(size_t)by * (BX + 1) + (bx + 1)]
            + v.bsum[(size_t)(by + 1) * (BX + 1) + bx]
            - v.bsum[(size_t)by * (BX + 1) + bx];
    }
  }
  v.covBuilt = true;
}

// 位图内任意矩形的覆盖像素数（坐标已裁剪、非空；供边缘条带用）
static int64_t popcountRect(const Engine& e, const Version& v, int x0, int y0, int x1, int y1) {
  const int stride = e.strideW;
  int64_t c = 0;
  int fw = x0 >> 6, lw = (x1 - 1) >> 6;
  uint64_t fmask = ~0ull << (x0 & 63);
  uint64_t lmask = ~0ull >> (63 - ((x1 - 1) & 63));
  for (int y = y0; y < y1; ++y) {
    const uint64_t* row = &v.bitmap[(size_t)y * stride];
    if (fw == lw) { c += __builtin_popcountll(row[fw] & fmask & lmask); continue; }
    c += __builtin_popcountll(row[fw] & fmask);
    for (int w = fw + 1; w < lw; ++w) c += __builtin_popcountll(row[w]);
    c += __builtin_popcountll(row[lw] & lmask);
  }
  return c;
}

// 窗口内被任意盖片覆盖的像素数（坐标已裁剪、非空）
static int64_t coveredQuery(Engine& e, Version& v, int x0, int y0, int x1, int y1) {
  ensureCovered(e, v);
  int bx0 = (x0 + 63) >> 6, bx1 = x1 >> 6;
  int by0 = (y0 + 63) >> 6, by1 = y1 >> 6;
  int mx0 = std::max(x0, std::min(x1, bx0 << 6));
  int mx1 = std::max(mx0, std::min(x1, bx1 << 6));
  int my0 = std::max(y0, std::min(y1, by0 << 6));
  int my1 = std::max(my0, std::min(y1, by1 << 6));
  int64_t c = 0;
  if (bx0 < bx1 && by0 < by1) { // 中部对齐块：前缀和 O(1)
    const int S = e.BX + 1;
    c += v.bsum[(size_t)by1 * S + bx1] - v.bsum[(size_t)by0 * S + bx1]
       - v.bsum[(size_t)by1 * S + bx0] + v.bsum[(size_t)by0 * S + bx0];
  }
  if (x0 < mx0) c += popcountRect(e, v, x0, y0, mx0, y1);          // 左条带（含角）
  if (mx1 < x1) c += popcountRect(e, v, mx1, y0, x1, y1);          // 右条带（含角）
  if (y0 < my0 && mx0 < mx1) c += popcountRect(e, v, mx0, y0, mx1, my0); // 上条带
  if (my1 < y1 && mx0 < mx1) c += popcountRect(e, v, mx0, my1, mx1, y1); // 下条带
  return c;
}

// ---------- 单条查询 ----------

static void runQuery(Engine& e, Version& v, int wx0, int wy0, int wx1, int wy1,
                     uint32_t id, GsbResult& out) {
  // 窗口裁剪到展板
  int x0 = std::max(wx0, 0), y0 = std::max(wy0, 0);
  int x1 = std::min(wx1, e.W), y1 = std::min(wy1, e.H);
  if (x0 >= x1 || y0 >= y1) { out.visible = 0; out.covered = 0; out.blank = 0; return; }
  int64_t warea = (int64_t)(x1 - x0) * (y1 - y0);

  int64_t covered = v.rects.empty() ? 0 : coveredQuery(e, v, x0, y0, x1, y1);
  out.covered = covered;
  out.blank = warea - covered;

  // 该编号实际露出
  out.visible = 0;
  if (v.rects.empty()) return;
  auto it = std::lower_bound(v.byId.begin(), v.byId.end(), std::make_pair(id, 0u));
  if (it == v.byId.end() || it->first != id) return; // 没放过的编号：visible = 0
  uint32_t selfRank = it->second;
  const Rect& self = v.rects[selfRank];
  // C = 片 ∩ 窗
  int cx0 = std::max((int)self.x0, x0), cy0 = std::max((int)self.y0, y0);
  int cx1 = std::min((int)self.x1, x1), cy1 = std::min((int)self.y1, y1);
  if (cx0 >= cx1 || cy0 >= cy1) return;
  int64_t carea = (int64_t)(cx1 - cx0) * (cy1 - cy0);

  ensureIndex(e, v);
  if (e.seen.size() < v.rects.size()) e.seen.resize(v.rects.size(), 0);
  if (++e.stamp == 0) { std::fill(e.seen.begin(), e.seen.end(), 0); e.stamp = 1; }
  e.cand.clear();
  collectRec(e, v, 1, 0, e.XP, cx0, cx1, cy0, cy1, selfRank, e.stamp);
  if (e.cand.empty()) { out.visible = carea; return; }
  e.ev.clear();
  e.ev.reserve(e.cand.size() * 2);
  for (uint32_t rk : e.cand) {
    const Rect& r = v.rects[rk];
    int ax0 = std::max((int)r.x0, cx0), ay0 = std::max((int)r.y0, cy0);
    int ax1 = std::min((int)r.x1, cx1), ay1 = std::min((int)r.y1, cy1);
    if (ax0 >= ax1 || ay0 >= ay1) continue;
    e.ev.push_back({ax0, ay0, ay1, +1});
    e.ev.push_back({ax1, ay0, ay1, -1});
  }
  out.visible = carea - unionArea(e);
}

} // namespace

// ---------- C ABI ----------

uint64_t gsb_open(int32_t w, int32_t h) {
  if (w <= 0 || h <= 0 || w > 65535 || h > 65535) return 0;
  auto* e = new Engine();
  e->W = w; e->H = h;
  e->XP = pow2ge(w); e->YP = pow2ge(h);
  e->strideW = (w + 63) / 64;
  e->BX = (w + 63) / 64; e->BY = (h + 63) / 64;
  e->heads.assign(w + 1, -1);
  e->cov.assign(2 * e->YP, 0);
  e->len.assign(2 * e->YP, 0);
  e->xdiff.assign(w + 1, 0);
  e->versions.emplace_back(new Version()); // 版次 0：空版面
  return (uint64_t)(uintptr_t)e;
}

int32_t gsb_commit(uint64_t h, int32_t parent, const GsbUpdate* ups, int32_t n) {
  Engine* e = (Engine*)(uintptr_t)h;
  if (!e || parent < 0 || parent >= (int32_t)e->versions.size() || n < 0) return -1;
  if (n > 0 && !ups) return -1;

  // 同一编号在一次确认中出现多次：按提交顺序，后者覆盖前者
  std::vector<const GsbUpdate*> eff;
  if (n > 0) {
    std::vector<int> ord(n);
    for (int i = 0; i < n; ++i) ord[i] = i;
    std::stable_sort(ord.begin(), ord.end(),
                     [&](int a, int b) { return ups[a].id < ups[b].id; });
    for (int i = 0; i < n; ++i) {
      if (i + 1 < n && ups[ord[i + 1]].id == ups[ord[i]].id) continue; // 同 id 只取最后一条
      eff.push_back(&ups[ord[i]]);
    }
  }

  const Version& pv = *e->versions[parent];
  auto nv = std::unique_ptr<Version>(new Version());
  nv->rects = pv.rects;   // 复制父版次
  nv->byId = pv.byId;
  std::vector<char> drop(nv->rects.size(), 0);

  for (const GsbUpdate* u : eff) {
    auto it = std::lower_bound(nv->byId.begin(), nv->byId.end(), std::make_pair(u->id, 0u));
    bool found = (it != nv->byId.end() && it->first == u->id);
    if (u->op == 0) { // 撤下
      if (found) drop[it->second] = 1;
      continue;
    }
    // 放置/更新：裁剪到展板；完全在外或退化 -> 等同撤下
    int x0 = std::max(u->x0, 0), y0 = std::max(u->y0, 0);
    int x1 = std::min(u->x1, e->W), y1 = std::min(u->y1, e->H);
    bool empty = (x0 >= x1 || y0 >= y1);
    if (found) {
      uint32_t rk = it->second;
      if (empty) { drop[rk] = 1; continue; }
      nv->rects[rk] = Rect{(uint16_t)x0, (uint16_t)y0, (uint16_t)x1, (uint16_t)y1, u->id, u->z};
    } else if (!empty) {
      nv->rects.push_back(Rect{(uint16_t)x0, (uint16_t)y0, (uint16_t)x1, (uint16_t)y1, u->id, u->z});
      drop.push_back(0);
    }
  }
  // 压实 + 重排
  size_t wpos = 0;
  for (size_t i = 0; i < nv->rects.size(); ++i)
    if (!drop[i]) nv->rects[wpos++] = nv->rects[i];
  nv->rects.resize(wpos);
  std::sort(nv->rects.begin(), nv->rects.end(), [](const Rect& a, const Rect& b) {
    if (a.z != b.z) return a.z < b.z;
    return a.id < b.id;
  });
  nv->byId.clear();
  nv->byId.reserve(nv->rects.size());
  for (uint32_t i = 0; i < nv->rects.size(); ++i) nv->byId.emplace_back(nv->rects[i].id, i);
  std::sort(nv->byId.begin(), nv->byId.end());

  e->versions.push_back(std::move(nv));
  return (int32_t)e->versions.size() - 1;
}

int32_t gsb_query(uint64_t h, const GsbQuery* q, int32_t n, GsbResult* out) {
  Engine* e = (Engine*)(uintptr_t)h;
  if (!e || (n > 0 && (!q || !out))) return -1;
  for (int32_t i = 0; i < n; ++i) {
    if (q[i].version < 0 || q[i].version >= (int32_t)e->versions.size()) return -2;
  }
  for (int32_t i = 0; i < n; ++i)
    runQuery(*e, *e->versions[q[i].version], q[i].x0, q[i].y0, q[i].x1, q[i].y1, q[i].id, out[i]);
  return 0;
}

int32_t gsb_version_count(uint64_t h) {
  Engine* e = (Engine*)(uintptr_t)h;
  return e ? (int32_t)e->versions.size() : 0;
}

void gsb_close(uint64_t h) {
  delete (Engine*)(uintptr_t)h;
}
