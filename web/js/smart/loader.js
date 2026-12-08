// 智能调度版加载器（v2）：
//  1. 只调度与当前视口相交的图块（双向裁剪，含小边距）
//  2. 按“图块中心到视口中心”的距离排序，屏幕中心优先
//  3. 并发上限 6（与浏览器同源连接数一致）
//  4. 视角切换后，不再需要的在途请求立即 AbortController 取消
//  5. 已完成图块进入会话缓存（Blob URL + Image），回到旧区域零请求复用，
//     并发出 cacheRevisit / 缓存角标，让用户能辨认缓存
//  6. 失败图块记入 failed，不阻塞缩略图底层；可手动重试

import { loadImage } from "../common/render.js";

const MAX_CONCURRENT = 6;
const SCHEDULE_MIN_K = 1.0;   // 低于此缩放不调度细图（缩略图本身已够清楚）
const VIEW_MARGIN = 64;       // 调度目标集相对视口的预取边距（世界单位）
const RETAIN_MARGIN = 240;    // 在途请求的保留范围：快速扫动时，只要还在“视口+保留带”
                              // 内就让它跑完（会进入缓存供返回），只有彻底离场才取消，
                              // 避免逐帧切换造成 abort/重请求抖动


function rectIntersectsView(t, b, pad) {
  return t.x + t.w > b.x0 - pad && t.x < b.x1 + pad &&
         t.y + t.h > b.y0 - pad && t.y < b.y1 + pad;
}

export class SmartLoader {
  constructor({ camera, metrics, renderer, zones, manifestUrl = "assets/tiles-manifest.json", onEvent }) {
    this.camera = camera;
    this.metrics = metrics;
    this.renderer = renderer;
    this.zones = zones;
    this.manifestUrl = manifestUrl;
    this.onEvent = onEvent || (() => {});

    this.tiles = [];
    this.byId = new Map();
    this.cache = new Map();        // tileId -> 条目（会话缓存）
    this.inflight = new Map();     // tileId -> { controller, recId }
    this.failed = new Set();
    this.queue = [];
    this.active = 0;
    this.gen = 0;
    this.prevVisible = new Set();
    this.activated = false;
  }

  async activate() {
    if (this.activated) return;
    this.activated = true;
    const res = await fetch(this.manifestUrl, { cache: "no-store" });
    if (!res.ok) throw new Error(`manifest HTTP ${res.status}`);
    const manifest = await res.json();
    this.tiles = manifest.tiles;
    for (const t of this.tiles) this.byId.set(t.id, t);
    this.metrics.mark("manifest-loaded");
    this.refresh();
    this.onEvent({ type: "activated", total: this.tiles.length });
  }

  /** 相机每次变化（shell 已用 rAF 合并）都会调用。 */
  onViewChange() {
    this.refresh();
  }

  refresh() {
    if (!this.activated || !this.tiles.length) return;
    this.gen += 1;

    if (this.camera.k < SCHEDULE_MIN_K) {
      // 缩得太远：取消所有在途细图，不排队新图
      for (const [id, job] of this.inflight) job.controller.abort();
      this.queue = [];
      this.prevVisible = new Set();
      return;
    }

    const b = this.camera.viewBounds();
    const vc = { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 };

    const desired = this.tiles.filter((t) => rectIntersectsView(t, b, VIEW_MARGIN));

    // 中心优先：距离视口中心越近越先加载
    desired.sort((a, z) => {
      const da = (a.x + a.w / 2 - vc.x) ** 2 + (a.y + a.h / 2 - vc.y) ** 2;
      const dz = (z.x + z.w / 2 - vc.x) ** 2 + (z.y + z.h / 2 - vc.y) ** 2;
      return da - dz;
    });
    const desiredIds = new Set(desired.map((t) => t.id));

    // 取消彻底离开“视口+保留带”的在途请求；仍在保留带内的请求继续跑完并缓存，
    // 这样快速连续扫过时不会因为每一帧的目标集变化而抖动取消
    for (const [id, job] of this.inflight) {
      const t = this.byId.get(id);
      if (t && !rectIntersectsView(t, b, RETAIN_MARGIN)) job.controller.abort();
    }

    // 缓存辨认：本次新进入视口、且命中会话缓存的图块
    for (const t of desired) {
      if (this.cache.has(t.id) && !this.prevVisible.has(t.id)) {
        this.metrics.cacheRevisit(t.id, t.zone);
        this.renderer.flashTile(t.id, 1600);
        this.onEvent({ type: "cache", tile: t });
      }
    }
    this.prevVisible = desiredIds;

    // 重建等待队列：只保留“未缓存 / 未在途 / 未失败”的目标图块
    this.queue = desired.filter((t) =>
      !this.cache.has(t.id) && !this.inflight.has(t.id) && !this.failed.has(t.id));
    this.pump();

    this.onEvent({
      type: "view",
      desired: desiredIds.size,
      inflight: this.inflight.size,
      queued: this.queue.length,
      cached: this.cache.size,
    });
  }

