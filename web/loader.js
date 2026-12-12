// 瓦片加载器。
// 关键不变量:
//  1. 缓存键含 versionId —— 换版后旧版瓦片绝不可能贴到新版画面;
//  2. 每次视图/版本变化产生新的 loadGen, 过期 fetch 回来直接丢弃,
//     "迟到的细图不能贴到现在的画面";
//  3. pending(细图未到) 与 missing(没扫到) 严格区分, 状态以 manifest 为准;
//  4. 细图未到时用最粗的可用层回退显示, 但读数/缺扫提示仍按精确覆盖算。

const TILE_STATE = {
  PENDING: "pending", MISSING: "missing", PRESENT: "present", STALE: "stale",
};

export class TileLoader {
  constructor(manifest) {
    this.manifest = manifest;
    this.metaById = Object.fromEntries(manifest.versions.map(v => [v.id, v]));
    // versionId -> "level,tx,ty" -> { img, state, url }
    this.cache = new Map();
    this.loadGen = 0;
    this.inflight = new Map(); // key -> promise
    // 来自 manifest 的确定性状态表; key 为位打包整数 (level<<20)|(tx<<10)|ty
    this.stateIndex = new Map();
    const unpack = k => [k >> 20, (k >> 10) & 1023, k & 1023];
    for (const v of manifest.versions) {
      const idx = new Map();
      for (const t of v.pending) {
        const [lv, tx, ty] = unpack(t);
        idx.set(`${lv},${tx},${ty}`, TILE_STATE.PENDING);
      }
      for (const t of v.missing) {
        const [lv, tx, ty] = unpack(t);
        idx.set(`${lv},${tx},${ty}`, TILE_STATE.MISSING);
      }
      this.stateIndex.set(v.id, idx);
    }
    // 运行期到达状态(pending->present), 由轮询/控制接口更新
    this.arrived = new Map();
    for (const v of manifest.versions) this.arrived.set(v.id, new Set());
  }

  bumpGen() { this.loadGen++; return this.loadGen; }
  currentGen() { return this.loadGen; }

  tileState(versionId, level, tx, ty) {
    const declared = this.stateIndex.get(versionId).get(`${level},${tx},${ty}`);
    if (declared === TILE_STATE.MISSING) return TILE_STATE.MISSING;
    if (declared === TILE_STATE.PENDING) {
      return this.arrived.get(versionId).has(`${level},${tx},${ty}`)
        ? TILE_STATE.PRESENT : TILE_STATE.PENDING;
    }
    return TILE_STATE.PRESENT;
  }

  // 测试/手动用: 直接标记某些 key 已到达
  noteArrivals(versionId, keys) {
    const set = this.arrived.get(versionId);
    for (const k of keys) set.add(k);
  }

  // 依据服务端快照对账: 仍在 pending 集合里的保持 pending, 其余原 pending
  // 全部视为已到达(present)。只做 pending->present 单向迁移。
  reconcile(versionId, stillPendingPacked) {
    const idx = this.stateIndex.get(versionId);
    const arrived = this.arrived.get(versionId);
    const still = new Set();
    for (const k of stillPendingPacked) {
      const lv = k >> 20, tx = (k >> 10) & 1023, ty = k & 1023;
      still.add(`${lv},${tx},${ty}`);
    }
    for (const key of idx.keys()) {
      if (idx.get(key) === TILE_STATE.PENDING && !still.has(key)) arrived.add(key);
    }
  }

  _cacheGet(versionId, key) {
    return this.cache.get(versionId)?.get(key);
  }

  _cacheSet(versionId, key, entry) {
    if (!this.cache.has(versionId)) this.cache.set(versionId, new Map());
    const c = this.cache.get(versionId);
    c.set(key, entry);
    // 每版本缓存上限, 防止长时间拖动无限增长
    if (c.size > 1200) {
      const firstKey = c.keys().next().value;
      c.delete(firstKey);
    }
  }

  // 取某瓦片; 返回 { state, img? }。state 为 MISSING/PENDING 时无 img。
  async getTile(versionId, level, tx, ty, gen) {
    const key = `${level},${tx},${ty}`;
    const state = this.tileState(versionId, level, tx, ty);
    if (state === TILE_STATE.MISSING) return { state: TILE_STATE.MISSING };
    const cached = this._cacheGet(versionId, key);
    if (cached?.img) return { state: TILE_STATE.PRESENT, img: cached.img };
    if (state === TILE_STATE.PENDING) return { state: TILE_STATE.PENDING };

    const url = `/api/tile/${versionId}/${level}/${tx}/${ty}`;
    if (this.inflight.has(url)) {
      await this.inflight.get(url);
      if (gen !== this.loadGen) return { state: TILE_STATE.STALE };
      const c2 = this._cacheGet(versionId, key);
      return c2?.img ? { state: TILE_STATE.PRESENT, img: c2.img }
                     : { state: TILE_STATE.PENDING };
    }
    const p = (async () => {
      const res = await fetch(url, { cache: "force-cache" });
      if (!res.ok && res.status !== 204) throw new Error(`tile ${res.status}`);
      if (res.status === 204) {
        return { state: res.headers.get("X-Tile-State") || TILE_STATE.PENDING };
      }
      const blob = await res.blob();
      const bmp = await createImageBitmap(blob);
      return { state: TILE_STATE.PRESENT, img: bmp };
    })();
    this.inflight.set(url, p);
    let result;
    try {
      result = await p;
    } finally {
      this.inflight.delete(url);
    }
    if (gen !== this.loadGen) return { state: TILE_STATE.STALE };
    if (result.img) this._cacheSet(versionId, key, { img: result.img, state: TILE_STATE.PRESENT });
    return result;
  }

  // 找一个视口点可用的最粗回退层(用于细图 pending 时先显示粗图)
  fallbackLevel(versionId, level, tx, ty) {
    for (let lv = level + 1; lv < this.manifest.levels; lv++) {
      const factor = 1 << (lv - level);
      const ftx = Math.floor(tx / factor), fty = Math.floor(ty / factor);
      if (this.tileState(versionId, lv, ftx, fty) === TILE_STATE.PRESENT) {
        return { level: lv, tx: ftx, ty: fty, factor };
      }
    }
    return null;
  }
}

export { TILE_STATE };
