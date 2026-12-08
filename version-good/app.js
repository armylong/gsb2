/*
 * 优化版放大镜
 * 设计要点(与 version-bad 对照):
 *  - 放大镜节点与高清图都在"首次激活"时才创建/请求, 默认阅读页零相关开销
 *  - position: fixed + transform/opacity 动画: 不进入文档流, 开合移动不引起重排
 *  - 观察点用区域内归一化坐标 (fx, fy) 表达, 连续缩放只改 background-size, 锚点不漂移
 *  - 每次激活/交接/取消都换发 token, 迟到的高清图只进缓存, 不会把界面重新弹出来
 *  - 所有交互打 performance.mark 并在 window.__lensDebug 留痕, 供真实浏览器归因分析
 */
(() => {
  "use strict";

  const ZOOM_MIN = 1.6;
  const ZOOM_MAX = 4.0;
  const ZOOM_STEP = 0.35;
  const KEY_STEP = 26;          // 方向键每次移动的 CSS 像素
  const KEY_STEP_BIG = 52;      // Shift + 方向键
  const LENS_HALF = 120;        // 与 CSS 中 --lens-size: 240px 对应

  const regions = Array.from(document.querySelectorAll(".zoom-region"));

  /* ---------------- 调试/性能埋点 ---------------- */
  const dbg = (window.__lensDebug = {
    version: "good",
    seq: 0,
    events: [],
    frames: [],
    layoutShifts: [],
    longTasks: [],
    highRequests: [],
    state: () => snapshot(),
  });

  function emit(type, extra) {
    const ev = { id: ++dbg.seq, type, t: performance.now(), ...(extra || {}) };
    dbg.events.push(ev);
    performance.mark(`lens:${type}#${ev.id}`);
    return ev.id;
  }

  // rAF 帧监测: 每帧间隔归因到最近一次交互事件, 测试可直接按事件 id 统计掉帧
  let lastFrameT = 0;
  let lastEventId = 0;
  function frameLoop(t) {
    if (lastFrameT) {
      dbg.frames.push({ t, dt: t - lastFrameT, eventId: lastEventId });
      if (dbg.frames.length > 4000) dbg.frames.splice(0, dbg.frames.length - 4000);
    }
    lastFrameT = t;
    requestAnimationFrame(frameLoop);
  }
  requestAnimationFrame(frameLoop);

  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      dbg.layoutShifts.push({
        value: e.value,
        startTime: e.startTime,
        hadRecentInput: e.hadRecentInput,
      });
    }
  }).observe({ type: "layout-shift", buffered: true });

  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      dbg.longTasks.push({ startTime: e.startTime, duration: e.duration });
    }
  }).observe({ type: "longtask", buffered: true });

  /* ---------------- 放大镜状态 ---------------- */
  let lens = null;              // 懒创建
  let layerLow = null;
  let layerHigh = null;
  const imageCache = new Map(); // region -> { status: 'loading'|'ready', src }
  let loadToken = 0;            // 竞态令牌: 每次激活/交接/取消换发

  const state = {
    open: false,
    mode: null,                 // 'pointer' | 'keyboard'
    region: null,
    fx: 0.5,
    fy: 0.5,
    zoom: 2.2,
  };

  function snapshot() {
    return {
      open: state.open,
      mode: state.mode,
      regionId: state.region ? state.region.id : null,
      zoom: state.zoom,
      fx: state.fx,
      fy: state.fy,
      lensInDOM: Boolean(lens && lens.isConnected),
      highRequests: dbg.highRequests.slice(),
    };
  }

  /* ---------------- 懒创建放大镜 DOM(首次交互前文档里不存在) ---------------- */
  function ensureLens() {
    if (lens) return;
    lens = document.createElement("div");
    lens.className = "magnifier";
    lens.setAttribute("aria-hidden", "true");
    layerLow = document.createElement("div");
    layerLow.className = "magnifier__layer magnifier__layer--low";
    layerHigh = document.createElement("div");
    layerHigh.className = "magnifier__layer magnifier__layer--high";
    const loader = document.createElement("div");
    loader.className = "magnifier__loader";
    loader.textContent = "高清加载中";
    const badge = document.createElement("div");
    badge.className = "magnifier__badge";
    lens.append(layerLow, layerHigh, loader, badge);
    document.body.appendChild(lens);
    emit("lens-dom-created");
  }

  /* ---------------- 几何: 全部只读写 transform 与 background, 不碰文档流 ---------------- */
  function pointFromEvent(region, ev) {
    const r = region.getBoundingClientRect();
    return {
      fx: Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)),
      fy: Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)),
    };
  }

  function render() {
    const region = state.region;
    if (!region || !lens) return;
    const r = region.getBoundingClientRect();
    const centerX = r.left + state.fx * r.width;
    const centerY = r.top + state.fy * r.height;
    // 视口内夹取, 滚出边缘时放大镜不飞出屏幕
    const cx = Math.min(Math.max(centerX, LENS_HALF), window.innerWidth - LENS_HALF);
    const cy = Math.min(Math.max(centerY, LENS_HALF), window.innerHeight - LENS_HALF);
    lens.style.setProperty("--lx", `${cx - LENS_HALF}px`);
    lens.style.setProperty("--ly", `${cy - LENS_HALF}px`);

    const bgW = r.width * state.zoom;
    const bgH = r.height * state.zoom;
    const size = `${bgW}px ${bgH}px`;
    // 让标本上的 (fx,fy) 点始终落在镜片中心
    const posX = LENS_HALF - state.fx * bgW;
    const posY = LENS_HALF - state.fy * bgH;
    const pos = `${posX}px ${posY}px`;
    for (const layer of (layerHigh.classList.contains("is-ready") ? [layerLow, layerHigh] : [layerLow])) {
      layer.style.backgroundSize = size;
      layer.style.backgroundPosition = pos;
    }
    lens.querySelector(".magnifier__badge").textContent = `${state.zoom.toFixed(1)}× 高清`;
  }

  function setLowLayer(region) {
    const img = region.querySelector(".zoom-region__img");
    layerLow.style.backgroundImage = `url("${img.currentSrc || img.src}")`;
    layerHigh.classList.remove("is-ready");
    layerHigh.style.backgroundImage = "";
    lens.classList.remove("is-loaded");
  }

  /* ---------------- 高清图懒加载(带竞态令牌) ---------------- */
  function requestHighRes(region, token) {
    const cached = imageCache.get(region);
    if (cached && cached.status === "ready") {
      layerHigh.style.backgroundImage = `url("${cached.src}")`;
      layerHigh.classList.add("is-ready");
      lens.classList.add("is-loaded");
      render();
      return;
    }
    if (cached && cached.status === "loading") return; // 同一个 Image 在途, 等它即可

    const src = region.dataset.high;
    imageCache.set(region, { status: "loading", src });
    if (!dbg.highRequests.includes(src)) dbg.highRequests.push(src);
    emit("high-request", { region: region.id, src, token });

    const img = new Image();
    img.onload = () => {
      imageCache.set(region, { status: "ready", src }); // 无论是否过期都先写缓存
      if (token !== loadToken || state.region !== region || !state.open) {
        emit("high-late-ignored", { region: region.id, token }); // 迟到响应: 只进缓存, 不弹窗
        return;
      }
      layerHigh.style.backgroundImage = `url("${src}")`;
      layerHigh.classList.add("is-ready");
      lens.classList.add("is-loaded");
      render();
      emit("high-ready", { region: region.id, token });
    };
    img.onerror = () => {
      imageCache.delete(region);
      emit("high-error", { region: region.id, token });
    };
    img.src = src;
  }

  /* ---------------- 开合 ---------------- */
  function open(region, fx, fy, mode) {
    ensureLens();
    const wasOpen = state.open;
    state.open = true;
    state.mode = mode;
    state.region = region;
    state.fx = fx;
    state.fy = fy;
    if (!wasOpen) state.zoom = 2.2;
    region.classList.add("is-active");
    setLowLayer(region);
    render();
    // 先落位再下一帧加 class, 避免从初始 offscreen 位置带来的过渡跳跃
    requestAnimationFrame(() => lens.classList.add("is-open"));
    const token = ++loadToken;
    requestHighRes(region, token);
    lastEventId = emit("activate", { region: region.id, fx, fy, mode, token });
  }

  function handoff(nextRegion, ev) {
    state.region.classList.remove("is-active");
    state.region = nextRegion;
    nextRegion.classList.add("is-active");
    const { fx, fy } = pointFromEvent(nextRegion, ev);
    state.fx = fx;
    state.fy = fy;
    setLowLayer(nextRegion);
    render();
    const token = ++loadToken;
    requestHighRes(nextRegion, token);
    lastEventId = emit("handoff", { region: nextRegion.id, fx, fy, token });
  }

  function close(reason) {
    if (!state.open) return;
    const region = state.region;
    region.classList.remove("is-active");
    lens.classList.remove("is-open");
    state.open = false;
    state.mode = null;
    state.region = null;
    loadToken++; // 在途加载全部作废 UI 资格(缓存仍会写入)
    lastEventId = emit("deactivate", { region: region.id, reason });
  }

  /* ---------------- 指针通路 ---------------- */
  function regionAtPoint(x, y) {
    const el = document.elementFromPoint(x, y);
    return el ? el.closest(".zoom-region") : null;
  }

  let pointerActive = false;

  document.addEventListener("pointerdown", (ev) => {
    const region = ev.target.closest && ev.target.closest(".zoom-region");
    if (!region) return;
    ev.preventDefault();
    pointerActive = true;
    // 不调用 setPointerCapture: 捕获会把 move 事件锁死在原区域,
    // 这里需要 elementFromPoint 支持按住滑过另一块标本时的连续交接
    const { fx, fy } = pointFromEvent(region, ev);
    open(region, fx, fy, "pointer");
  });

  document.addEventListener("pointermove", (ev) => {
    if (!pointerActive || !state.open) return;
    const under = regionAtPoint(ev.clientX, ev.clientY);
    if (under && under !== state.region) {
      handoff(under, ev); // 按住滑过另一块标本: 不松手连续交接
      return;
    }
    if (!under) return;
    const { fx, fy } = pointFromEvent(state.region, ev);
    state.fx = fx;
    state.fy = fy;
    render(); // 只写 CSS 变量 -> transform, 无 layout
    lastEventId = emit("move", { region: state.region.id, fx, fy });
  });

  function endPointer(ev) {
    if (!pointerActive) return;
    pointerActive = false;
    close(ev.type === "pointercancel" ? "cancel" : "pointerup");
  }
  document.addEventListener("pointerup", endPointer);
  document.addEventListener("pointercancel", endPointer);

  /* ---------------- 滚轮连续缩放(ctrl/⌘+滚轮; 普通滚轮留给页面滚动) ---------------- */
  document.addEventListener(
    "wheel",
    (ev) => {
      if (!state.open || !(ev.ctrlKey || ev.metaKey)) return;
      ev.preventDefault();
      const prev = state.zoom;
      state.zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, prev - Math.sign(ev.deltaY) * ZOOM_STEP));
      render(); // fx/fy 不变 -> 观察点钉在镜片中心
      lastEventId = emit("zoom", { region: state.region.id, zoom: state.zoom });
    },
    { passive: false }
  );

  /* ---------------- 键盘通路 ---------------- */
  for (const region of regions) {
    region.addEventListener("keydown", (ev) => {
      const step = ev.shiftKey ? KEY_STEP_BIG : KEY_STEP;
      if (!state.open && (ev.key === "Enter" || ev.key === " ")) {
        ev.preventDefault();
        open(region, 0.5, 0.5, "keyboard");
        return;
      }
      if (!state.open || state.region !== region) return;
      switch (ev.key) {
        case "Escape":
          ev.preventDefault();
          close("escape");
          return;
        case "ArrowLeft":
        case "ArrowRight":
        case "ArrowUp":
        case "ArrowDown": {
          ev.preventDefault();
          const r = region.getBoundingClientRect();
          const dx = (ev.key === "ArrowLeft" ? -step : ev.key === "ArrowRight" ? step : 0) / r.width;
          const dy = (ev.key === "ArrowUp" ? -step : ev.key === "ArrowDown" ? step : 0) / r.height;
          state.fx = Math.min(1, Math.max(0, state.fx + dx));
          state.fy = Math.min(1, Math.max(0, state.fy + dy));
          render();
          lastEventId = emit("key-move", { region: region.id, fx: state.fx, fy: state.fy });
          return;
        }
        case "+":
        case "=":
          ev.preventDefault();
          state.zoom = Math.min(ZOOM_MAX, state.zoom + ZOOM_STEP);
          render();
          lastEventId = emit("zoom", { region: region.id, zoom: state.zoom });
          return;
        case "-":
        case "_":
          ev.preventDefault();
          state.zoom = Math.max(ZOOM_MIN, state.zoom - ZOOM_STEP);
          render();
          lastEventId = emit("zoom", { region: region.id, zoom: state.zoom });
          return;
        case "Enter":
        case " ":
          ev.preventDefault();
          close("enter-toggle");
          return;
      }
    });
  }

  /* ---------------- 滚动/缩放窗口: 固定定位的镜片重新锚定当前观察点 ---------------- */
  let reanchorQueued = false;
  function reanchor() {
    if (!state.open || reanchorQueued) return;
    reanchorQueued = true;
    requestAnimationFrame(() => {
      reanchorQueued = false;
      if (state.open) render();
    });
  }
  window.addEventListener("scroll", reanchor, { passive: true, capture: true });
  window.addEventListener("resize", reanchor);

  emit("boot");
})();
