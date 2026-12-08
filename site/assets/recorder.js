/*
 * recorder.js —— bfcache 后退实验的统一记录 SDK
 * 词条页(index.html)与版式说明页(layout.html)都引入这同一个文件，
 * 用完全相同的事件结构 / 上报端点 / 访问判定规则记录访问。
 *
 * 三类访问的判定（与日志查看器 logs.js、报告生成器共用同一套语义）：
 *   fresh                首次进入 / 普通链接打开：NavigationTiming.type === 'navigate'
 *   reload               普通重新加载(F5/Cmd+R/Page.reload)：type === 'reload'
 *   bfcache-restore      浏览器直接恢复：pageshow 事件 event.persisted === true
 *                        （此时脚本不会重新执行，pageViewId 不变）
 *   back-forward-reload 后退但未命中 bfcache、浏览器新建文档重载：
 *                        新文档 boot 时 type === 'back_forward' 且初始 pageshow.persisted=false
 *
 * 初始化事件的两种触发来源（需求 4 的关键区分）：
 *   dict:init.trigger = "bootstrap"        文档加载时模块正常初始化（首次/重载/后退重载都算）
 *   dict:init.trigger = "pageshow-resume" 页面从 bfcache 恢复后由 pageshow 钩子再次初始化
 *                                          （即“缓存恢复后的重复初始化”反模式，本样例默认不开启）
 */
