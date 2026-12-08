/*
 * 对照版放大镜(刻意的性能反模式, 仅用于对比测量)
 * 功能与 version-good 完全等价: 懒加载、竞态令牌、指针/键盘、跨区域交接、锚点缩放。
 * 渲染反模式:
 *  - 放大镜 absolute 定位并挂进 region 文档流, 移动写 top/left、开合过渡 width/height
 *  - 每次 render() 先读 getBoundingClientRect() 再写样式 => 强制同步布局(layout thrash)
 *  - 打开时往 region 里插入占真实高度的 spacer, 关闭时移除 => 页面内容被推挤, 产生 LayoutShift
 *  - 无 will-change / contain, 所有动画属性都是 layout 级
 */
(() => {
  "use strict";

  const ZOOM_MIN = 1.6;
  const ZOOM_MAX = 4.0;
  const ZOOM_STEP = 0.35;
  const KEY_STEP = 26;
  const KEY_STEP_BIG = 52;
  const LENS_SIZE = 240;

  const regions = Array.from(document.querySelectorAll(".zoom-region"));

  /* ---------------- 调试/性能埋点(与优化版同构, 报告可直接对比) ---------------- */
  const dbg = (window.__lensDebug = {
    version: "bad",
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

  /* ---------------- 状态 ---------------- */
  let lens = null;
  let spacer = null;
  let layerLow = null;
  let layerHigh = null;
  const imageCache = new Map();
  let loadToken = 0;

  const state = {
    open: false,
    mode: null,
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
      spacerInDOM: Boolean(spacer && spacer.isConnected),
      highRequests: dbg.highRequests.slice(),
    };
  }

  /* ---------------- 懒创建(节点首次交互才进 DOM) ---------------- */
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
    // 反模式: absolute 节点挂在 body 文档流坐标里(优化版是 fixed 合成层, 不占文档几何)
    document.body.appendChild(lens);
    emit("lens-dom-created");
  }

  /* ---------------- 反模式 2: 占位节点推挤文档流 ----------------
     注意必须插在 overflow:hidden 的 figure 之外(grid 容器里),
     否则会被 figure 裁掉而无法改变外层几何 */
  function insertSpacer(region) {
    spacer = document.createElement("div");
    spacer.className = "magnifier-spacer";
    spacer.textContent = "放大镜占位节点（对照版：它占据真实文档高度，开合会推挤后续内容）";
    region.insertAdjacentElement("afterend", spacer);
  }
  function removeSpacer() {
    if (spacer && spacer.isConnected) spacer.remove();
    spacer = null;
  }

  /* ---------------- 几何: 读-写 DOM 的强制同步布局路径 ---------------- */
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

    // 反模式 3: 先强制读取布局(若上一帧有挂起的样式写入, 这里触发同步 reflow)
    const r = region.getBoundingClientRect();
    const lensRect = lens.getBoundingClientRect();
    void lensRect.width;
    void r.height;
    if (spacer) void spacer.offsetHeight; // 再读一次, 扩大 thrash 面

    const centerX = r.left + state.fx * r.width + window.scrollX;
    const centerY = r.top + state.fy * r.height + window.scrollY;
    // 反模式 1: 写 layout 级属性(优化版只写 transform 变量)
    lens.style.left = `${centerX - LENS_SIZE / 2}px`;
    lens.style.top = `${centerY - LENS_SIZE / 2}px`;

    const bgW = r.width * state.zoom;
    const bgH = r.height * state.zoom;
    const size = `${bgW}px ${bgH}px`;
    const posX = LENS_SIZE / 2 - state.fx * bgW;
    const posY = LENS_SIZE / 2 - state.fy * bgH;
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

  /* ---------------- 高清懒加载 + 竞态令牌(与优化版一致) ---------------- */
  function requestHighRes(region, token) {
    const cached = imageCache.get(region);
    if (cached && cached.status === "ready") {
      layerHigh.style.backgroundImage = `url("${cached.src}")`;
      layerHigh.classList.add("is-ready");
      lens.classList.add("is-loaded");
      render();
      return;
    }
    if (cached && cached.status === "loading") return;

    const src = region.dataset.high;
    imageCache.set(region, { status: "loading", src });
    if (!dbg.highRequests.includes(src)) dbg.highRequests.push(src);
    emit("high-request", { region: region.id, src, token });

    const img = new Image();
    img.onload = () => {
      imageCache.set(region, { status: "ready", src });
      if (token !== loadToken || state.region !== region || !state.open) {
        emit("high-late-ignored", { region: region.id, token });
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
    if (!wasOpen) insertSpacer(region); // 反模式 2: 真实高度节点推挤文档流
    state.open = true;
    state.mode = mode;
    state.region = region;
    state.fx = fx;
    state.fy = fy;
    if (!wasOpen) state.zoom = 2.2;
    region.classList.add("is-active");
    setLowLayer(region);
    render();
    requestAnimationFrame(() => lens.classList.add("is-open")); // width/height 过渡 => 逐帧 reflow
    const token = ++loadToken;
    requestHighRes(region, token);
    lastEventId = emit("activate", { region: region.id, fx, fy, mode, token });
  }

  function handoff(nextRegion, ev) {
    state.region.classList.remove("is-active");
    // 占位节点搬到新区域之后: remove + insert 两次 DOM 几何变化都触发 reflow
    if (spacer) nextRegion.insertAdjacentElement("afterend", spacer);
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
    removeSpacer(); // 反模式 2: 文档高度回弹
    state.open = false;
    state.mode = null;
    state.region = null;
    loadToken++;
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
    // 不调用 setPointerCapture: 捕获会把 move 事件锁死在原区域, 无法 elementFromPoint 交接
    const { fx, fy } = pointFromEvent(region, ev);
    open(region, fx, fy, "pointer");
  });

  document.addEventListener("pointermove", (ev) => {
    if (!pointerActive || !state.open) return;
    const under = regionAtPoint(ev.clientX, ev.clientY);
    if (under && under !== state.region) {
      handoff(under, ev);
      return;
    }
    if (!under) return;
    const { fx, fy } = pointFromEvent(state.region, ev);
    state.fx = fx;
    state.fy = fy;
    render();
    lastEventId = emit("move", { region: state.region.id, fx, fy });
  });

  function endPointer(ev) {
    if (!pointerActive) return;
    pointerActive = false;
    close(ev.type === "pointercancel" ? "cancel" : "pointerup");
  }
  document.addEventListener("pointerup", endPointer);
  document.addEventListener("pointercancel", endPointer);

  /* ---------------- 缩放 ---------------- */
  document.addEventListener(
    "wheel",
    (ev) => {
      if (!state.open || !(ev.ctrlKey || ev.metaKey)) return;
      ev.preventDefault();
      state.zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, state.zoom - Math.sign(ev.deltaY) * ZOOM_STEP));
      render();
      lastEventId = emit("zoom", { region: state.region.id, zoom: state.zoom });
    },
    { passive: false }
  );

  /* ---------------- 键盘 ---------------- */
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

  /* ---------------- 滚动/窗口变化 ---------------- */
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
