/*
 * logs.js —— 访问记录查看器
 * 从采集服务器 GET /api/visits 读取 events.jsonl，按 pageViewId(文档实例) 分组，
 * 派生每次访问的类别与初始化统计。纯原生 JS，无依赖。
 */
(function () {
  'use strict';

  var COMMON_KEYS = ['id', 't', 'p', 'type', 'pv', 'sid', 'nav', 'access', 'scenario', 'page', 'url',
    // 服务器盖的戳与传输/环境字段：JSONL 里保留，查看器时间线不重复展示
    'recvEpoch', 'recvIso', 'serverMode', 'persisted',
    // recorder:boot 的环境明细，报告/CDP 产物里已有
    'userAgent', 'navStart', 'domContentLoaded', 'loadEvent'];
  var ACCESS_LABEL = {
    fresh: ['首次进入 / 普通导航', 'vb-fresh'],
    reload: ['普通重新加载 (Reload)', 'vb-reload'],
    'bfcache-restore': ['浏览器直接恢复 (bfcache)', 'vb-bfcache'],
    'back-forward-reload': ['后退 → 新建文档重载', 'vb-back-reload']
  };

  var state = { events: [], base: '', timer: null };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtWall(t) {
    var d = new Date(t);
    function p(n, l) { return String(n).padStart(l || 2, '0'); }
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) + '.' + p(d.getMilliseconds(), 3);
  }

  function defaultBase() {
    if (location.protocol === 'http:' || location.protocol === 'https:') return location.origin;
    return 'http://127.0.0.1:8123';
  }

  function showError(msg) {
    var box = $('logs-error');
    if (msg) { box.innerHTML = '<div class="logs-error">' + esc(msg) + '</div>'; }
    else box.innerHTML = '';
  }

  async function fetchVisits() {
    var base = ($('server-base').value || defaultBase()).replace(/\/+$/, '');
    state.base = base;
    try {
      var r = await fetch(base + '/api/visits', { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      var data = await r.json();
      state.events = Array.isArray(data.events) ? data.events : [];
      showError('');
      render();
    } catch (e) {
      showError('无法从 ' + base + '/api/visits 读取记录（' + e.message + '）。请先在仓库根目录运行：python3 server.py --port 8123，然后刷新本页。');
    }
  }

  /* 把事件按文档实例分组，并派生访问结论 */
  function groupVisits(events) {
    var map = new Map();
    events.forEach(function (ev) {
      if (!ev.pv) return;
      if (!map.has(ev.pv)) map.set(ev.pv, { pv: ev.pv, events: [], boot: null });
      var g = map.get(ev.pv);
      g.events.push(ev);
      if (ev.type === 'recorder:boot' && !g.boot) g.boot = ev;
    });
    var visits = Array.from(map.values());
    visits.forEach(function (g) {
      g.events.sort(function (a, b) { return (a.t || 0) - (b.t || 0); });
      var bootNav = g.boot ? g.boot.navType : (g.events[0] && g.events[0].nav) || 'navigate';
      g.bootAccess = bootNav === 'reload' ? 'reload' : bootNav === 'back_forward' ? 'back-forward-reload' : 'fresh';
      g.restores = g.events.filter(function (e) { return e.type === 'lifecycle:pageshow' && e.persisted === true; });
      g.initBootstrap = g.events.filter(function (e) { return e.type === 'dict:init' && (e.trigger || 'bootstrap') === 'bootstrap'; });
      g.initResume = g.events.filter(function (e) { return e.type === 'dict:init' && e.trigger === 'pageshow-resume'; });
      g.moduleExecs = g.events.filter(function (e) { return e.type === 'dict:module-exec'; });
      // 恢复后重复初始化：同一文档里 persisted pageshow 之后出现 pageshow-resume init
      var firstRestoreT = g.restores.length ? g.restores[0].t : Infinity;
      g.duplicateAfterRestore = g.initResume.some(function (e) { return (e.t || 0) >= firstRestoreT; });
      g.scenario = (g.boot && g.boot.scenario) || g.events[0].scenario || '';
      g.sid = (g.boot && g.boot.sid) || g.events[0].sid || '';
      g.page = (g.boot && g.boot.page) || g.events[0].page || '';
      g.startT = g.events[0] ? g.events[0].t : 0;
      g.endT = g.events[g.events.length - 1] ? g.events[g.events.length - 1].t : 0;
    });
    visits.sort(function (a, b) { return b.startT - a.startT; });
    return visits;
  }

  function eventDataSummary(ev) {
    var parts = [];
    Object.keys(ev).forEach(function (k) {
      if (COMMON_KEYS.indexOf(k) !== -1) return;
      var v = ev[k];
      if (v === null || v === undefined || v === '') return;
      if (typeof v === 'object') v = JSON.stringify(v);
      var s = String(v);
      if (s.length > 160) s = s.slice(0, 160) + '…';
      parts.push(k + '=' + s);
    });
    return parts.join('  ');
  }

  function eventRowClass(ev) {
    if (ev.type === 'dict:init' && ev.trigger === 'pageshow-resume') return 'ev-resume-init';
    if (ev.type === 'dict:init') return 'ev-init';
    if (ev.type === 'lifecycle:pageshow' && ev.persisted) return 'ev-restore';
    if (ev.type === 'dict:toggle') return 'ev-toggle';
    return '';
  }

  function renderStats(visits) {
    var sids = new Set(visits.map(function (v) { return v.sid; }).filter(Boolean));
    var restoreCount = visits.reduce(function (n, v) { return n + v.restores.length; }, 0);
    var dupCount = visits.filter(function (v) { return v.duplicateAfterRestore; }).length;
    var reloadPv = visits.filter(function (v) { return v.bootAccess === 'reload'; }).length;
    var backReloadPv = visits.filter(function (v) { return v.bootAccess === 'back-forward-reload'; }).length;
    var cards = [
      ['文档实例 (pageView)', visits.length],
      ['标签页会话 (session)', sids.size],
      ['bfcache 直接恢复', restoreCount + ' 次'],
      ['普通重载实例', reloadPv],
      ['后退全量重载实例', backReloadPv],
      ['恢复后重复初始化', dupCount + ' 个实例']
    ];
    $('stats-grid').innerHTML = cards.map(function (c) {
      return '<div class="stat-card"><div class="stat-num">' + esc(c[1]) + '</div><div class="stat-label">' + esc(c[0]) + '</div></div>';
    }).join('');
  }

  function fillFilters(visits) {
    var scenarios = Array.from(new Set(visits.map(function (v) { return v.scenario; }).filter(Boolean))).sort();
    var sc = $('filter-scenario');
    var curSc = sc.value;
    sc.innerHTML = '<option value="">全部场景</option>' + scenarios.map(function (s) {
      return '<option value="' + esc(s) + '">' + esc(s) + '</option>';
    }).join('');
    sc.value = scenarios.indexOf(curSc) !== -1 ? curSc : '';

    var sessions = Array.from(new Set(visits.map(function (v) { return v.sid; }).filter(Boolean))).sort();
    var ss = $('filter-session');
    var curSs = ss.value;
    ss.innerHTML = '<option value="">全部会话</option>' + sessions.map(function (s) {
      return '<option value="' + esc(s) + '">' + esc(s.slice(0, 14)) + '…</option>';
    }).join('');
    ss.value = sessions.indexOf(curSs) !== -1 ? curSs : '';
  }

  function renderVisit(g) {
    var meta = ACCESS_LABEL[g.bootAccess] || ACCESS_LABEL.fresh;
    var badgeExtra = g.duplicateAfterRestore ? '<span class="visit-badge vb-warn">⚠ 恢复后重复初始化</span>' : '';
    var verdict;
    if (g.duplicateAfterRestore) {
      verdict = '<span style="color:var(--red)">同一文档被恢复后又执行了 pageshow 初始化</span>';
    } else if (g.restores.length) {
      verdict = '<span style="color:var(--teal)">bfcache 恢复 ' + g.restores.length + ' 次：释义模块未重新执行</span>';
    } else if (g.bootAccess === 'reload') {
      verdict = '<span style="color:var(--gold)">普通重载：模块按正常加载初始化</span>';
    } else if (g.bootAccess === 'back-forward-reload') {
      verdict = '<span style="color:var(--red)">后退未命中缓存：新文档重新执行模块</span>';
    } else {
      verdict = '<span style="color:var(--blue)">首次进入 / 普通导航：模块首次初始化</span>';
    }

    var initChips =
      '<span class="init-chip init-bootstrap">bootstrap 初始化 <b>' + g.initBootstrap.length + '</b></span>' +
      '<span class="init-chip init-resume">pageshow 重复初始化 <b>' + g.initResume.length + '</b></span>' +
      '<span class="init-chip">module-exec <b>' + g.moduleExecs.length + '</b></span>' +
      '<span class="init-chip">pageshow(persisted) <b>' + g.restores.length + '</b></span>';

    var textQ = ($('filter-text').value || '').trim().toLowerCase();
    var rows = g.events.filter(function (ev) {
      if (!textQ) return true;
      return ev.type.toLowerCase().indexOf(textQ) !== -1 || eventDataSummary(ev).toLowerCase().indexOf(textQ) !== -1;
    }).map(function (ev) {
      return '<li class="' + eventRowClass(ev) + '">' +
        '<span class="tl-t" title="客户端墙钟">' + fmtWall(ev.t) + '</span>' +
        '<span class="tl-t" title="相对本文档导航起点 performance.now()">+' + Math.round(ev.p) + 'ms</span>' +
        '<span class="tl-type">' + esc(ev.type) + '</span>' +
        (ev.persisted !== undefined ? ' <span class="tl-data">persisted=' + ev.persisted + '</span>' : '') +
        '<div class="tl-data">' + esc(eventDataSummary(ev)) + '</div>' +
      '</li>';
    }).join('');

    return '<article class="visit-card">' +
      '<div class="visit-head" data-toggle="1">' +
        '<h3>' + esc(g.pv) + '</h3>' +
        '<span class="visit-badge ' + meta[1] + '">' + meta[0] + '</span>' +
        badgeExtra +
        '<span class="visit-meta">' + esc(g.page) + (g.scenario ? ' · scenario=' + esc(g.scenario) : '') + '</span>' +
        '<span class="visit-meta">sid=' + esc(g.sid) + '</span>' +
        '<span class="visit-verdict">' + verdict + '</span>' +
      '</div>' +
      '<div class="visit-body">' +
        '<div class="init-summary">' + initChips + '</div>' +
        '<ul class="timeline">' + rows + '</ul>' +
      '</div>' +
    '</article>';
  }

  function render() {
    if (!state.events.length) {
      $('visits').innerHTML = '<div class="logs-empty">还没有收到任何页面事件。<br>请先打开 <code>index.html</code> 操作并完成一次前进/后退，再点“刷新记录”。</div>';
      $('stats-grid').innerHTML = '';
      return;
    }
    var visits = groupVisits(state.events);
    fillFilters(visits);
    renderStats(visits);

    var sc = $('filter-scenario').value;
    var ss = $('filter-session').value;
    var filtered = visits.filter(function (v) {
      if (sc && v.scenario !== sc) return false;
      if (ss && v.sid !== ss) return false;
      return true;
    });
    $('visits').innerHTML = filtered.length
      ? filtered.map(renderVisit).join('')
      : '<div class="logs-empty">当前筛选条件下没有访问记录。</div>';

    // 卡片头点击折叠/展开时间线
    Array.prototype.forEach.call(document.querySelectorAll('.visit-head'), function (head) {
      head.addEventListener('click', function () {
        var body = head.nextElementSibling;
        if (body) body.style.display = body.style.display === 'none' ? '' : 'none';
      });
    });
  }

  $('server-base').value = defaultBase();
  $('btn-refresh').addEventListener('click', fetchVisits);
  $('server-base').addEventListener('change', fetchVisits);
  $('filter-scenario').addEventListener('change', render);
  $('filter-session').addEventListener('change', render);
  $('filter-text').addEventListener('input', render);
  $('auto-refresh').addEventListener('change', function () {
    if (state.timer) clearInterval(state.timer);
    if ($('auto-refresh').checked) state.timer = setInterval(fetchVisits, 4000);
  });
  state.timer = setInterval(fetchVisits, 4000);
  fetchVisits();
})();