(function () {
  'use strict';

  var ENDPOINT = '/api/events'; // 由提供页面的同一个本地服务器接收；file:// 直开时回退到 8123

  function uuid() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function safeStorage(kind) {
    try { return window[kind + 'Storage']; } catch (e) { return null; }
  }

  /* ---- 跨同一标签页多次导航/重载/后退保持不变的“标签页会话” ---- */
  var sessionStore = safeStorage('session');
  var sessionId = null;
  try { sessionId = sessionStore && sessionStore.getItem('bfcache-lab:session'); } catch (e) {}
  if (!sessionId) {
    sessionId = 'sess-' + uuid().slice(0, 8);
    try { sessionStore && sessionStore.setItem('bfcache-lab:session', sessionId); } catch (e) {}
  }

  /* ---- 每个“文档实例”一个 pageViewId：bfcache 恢复不换文档，reload/后退重载会换新 ---- */
  var pageViewId = 'pv-' + uuid().slice(0, 8);

  var navEntry = (performance.getEntriesByType('navigation') && performance.getEntriesByType('navigation')[0]) || {};
  var navType = navEntry.type || 'navigate'; // navigate | reload | back_forward | prerender

  var params = new URLSearchParams(location.search);
  var scenario = params.get('scenario') || '';
  var page = location.pathname.split('/').pop() || 'index.html';

  /* 这是否是本机浏览器里第一次打开实验页（localStorage 标记） */
  var localStore = safeStorage('local');
  var firstEver = false;
  try {
    firstEver = !(localStore && localStore.getItem('bfcache-lab:ever-visited'));
    if (localStore) localStore.setItem('bfcache-lab:ever-visited', '1');
  } catch (e) {}

  function classifyBoot(type) {
    if (type === 'reload') return 'reload';
    if (type === 'back_forward') return 'back-forward-reload';
    return 'fresh';
  }

  var REC = {
    version: '1.0.0',
    sessionId: sessionId,
    pageViewId: pageViewId,
    navType: navType,
    scenario: scenario,
    page: page,
    firstEver: firstEver,
    access: classifyBoot(navType), // 当前访问类别，命中 bfcache 后会改写为 bfcache-restore
    restoreCount: 0,               // 本文档生命周期内 persisted pageshow 次数
    eventCount: 0,
    initCounts: { bootstrap: 0, 'pageshow-resume': 0 },
    listeners: [],
    recent: [], // 最近事件（面板晚于 boot 构建时回放）

    /** 记录一条事件并上报。data 中的字段会平铺到事件上。 */
    log: function (type, data) {
      var ev = {
        id: uuid(),
        t: Date.now(),
        p: Math.round(performance.now() * 100) / 100,
        type: type,
        pv: pageViewId,
        sid: sessionId,
        nav: navType,
        access: REC.access,
        scenario: scenario,
        page: page,
        url: location.pathname + location.search
      };
      if (data) {
        Object.keys(data).forEach(function (k) {
          if (k === 'type' || k === 't' || k === 'p' || k === 'pv' || k === 'sid') return;
          ev[k] = data[k];
        });
      }
      REC.eventCount++;
      REC.recent.push(ev);
      if (REC.recent.length > 40) REC.recent = REC.recent.slice(REC.recent.length - 40);
      if (type === 'dict:init' && ev.trigger) {
        REC.initCounts[ev.trigger] = (REC.initCounts[ev.trigger] || 0) + 1;
      }
      pushLocalRing(ev);
      enqueue(ev);
      renderPanelEvent(ev);
      REC.listeners.forEach(function (fn) { try { fn(ev); } catch (e) {} });
      return ev;
    },

    onEvent: function (fn) { REC.listeners.push(fn); },

    /** 面板开关（自动化截图前可收起） */
    setPanelOpen: function (open) {
      var panel = document.getElementById('lab-panel');
      if (panel) panel.classList.toggle('lab-panel-collapsed', !open);
    }
  };

  /* ---- localStorage 环形缓冲：服务器不可达 / file:// 直开时也能在面板和控制台看到 ---- */
  var RING_KEY = 'bfcache-lab:events-ring:v1';
  function pushLocalRing(ev) {
    try {
      if (!localStore) return;
      var ring = [];
      try { ring = JSON.parse(localStore.getItem(RING_KEY) || '[]'); } catch (e) { ring = []; }
      ring.push(ev);
      if (ring.length > 300) ring = ring.slice(ring.length - 300);
      localStore.setItem(RING_KEY, JSON.stringify(ring));
    } catch (e) {}
  }

  /* ---- 上报：合并队列 + sendBeacon 兜底，pagehide 时立即冲刷 ---- */
  var queue = [];
  var flushTimer = null;
  function endpoint() {
    if (/^https?:$/.test(location.protocol)) return ENDPOINT;
    return 'http://127.0.0.1:8123/api/events'; // file:// 双击直开且本机起着 server.py 时
  }
  function scheduleFlush() {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(flush, 120);
  }
  function flush() {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    if (!queue.length) return;
    var batch = queue;
    queue = [];
    var body = JSON.stringify({ sentAt: Date.now(), sessionId: sessionId, events: batch });
    var delivered = false;
    try {
      if (navigator.sendBeacon) delivered = navigator.sendBeacon(endpoint(), body);
    } catch (e) { delivered = false; }
    if (delivered) return;
    try {
      fetch(endpoint(), {
        method: 'POST',
        body: body,
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        keepalive: true,
        credentials: 'omit'
      }).catch(function () { queue = batch.concat(queue); });
    } catch (e) { queue = batch.concat(queue); }
  }
  function enqueue(ev) { queue.push(ev); scheduleFlush(); }

  window.addEventListener('pagehide', function () { try { flush(); } catch (e) {} });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') { try { flush(); } catch (e) {} }
  });
  window.addEventListener('error', function (e) {
    REC.log('page:error', { message: String(e.message || e), source: e.filename || '', line: e.lineno || 0 });
  });
  window.addEventListener('unhandledrejection', function (e) {
    REC.log('page:unhandled-rejection', { reason: String(e.reason && e.reason.message || e.reason) });
  });

  /* ---- 生命周期事件（同一份记录方式，两个页面都自动记录） ---- */
  REC.log('recorder:boot', {
    firstEver: firstEver,
    navType: navType,
    navStart: navEntry.startTime || 0,
    domContentLoaded: navEntry.domContentLoadedEventEnd || 0,
    loadEvent: navEntry.loadEventEnd || 0,
    userAgent: navigator.userAgent
  });

  window.addEventListener('pageshow', function (e) {
    var persisted = !!e.persisted;
    if (persisted) {
      REC.restoreCount++;
      REC.access = 'bfcache-restore'; // 同一文档恢复，不产生新的 boot / pageViewId
      updateBadge();
    }
    REC.log('lifecycle:pageshow', { persisted: persisted, restoreCount: REC.restoreCount });
  });
  window.addEventListener('pagehide', function (e) {
    REC.log('lifecycle:pagehide', { persisted: !!e.persisted });
  });

  /* ---- 右下角实时记录面板 ---- */
  var ACCESS_META = {
    'fresh': { label: '首次进入 / 普通导航', cls: 'access-fresh' },
    'reload': { label: '普通重新加载 (Reload)', cls: 'access-reload' },
    'bfcache-restore': { label: '浏览器直接恢复 (bfcache)', cls: 'access-bfcache' },
    'back-forward-reload': { label: '后退 → 新建文档重载', cls: 'access-reload' }
  };

  function h(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }

  function buildPanel() {
    if (document.getElementById('lab-panel')) return;
    var panel = h('div', 'lab-panel');
    panel.id = 'lab-panel';
    panel.innerHTML =
      '<div class="lp-head">' +
        '<span class="lp-title">● 访问记录</span>' +
        '<span class="lp-badge" id="lp-badge"></span>' +
        '<button type="button" class="lp-toggle" id="lp-toggle" title="收起/展开">−</button>' +
      '</div>' +
      '<div class="lp-body">' +
        '<div class="lp-meta" id="lp-meta"></div>' +
        '<ul class="lp-events" id="lp-events"></ul>' +
        '<div class="lp-hint">事件同时上报到本地服务器，<a href="logs.html" target="_blank">查看按访问分组的记录 →</a></div>' +
      '</div>';
    document.body.appendChild(panel);
    document.getElementById('lp-toggle').addEventListener('click', function () {
      panel.classList.toggle('lab-panel-collapsed');
      document.getElementById('lp-toggle').textContent = panel.classList.contains('lab-panel-collapsed') ? '+' : '−';
    });
    // 回放面板构建之前已经产生的事件（boot/module-exec/init 等）
    REC.recent.slice().forEach(renderPanelEvent);
    updateBadge();
    updateMeta();
  }

  function updateBadge() {
    var badge = document.getElementById('lp-badge');
    if (!badge) return;
    var meta = ACCESS_META[REC.access] || ACCESS_META.fresh;
    badge.textContent = meta.label;
    badge.className = 'lp-badge ' + meta.cls;
  }

  function updateMeta() {
    var metaEl = document.getElementById('lp-meta');
    if (!metaEl) return;
    metaEl.innerHTML =
      '<div>会话 <code>' + REC.sessionId + '</code></div>' +
      '<div>文档实例 <code>' + REC.pageViewId + '</code>' +
      (REC.restoreCount ? ' · 已恢复 <b>' + REC.restoreCount + '</b> 次' : '') + '</div>' +
      '<div>初始化：bootstrap <b>' + REC.initCounts.bootstrap + '</b>' +
      ' · pageshow 重复 <b>' + REC.initCounts['pageshow-resume'] + '</b></div>';
  }

  function renderPanelEvent(ev) {
    var list = document.getElementById('lp-events');
    if (!list) return;
    var li = h('li', 'lp-event');
    var detail = '';
    if (ev.type === 'lifecycle:pageshow' || ev.type === 'lifecycle:pagehide') detail = ev.persisted ? 'persisted=true' : 'persisted=false';
    else if (ev.type === 'dict:init') detail = 'trigger=' + ev.trigger;
    else if (ev.type === 'dict:module-exec') detail = 'execTotal=' + ev.execTotal;
    else if (ev.type === 'recorder:boot') detail = 'nav=' + ev.navType + (ev.firstEver ? ' · firstEver' : '');
    else if (ev.type === 'dict:state-restored') detail = 'actualY=' + ev.actualScrollY + ' / savedY=' + ev.savedScrollY + ' · q="' + (ev.q || '') + '" · exp=' + ev.expandedCount;
    else if (ev.type === 'dict:resume-verified') detail = 'scrollY=' + ev.scrollY + ' · expanded=' + ev.expandedCount;
    li.innerHTML = '<span class="lp-t">' + Math.round(ev.p) + 'ms</span> <span class="lp-type">' + ev.type + '</span>' +
      (detail ? ' <span class="lp-d">' + escapeHtml(detail) + '</span>' : '');
    list.appendChild(li);
    while (list.children.length > 16) list.removeChild(list.firstChild);
    list.scrollTop = list.scrollHeight;
    updateMeta();
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', buildPanel);
  else buildPanel();

  // 页面卸载前尽量把队列发出去（sendBeacon 内部保证）
  window.addEventListener('pagehide', flush);

  window.LabRecorder = REC;
})();
