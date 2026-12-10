/* fixed-app.js —— 修正产物的锚点与历史位置管理。
 *
 * 与朴素产物的差别只有“如何对待滚动位置”，资源 URL、加载顺序完全一致：
 *  1. scrollRestoration = manual，位置由本文件自己存、自己恢复；
 *  2. 初始按 #hash / ?target= 主动跳到目标，并记录目标的文档参考位置；
 *  3. 图片 load、字体 loadingdone、ResizeObserver 等引起布局变化后，
 *     若仍处于“锚点跟随”状态，按偏差补偿滚动，让目标始终贴住视口参考线；
 *  4. 用户一旦主动滚动/触摸/按键，锚点跟随永久解除，之后绝不强行拉回；
 *  5. popstate 时恢复离开该历史条目时记录的位置（有 hash 目标则回到该目标）。
 */
(function () {
  "use strict";

  var probe = window.__PROBE__ || { mark: function () {}, sample: function () {} };
  var log = function (type, detail) { probe.mark(type, detail || {}); };

  /* ---------- 状态 ---------- */
  if ("scrollRestoration" in history) history.scrollRestoration = "manual";

  var params = new URLSearchParams(location.search);
  var initialId = (location.hash || "").slice(1) || params.get("target") || "";

  var state = {
    mode: initialId ? "anchor" : "free", // anchor：跟随锚点；free：不干预
    anchorId: initialId,
    locked: false,        // 用户主动操作后永久锁定，停止一切补偿
    positions: Object.create(null), // history.state.key -> { y, anchorId }
    key: "k" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    settled: 0
  };

  /* ---------- 工具 ---------- */
  function targetEl() {
    return state.anchorId ? document.getElementById(state.anchorId) : null;
  }
  function jumpTo(el, reason) {
    var y = el.getBoundingClientRect().top + window.scrollY;
    // 探针已包装 scrollTo，会把本次滚动归类为 program，这里只补语义标记
    window.scrollTo(0, y);
    log(reason || "anchor-jump", { id: state.anchorId, y: Math.round(y) });
  }

  /* ---------- 用户意图：一旦捕获，永久解除锚点跟随 ---------- */
  function onUserIntent(ev) {
    if (state.locked) return;
    state.locked = true;
    state.mode = "free";
    log("user-scroll-lock", { via: ev.type });
  }
  ["wheel", "touchmove", "keydown", "pointerdown"].forEach(function (ev) {
    window.addEventListener(ev, onUserIntent, { passive: true, capture: true });
  });

  /* ---------- 资源驱动的锚点补偿 ---------- */
  var pending = false;
  function scheduleCorrect(reason) {
    if (state.locked || state.mode !== "anchor") return;
    if (pending) return;
    pending = true;
    // 双 rAF + 短延时，等本轮布局（图片解码、字体替换）彻底结算
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        setTimeout(runCorrect, 60);
      });
    });
    log("correct-scheduled", { reason: reason || "" });
  }
  function runCorrect() {
    pending = false;
    if (state.locked || state.mode !== "anchor") return;
    var el = targetEl();
    if (!el) return;
    var top = el.getBoundingClientRect().top;
    if (Math.abs(top) < 1) {
      state.settled += 1;
      log("correct-noop", { top: Math.round(top) });
      return;
    }
    state.settled = 0;
    window.scrollBy(0, top); // 把目标重新拉回视口参考线（y = 0）
    log("anchor-correct", { delta: Math.round(top) });
  }

  // 图片：慢图到达后 figure 从占位切回普通流（fixed CSS 已预留尺寸，
  // 这里仍监听 load 以覆盖字体/子像素误差），同时给 figure 加 loaded 态
  document.addEventListener("load", function (ev) {
    var img = ev.target;
    if (img && img.tagName === "IMG") {
      var fig = img.closest("figure");
      if (fig) fig.classList.add("is-loaded");
      log("figure-loaded", { id: fig ? fig.id : "" });
      scheduleCorrect("img-load");
    }
  }, true);

  // 晚到字体
  if (document.fonts && document.fonts.addEventListener) {
    document.fonts.addEventListener("loadingdone", function () {
      scheduleCorrect("font-loadingdone");
    });
  }

  // 兜底：任何元素尺寸变化（ResizeObserver 覆盖字体回流等无资源事件）
  if (window.ResizeObserver) {
    var ro = new ResizeObserver(function () { scheduleCorrect("resize"); });
    var arm = function () {
      document.querySelectorAll("article figure, article p, article h2")
        .forEach(function (el) { ro.observe(el); });
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", arm);
    } else { arm(); }
  }

  /* ---------- 历史位置 ---------- */
  function savePos() {
    state.positions[state.key] = {
      y: window.scrollY,
      anchorId: state.anchorId
    };
  }
  var saveTimer = 0;
  window.addEventListener("scroll", function () {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(savePos, 150);
  }, { passive: true });

  function pushEntry(id) {
    savePos();
    state.key = "k" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    state.anchorId = id;
    history.pushState({ key: state.key, anchorId: id }, "", "#" + id);
    state.positions[state.key] = { y: window.scrollY, anchorId: id };
  }

  // 目录/正文锚点：拦截默认跳转，自己记历史
  document.addEventListener("click", function (ev) {
    var a = ev.target.closest && ev.target.closest('a[href^="#"]');
    if (!a) return;
    var id = a.getAttribute("href").slice(1);
    var el = document.getElementById(id);
    if (!el) return;
    ev.preventDefault();
    pushEntry(id);
    state.mode = "anchor";
    state.locked = false; // 新的一次“程序意图”跳转，允许重新跟随
    state.anchorId = id;
    probe.sample("before-manual-jump");
    if (window.__PROBE_BOUNDARY__) window.__PROBE_BOUNDARY__("toc-jump");
    jumpTo(el, "toc-anchor-jump");
  });

  window.addEventListener("popstate", function (ev) {
    var st = ev.state;
    var key = st && st.key;
    var rec = key && state.positions[key];
    log("popstate", { key: key || "root", found: !!rec });
    if (window.__PROBE_BOUNDARY__) window.__PROBE_BOUNDARY__("popstate");
    if (rec) {
      state.key = key;
      state.anchorId = rec.anchorId || "";
      state.mode = "free";      // 恢复历史位置是一次性动作，不进入跟随
      state.locked = true;      // 也不再被后续资源补偿打扰
      window.scrollTo(0, rec.y);
      log("history-restore", { y: Math.round(rec.y), anchorId: rec.anchorId || "" });
    } else if (st && st.anchorId) {
      state.anchorId = st.anchorId;
      state.mode = "anchor";
      var el = document.getElementById(st.anchorId);
      if (el) jumpTo(el, "popstate-anchor-jump");
    } else {
      window.scrollTo(0, 0);
    }
  });

  /* ---------- 懒加载放大模块（与 naive 完全相同的加载策略） ---------- */
  document.addEventListener("click", function (ev) {
    var img = ev.target.closest && ev.target.closest("figure img");
    if (img && !window.__zoomLoaded) {
      window.__zoomLoaded = true;
      window.__zoomPending = img.currentSrc || img.src;
      var s = document.createElement("script");
      s.src = "../common/zoom.js";
      log("zoom-requested");
      document.head.appendChild(s);
    }
  });

  /* ---------- 启动 ---------- */
  function start() {
    history.replaceState({ key: state.key, anchorId: state.anchorId }, "");
    state.positions[state.key] = { y: window.scrollY, anchorId: state.anchorId };
    if (state.anchorId) {
      var el = targetEl();
      if (el) {
        // 让探针先采样到“浏览器默认落点”，下一帧再由本模块主动对齐
        probe.sample("before-manual-jump");
        if (window.__PROBE_BOUNDARY__) window.__PROBE_BOUNDARY__("initial-jump");
        jumpTo(el, "initial-anchor-jump");
        probe.sample("after-manual-jump");
      } else {
        log("anchor-missing", { id: state.anchorId });
      }
    } else {
      log("no-anchor-open");
    }
    log("fixed-app-ready", { anchorId: state.anchorId });
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
