// 基线版加载器（v1，对照实现）——复现常见的“一边缩放一边换区域，请求一大堆
// 画面里根本看不到的细图”的写法：
//  1. 视角变化时，只要分区与“横向视野 + 大留白”相交，就把该分区【全部 2×3 张】
//     图块一次性发出（不做纵向视口裁剪、不做 LOD 判断）
//  2. 无并发上限、无优先级、无 AbortController：旧区域晚回来的请求照样跑完
//  3. 已请求过的 tileId 仅做去重，没有调度代际、没有缓存命中识别、没有失败兜底 UI
//  4. 完成的图块同样放进共享渲染器的世界坐标图层（位置正确，但大量请求被浪费）

import { loadImage } from "../common/render.js";

const PAD_X = 150; // 粗暴的横向预取留白（世界单位）

export class NaiveLoader {
  constructor({ camera, metrics, renderer, zones, manifestUrl = "assets/tiles-manifest.json", onEvent }) {
    this.camera = camera;
    this.metrics = metrics;
    this.renderer = renderer;
    this.zones = zones;
    this.manifestUrl = manifestUrl;
    this.onEvent = onEvent || (() => {});

    this.tiles = [];
    this.byId = new Map();
    this.tilesByZone = new Map();
    this.requested = new Set();  // 仅按 id 去重（v1 的“缓存”只是不去重而已）
    this.loaded = new Map();
    this.failed = new Set();
    this.active = 0;
    this.activated = false;
  }

  async activate() {
    if (this.activated) return;
    this.activated = true;
    const res = await fetch(this.manifestUrl, { cache: "no-store" });
    if (!res.ok) throw new Error(`manifest HTTP ${res.status}`);
    const manifest = await res.json();
    this.tiles = manifest.tiles;
    for (const t of this.tiles) {
      this.byId.set(t.id, t);
      if (!this.tilesByZone.has(t.zone)) this.tilesByZone.set(t.zone, []);
      this.tilesByZone.get(t.zone).push(t);
    }
    this.metrics.mark("manifest-loaded");
    this.refresh();
    this.onEvent({ type: "activated", total: this.tiles.length });
  }

  onViewChange() {
    this.refresh();
  }

  refresh() {
    if (!this.activated || !this.tiles.length) return;
    const b = this.camera.viewBounds();
    const x0 = b.x0 - PAD_X;
    const x1 = b.x1 + PAD_X;

    // 只按横向范围选分区，且每区拉全部行 —— 纵向不在画面内的图块也全部请求
    const wantedZones = this.zones.filter((z) => z.x1 >= x0 && z.x0 <= x1);
    let fired = 0;
    for (const z of wantedZones) {
      for (const t of this.tilesByZone.get(z.id) || []) {
        if (this.requested.has(t.id)) continue;
        this.requestTile(t);
        fired += 1;
      }
    }
    if (fired) this.onEvent({ type: "wave", fired, wantedZones: wantedZones.map((z) => z.id) });
  }

  requestTile(t) {
    this.requested.add(t.id);
    this.active += 1;
    const rec = this.metrics.reqStart(t.id, t.zone, this.camera.viewBounds());

    // 刻意不使用 AbortController：任何已发出的请求都会跑到结束
    fetch(`assets/${t.file}`, { cache: "no-store" })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.blob();
      })
      .then((blob) => loadImage(URL.createObjectURL(blob)))
      .then((img) => {
        const entry = { ...t, img, status: "ok", loadedAt: performance.now() };
        this.loaded.set(t.id, entry);
        this.renderer.store.tiles.set(t.id, entry);
        this.metrics.reqEnd(rec.id, "ok");
        this.onEvent({ type: "tile-ok", tile: t, loadedTotal: this.loaded.size });
      })
      .catch((err) => {
        this.failed.add(t.id);
        this.renderer.store.failures.set(t.id, t);
        this.metrics.reqEnd(rec.id, "error", err && err.message);
        this.onEvent({ type: "tile-error", tile: t, error: String(err && err.message) });
      })
      .finally(() => {
        this.active -= 1;
      });
  }

  retryFailed() {
    // v1 没有失败重试入口（按钮在基线页不显示/禁用），保留接口一致性
    for (const id of [...this.failed]) {
      this.failed.delete(id);
      this.renderer.store.failures.delete(id);
      this.requested.delete(id);
      const t = this.byId.get(id);
      if (t) this.requestTile(t);
    }
  }

  getZoneStatus() {
    return this.zones.map((z) => ({
      zone: z.id,
      loaded: (this.tilesByZone.get(z.id) || []).filter((t) => this.loaded.has(t.id)).length,
      total: (this.tilesByZone.get(z.id) || []).length,
    }));
  }

  getStats() {
    const snap = this.metrics.snapshot();
    return {
      total: this.tiles.length,
      loaded: this.loaded.size,
      failed: this.failed.size,
      inflight: this.active,
      queued: 0,
      cacheSize: this.loaded.size,
      cacheRevisits: 0,
      aborted: snap.counts.aborted,
      requested: this.requested.size,
    };
  }
}
