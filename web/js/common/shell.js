// 两版共用的应用外壳：负责 DOM 装配、相机/渲染器/指标、首屏只加载 zones.json
// 与总览图；第一次越过细节缩放阈值（或点击“进入分区细图”）时才动态 import
// 对应策略加载器并拉取 tiles-manifest.json —— 细图构建资源在真正进入细节时加载。

import { createMetrics } from "./metrics.js";
import { Camera } from "./camera.js";
import { createRenderer } from "./render.js";
import { loadZones, zoneAt, zoneCenter } from "./geo.js";

const ENTER_K = 1.5;     // 越过该缩放视为“进入细节”，触发细图资源加载
const RENDER_K = 0.85;   // 低于该缩放只显示总览缩略图层

const $ = (id) => document.getElementById(id);

export async function boot({ mode, loaderUrl }) {
  const metrics = createMetrics();
  window.__METRICS__ = metrics;
  metrics.startSampling();

  const zonesDoc = await loadZones();
  const zones = zonesDoc.zones;
  const world = zonesDoc.world;

  const canvas = $("canvas");
  const camera = new Camera(canvas, world);
  const renderer = createRenderer(canvas, camera, metrics, world);

  // 首屏只加载总览小图（zones.json 内的相对路径以 assets/ 为基准）
  const overview = new Image();
  overview.src = `assets/${zonesDoc.overview.file}`;
  await new Promise((resolve, reject) => {
    overview.onload = resolve;
    overview.onerror = () => reject(new Error("overview.png 加载失败"));
  });
  renderer.setOverview(overview);

  // ------------------------------------------------------------- DOM 引用
  const hudZoom = $("hud-zoom");
  const hudView = $("hud-view");
  const hudNet = $("hud-net");
  const zoneListEl = $("zone-list");
  const cachePanel = $("cache-panel");
  const toastEl = $("toast");
  const banner = $("fallback-banner");
  const bannerCount = $("fallback-count");
  const btnRetry = $("btn-retry");
  const card = $("zone-card");
  const zcCode = $("zc-code");
  const zcName = $("zc-name");
  const zcDesc = $("zc-desc");

  let loader = null;
  let detailActive = false;
  let selectedZone = null;
  let viewQueued = false;
  let errorCount = 0;
  const lastToastAt = new Map();

  // ------------------------------------------------------------- 提示
  let toastTimer = null;
  function toast(msg, ms = 2200) {
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("show"), ms);
  }

  // ------------------------------------------------------------- 分区列表
  for (const z of zones) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.className = "zone-item";
    btn.dataset.zone = z.id;
    btn.innerHTML =
      `<span class="zl-dot" style="background:${z.accent}"></span>` +
      `<span class="zl-text"><span class="zl-code">${z.code} · ${z.id}</span>` +
      `<span class="zl-name">${z.name}</span></span>`;
    btn.addEventListener("click", () => selectZone(z, { focus: true }));
    li.appendChild(btn);
    zoneListEl.appendChild(li);
  }

  function highlightList() {
    for (const btn of zoneListEl.querySelectorAll(".zone-item")) {
      btn.classList.toggle("active", !!selectedZone && btn.dataset.zone === selectedZone.id);
    }
  }

  function selectZone(z, { focus = false } = {}) {
    selectedZone = z;
    renderer.setSelectedZone(z);
    zcCode.textContent = `${z.code} · ${z.id}`;
    zcCode.style.color = z.accent;
    zcName.textContent = z.name;
    zcDesc.textContent = z.desc;
    card.hidden = false;
    highlightList();
    if (focus) {
      enterDetail().then(() => {
        const c = zoneCenter(z);
        camera.focusWorld(c.x, c.y, 3.1);
        renderer.setDetailEnabled(camera.k >= RENDER_K);
      });
    }
  }

  function closeCard() {
    card.hidden = true;
    selectedZone = null;
    renderer.setSelectedZone(null);
    highlightList();
  }
  $("zc-close").addEventListener("click", closeCard);
  $("zc-zoom").addEventListener("click", () => {
    if (selectedZone) selectZone(selectedZone, { focus: true });
  });
  window.addEventListener("keydown", (e) => { if (e.key === "Escape") closeCard(); });

  // ------------------------------------------------------------- 细节懒加载门控
  async function enterDetail() {
    if (detailActive) return;
    detailActive = true;
    metrics.mark("detail-enter");
    try {
      const mod = await import(loaderUrl);
      const LoaderCtor = mode === "smart" ? mod.SmartLoader : mod.NaiveLoader;
      loader = new LoaderCtor({
        camera, metrics, renderer, zones,
        onEvent: handleLoaderEvent,
      });
      await loader.activate();
      scheduleViewRefresh();
      toast(mode === "smart" ? "已进入细节：仅加载当前视口图块" : "已进入细节：开始批量请求分区细图", 1800);
    } catch (err) {
      detailActive = false;
      console.error("detail loader failed", err);
      toast("细节资源加载失败，仍可使用缩略图浏览");
    }
  }

  function handleLoaderEvent(ev) {
    if (ev.type === "tile-error") {
      errorCount += 1;
      banner.hidden = false;
      const uniqueFailed = loader && loader.failed ? loader.failed.size : errorCount;
      bannerCount.textContent = String(uniqueFailed);
    } else if (ev.type === "cache") {
      const z = zones.find((zz) => zz.id === ev.tile.zone);
      const key = ev.tile.zone;
      const now = performance.now();
      if (now - (lastToastAt.get(key) || 0) > 2500) {
        lastToastAt.set(key, now);
        toast(`回到「${z ? z.name : ev.tile.zone}」：细图命中会话缓存，直接显示`, 1800);
      }
    }
  }

  btnRetry.addEventListener("click", () => {
    if (!loader) return;
    errorCount = 0;
    banner.hidden = true;
    loader.retryFailed();
    toast("已重试失败图块");
  });

  $("btn-enter-detail").addEventListener("click", () => {
    enterDetail().then(() => {
      const c = camera.centerWorld();
      // 若当前还在总览级别，则聚焦剖面中部并放大
      if (camera.k < ENTER_K) camera.focusWorld(world.width / 2, world.height / 2.2, 2.8);
      renderer.setDetailEnabled(camera.k >= RENDER_K);
      scheduleViewRefresh();
    });
  });

  $("btn-reset").addEventListener("click", () => {
    closeCard();
    camera.fit();
    renderer.setDetailEnabled(detailActive && camera.k >= RENDER_K);
    scheduleViewRefresh();
  });

  // ------------------------------------------------------------- 相机接线
  function scheduleViewRefresh() {
    if (viewQueued) return;
    viewQueued = true;
    requestAnimationFrame(() => {
      viewQueued = false;
      renderer.setDetailEnabled(detailActive && camera.k >= RENDER_K);
      if (loader) loader.onViewChange();
    });
  }

  camera.onChange = () => {
    hudZoom.textContent = `缩放 ${camera.k.toFixed(2)}×`;
    const c = camera.centerWorld();
    const z = zoneAt(zones, c.x, c.y);
    hudView.textContent = z ? `中心分区 ${z.code} ${z.name}` : "中心区域 —";
    if (!detailActive && camera.k >= ENTER_K) {
      enterDetail();
    }
    scheduleViewRefresh();
  };
  camera.onClick = (sx, sy) => {
    const w = camera.screenToWorld(sx, sy);
    const z = zoneAt(zones, w.x, w.y);
    if (z) selectZone(z, { focus: false });
  };

  window.addEventListener("resize", () => {
    camera.syncSize();
    scheduleViewRefresh();
  });
  new ResizeObserver(() => { camera.syncSize(); scheduleViewRefresh(); }).observe(canvas);

  // ------------------------------------------------------------- HUD / 缓存面板
  function renderPanel() {
    const stats = loader ? loader.getStats() : { total: zones.length * 6, loaded: 0, failed: 0, inflight: 0 };
    hudNet.textContent = loader
      ? `在途 ${stats.inflight} · 图块 ${stats.loaded}/${stats.total} · 失败 ${stats.failed}`
      : "缩略图模式 · 细图未加载";

    if (!loader) {
      cachePanel.innerHTML = `<span class="cp-empty">尚未进入细节，细图资源不会在首屏加载</span>`;
      return;
    }
    const status = loader.getZoneStatus();
    const chips = status.map((s) => {
      const cls = s.loaded === s.total ? "chip full" : s.loaded > 0 ? "chip partial" : "chip none";
      return `<span class="${cls}" title="${s.zone} 已缓存 ${s.loaded}/${s.total}">${s.zone} ${s.loaded}/${s.total}</span>`;
    }).join("");
    const extra = mode === "smart"
      ? `<div class="cp-line">缓存复用 <b>${stats.cacheRevisits ?? 0}</b> 次 · 已取消过期请求 <b>${stats.aborted ?? 0}</b> 个</div>`
      : `<div class="cp-line">基线版不做取消与缓存复用识别 · 已请求 ${stats.requested ?? stats.loaded} 块</div>`;
    cachePanel.innerHTML = `<div class="chips">${chips}</div>${extra}`;
  }
  setInterval(renderPanel, 200);
  renderPanel();

  // 初始 HUD
  hudZoom.textContent = `缩放 ${camera.k.toFixed(2)}×`;
  hudView.textContent = "中心区域 全域";

  // ------------------------------------------------------------- 测试/自动化钩子
  window.__APP__ = {
    mode,
    metrics,
    camera,
    zones,
    renderer,
    get loader() { return loader; },
    ready: true,
    getState() {
      return {
        mode,
        ...camera.state(),
        detailActive,
        selected: selectedZone ? selectedZone.id : null,
        cardVisible: !card.hidden,
        cardText: card.hidden ? null : {
          code: zcCode.textContent, name: zcName.textContent, desc: zcDesc.textContent,
        },
        loader: loader ? loader.getStats() : null,
        errorCount,
        bannerVisible: !banner.hidden,
      };
    },
    async focusZone(id, kTarget = 3.1) {
      const z = zones.find((zz) => zz.id === id);
      if (!z) throw new Error(`unknown zone ${id}`);
      selectZone(z, { focus: false });
      await enterDetail();
      const c = zoneCenter(z);
      camera.focusWorld(c.x, c.y, kTarget);
      renderer.setDetailEnabled(camera.k >= RENDER_K);
      scheduleViewRefresh();
    },
    mark: (name) => metrics.mark(name),
  };
  window.__APP_READY__ = true;
  metrics.mark("app-ready");

  return { metrics, camera, renderer, zones };
}