  pump() {
    while (this.active < MAX_CONCURRENT && this.queue.length) {
      const t = this.queue.shift();
      if (this.cache.has(t.id) || this.inflight.has(t.id)) continue;
      this.start(t);
    }
  }

  async start(t) {
    const controller = new AbortController();
    const rec = this.metrics.reqStart(t.id, t.zone, this.camera.viewBounds());
    this.inflight.set(t.id, { controller, recId: rec.id });
    this.active += 1;

    try {
      const res = await fetch(`assets/${t.file}`, { signal: controller.signal, cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const img = await loadImage(url);

      // 双重保险：若请求已被取消，丢弃解码结果，绝不写入画面，并闭合指标记录
      if (controller.signal.aborted) {
        URL.revokeObjectURL(url);
        this.metrics.reqEnd(rec.id, "abort");
        return;
      }
      const entry = { ...t, img, status: "ok", blobUrl: url, loadedAt: performance.now() };
      this.cache.set(t.id, entry);
      this.renderer.store.tiles.set(t.id, entry);
      this.metrics.reqEnd(rec.id, "ok");
      this.onEvent({ type: "tile-ok", tile: t, cachedTotal: this.cache.size });
    } catch (err) {
      if (err && err.name === "AbortError" || controller.signal.aborted) {
        this.metrics.reqEnd(rec.id, "abort");
      } else {
        this.failed.add(t.id);
        this.renderer.store.failures.set(t.id, t);
        this.metrics.reqEnd(rec.id, "error", err && err.message);
        this.onEvent({ type: "tile-error", tile: t, error: String(err && err.message) });
      }
    } finally {
      this.inflight.delete(t.id);
      this.active -= 1;
      this.pump();
    }
  }

  retryFailed() {
    for (const id of [...this.failed]) {
      this.failed.delete(id);
      this.renderer.store.failures.delete(id);
      const t = this.byId.get(id);
      if (t) this.queue.push(t);
    }
    this.pump();
    this.refresh();
  }

  getZoneStatus() {
    const byZone = new Map(this.zones.map((z) => [z.id, { zone: z.id, loaded: 0, total: 0 }]));
    for (const t of this.tiles) {
      const s = byZone.get(t.zone);
      if (s) s.total += 1;
    }
    for (const id of this.cache.keys()) {
      const t = this.byId.get(id);
      const s = t && byZone.get(t.zone);
      if (s) s.loaded += 1;
    }
    return [...byZone.values()];
  }

  getStats() {
    return {
      total: this.tiles.length,
      loaded: this.cache.size,
      failed: this.failed.size,
      inflight: this.inflight.size,
      queued: this.queue.length,
      cacheSize: this.cache.size,
      cacheRevisits: this.metrics.snapshot().cacheRevisitCount,
      aborted: this.metrics.snapshot().counts.aborted,
    };
  }
}
