/*
 * dictionary.js —— 食材标签词典页的释义模块（本文件就是实验中“释义代码”的主角）
 *
 * 埋点约定：
 *   dict:module-exec   本脚本被浏览器执行一次（文档实例级；bfcache 恢复不会再执行）
 *   dict:init          词典初始化；trigger=bootstrap 为文档加载正常初始化，
 *                      trigger=pageshow-resume 为演示“恢复后重复初始化”反模式
 *   dict:state-restored 重载路径下从 sessionStorage 恢复筛选/展开/滚动
 *   dict:resume-verified bfcache 恢复后只核验、不重建（推荐写法）
 *   dict:toggle        展开/收起释义
 *
 * 地址加 ?resumeReinit=1 可开启反模式钩子：bfcache 恢复后再调一次 initDictionary，
 * 用于在记录里单独留下“缓存恢复后的重复初始化”样本（默认关闭，主流路径不触发）。
 */
(function () {
  'use strict';

  var REC = window.LabRecorder;
  var DATA = window.INGREDIENTS || [];
  var CATEGORIES = window.INGREDIENT_CATEGORIES || [];

  var STATE_KEY = 'bfcache-lab:dict-state:v1';
  var EXEC_KEY = 'bfcache-lab:dict-exec-total';

  /* ---- 释义模块代码执行标记：跨文档累计（sessionStorage 在同标签页重载/后退后保留） ---- */
  var execTotal = 0;
  try {
    execTotal = Number(sessionStorage.getItem(EXEC_KEY) || 0) + 1;
    sessionStorage.setItem(EXEC_KEY, String(execTotal));
  } catch (e) { execTotal = -1; }
  REC.log('dict:module-exec', { execTotal: execTotal, dataCount: DATA.length, script: 'assets/dictionary.js' });

  var state = { q: '', cat: 'all', expanded: [], scrollY: 0 };
  var eventsBound = false;
  var saveTimer = null;
  var persistedRaw = null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function catLabel(id) {
    for (var i = 0; i < CATEGORIES.length; i++) if (CATEGORIES[i].id === id) return CATEGORIES[i].label;
    return id;
  }

  function loadPersisted() {
    try {
      persistedRaw = sessionStorage.getItem(STATE_KEY);
      if (persistedRaw) {
        var s = JSON.parse(persistedRaw);
        state.q = typeof s.q === 'string' ? s.q : '';
        state.cat = s.cat || 'all';
        state.expanded = Array.isArray(s.expanded) ? s.expanded : [];
        state.scrollY = Number(s.scrollY) || 0;
      }
    } catch (e) { persistedRaw = null; }
  }

  function saveState() {
    try {
      state.scrollY = Math.round(window.scrollY || document.documentElement.scrollTop || 0);
      sessionStorage.setItem(STATE_KEY, JSON.stringify({
        q: state.q, cat: state.cat, expanded: state.expanded, scrollY: state.scrollY, savedAt: Date.now()
      }));
    } catch (e) {}
  }
  function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(saveState, 150);
  }

  function matches(item) {
    if (state.cat !== 'all' && item.cat !== state.cat) return false;
    var q = state.q.trim().toLowerCase();
    if (!q) return true;
    // 搜中文名、别名、无声调拼音、标签，以及释义正文
    var hay = [item.name, item.alias, item.py, (item.tags || []).join(' '), item.desc]
      .join(' \n ').toLowerCase();
    return hay.indexOf(q) !== -1;
  }

  function renderChips() {
    var wrap = document.getElementById('cat-chips');
    if (!wrap || wrap.dataset.rendered) return;
    var counts = { all: DATA.length };
    CATEGORIES.forEach(function (c) { counts[c.id] = 0; });
    DATA.forEach(function (it) { counts[it.cat] = (counts[it.cat] || 0) + 1; });

    var html = '<button type="button" class="chip' + (state.cat === 'all' ? ' chip-active' : '') +
      '" data-cat="all">全部 <span class="chip-count">' + counts.all + '</span></button>';
    html += CATEGORIES.map(function (c) {
      return '<button type="button" class="chip' + (state.cat === c.id ? ' chip-active' : '') +
        '" data-cat="' + esc(c.id) + '">' + esc(c.label) + ' <span class="chip-count">' + (counts[c.id] || 0) + '</span></button>';
    }).join('');
    wrap.innerHTML = html;
    wrap.dataset.rendered = '1';
  }

  function updateChipActive() {
    var chips = document.querySelectorAll('#cat-chips .chip');
    for (var i = 0; i < chips.length; i++) {
      chips[i].classList.toggle('chip-active', chips[i].dataset.cat === state.cat);
    }
  }

  function renderList() {
    var list = document.getElementById('entry-list');
    var countEl = document.getElementById('result-count');
    if (!list) return;
    var items = DATA.filter(matches);
    if (countEl) countEl.textContent = String(items.length);

    if (!items.length) {
      list.innerHTML = '<li class="empty-state"><div class="empty-icon">🔍</div><p>没有找到与「' + esc(state.q) + '」相关的食材</p>' +
        '<button type="button" class="btn-link" id="clear-filter">清除筛选条件</button></li>';
      var clear = document.getElementById('clear-filter');
      if (clear) clear.addEventListener('click', function () {
        state.q = ''; state.cat = 'all';
        document.getElementById('search-input').value = '';
        updateChipActive(); renderList(); scheduleSave();
      });
      return;
    }

    list.innerHTML = items.map(function (it) {
      var open = state.expanded.indexOf(it.id) !== -1;
      var tags = (it.tags || []).map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('');
      return '<li class="entry' + (open ? ' entry-open' : '') + '" data-id="' + esc(it.id) + '">' +
        '<button type="button" class="entry-head" aria-expanded="' + open + '" aria-controls="detail-' + esc(it.id) + '">' +
          '<span class="entry-head-left">' +
            '<span class="entry-name">' + esc(it.name) + '</span>' +
            '<span class="entry-py">' + esc((it.py || '').split(' ')[0]) + '</span>' +
          '</span>' +
          '<span class="entry-head-right">' +
            '<span class="cat-badge cat-' + esc(it.cat) + '">' + esc(catLabel(it.cat)) + '</span>' +
            '<span class="entry-tags-inline">' + tags + '</span>' +
            '<span class="entry-toggle-text">' + (open ? '收起释义 ▲' : '展开释义 ▼') + '</span>' +
          '</span>' +
        '</button>' +
        '<div class="entry-detail" id="detail-' + esc(it.id) + '"' + (open ? '' : ' hidden') + '>' +
          '<p class="entry-desc">' + esc(it.desc) + '</p>' +
          '<div class="entry-facts">' +
            '<span><b>别名</b>' + esc(it.alias) + '</span>' +
            '<span><b>拼音</b>' + esc(it.py.replace(/\s+/g, ' ')) + '</span>' +
            '<span><b>标签</b>' + (it.tags || []).map(esc).join(' / ') + '</span>' +
          '</div>' +
        '</div>' +
      '</li>';
    }).join('');
  }

  function bindEvents() {
    if (eventsBound) return;
    eventsBound = true;

    var search = document.getElementById('search-input');
    search.addEventListener('input', function () {
      state.q = search.value;
      renderList();
      REC.log('dict:search', { q: state.q, resultCount: document.getElementById('result-count') ? document.getElementById('result-count').textContent : null });
      scheduleSave();
    });

    document.getElementById('cat-chips').addEventListener('click', function (e) {
      var chip = e.target.closest ? e.target.closest('.chip') : null;
      if (!chip) return;
      state.cat = chip.dataset.cat;
      updateChipActive();
      renderList();
      scheduleSave();
      REC.log('dict:filter-category', { cat: state.cat });
    });

    document.getElementById('entry-list').addEventListener('click', function (e) {
      var head = e.target.closest ? e.target.closest('.entry-head') : null;
      if (!head) return;
      var li = head.closest('.entry');
      var id = li.dataset.id;
      var idx = state.expanded.indexOf(id);
      var willOpen = idx === -1;
      if (willOpen) {
        state.expanded.push(id);
        li.classList.add('entry-open');
        var detail = document.getElementById('detail-' + id);
        if (detail) detail.hidden = false;
        head.setAttribute('aria-expanded', 'true');
      } else {
        state.expanded.splice(idx, 1);
        li.classList.remove('entry-open');
        var d2 = document.getElementById('detail-' + id);
        if (d2) d2.hidden = true;
        head.setAttribute('aria-expanded', 'false');
      }
      var item = DATA.filter(function (x) { return x.id === id; })[0];
      REC.log('dict:toggle', { id: id, name: item ? item.name : id, open: willOpen, expandedCount: state.expanded.length });
      scheduleSave();
    });

    var clearAll = document.getElementById('reset-all');
    if (clearAll) clearAll.addEventListener('click', function () {
      state.q = ''; state.cat = 'all'; state.expanded = [];
      search.value = '';
      updateChipActive(); renderList(); scheduleSave();
      window.scrollTo(0, 0);
      REC.log('dict:reset', {});
    });

    window.addEventListener('scroll', scheduleSave, { passive: true });
    window.addEventListener('pagehide', saveState);
  }

  function snapshot() {
    var search = document.getElementById('search-input');
    return {
      ready: true,
      pv: REC.pageViewId,
      sid: REC.sessionId,
      execTotal: execTotal,
      restoreCount: REC.restoreCount,
      initCounts: REC.initCounts,
      access: REC.access,
      navType: REC.navType,
      q: search ? search.value : state.q,
      cat: state.cat,
      expanded: state.expanded.slice(),
      scrollY: Math.round(window.scrollY || document.documentElement.scrollTop || 0),
      resultCount: document.getElementById('result-count') ? document.getElementById('result-count').textContent : null
    };
  }

  /* ---- 初始化（bootstrap 只跑一次；pageshow-resume 为演示钩子） ---- */
  function initDictionary(trigger) {
    trigger = trigger || 'bootstrap';
    REC.log('dict:init', { trigger: trigger, navType: REC.navType, dataCount: DATA.length });
    bindEvents();
    renderChips();
    if (trigger === 'bootstrap') {
      loadPersisted();
      var search = document.getElementById('search-input');
      if (search) search.value = state.q;
      updateChipActive();
      renderList();

      var y = state.scrollY || 0;
      // 双 rAF + 延时兜底，等列表与字体布局稳定后恢复滚动位置
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          window.scrollTo(0, y);
          setTimeout(function () { window.scrollTo(0, y); }, 80);
          REC.log('dict:state-restored', {
            hadPersistedState: !!persistedRaw,
            savedScrollY: y,
            actualScrollY: Math.round(window.scrollY || 0),
            q: state.q, cat: state.cat, expandedCount: state.expanded.length
          });
        });
      });
    } else {
      // 反模式演示：恢复后重新渲染/初始化（真实 bfcache 下其实什么都不用做）
      var s2 = document.getElementById('search-input');
      if (s2) state.q = s2.value;
      renderList();
      updateChipActive();
    }
    window.__DICT_LAB__ = { ready: true, snapshot: snapshot, state: snapshot() };
    return window.__DICT_LAB__;
  }

  /* 正确写法的恢复核验：persisted pageshow 时只读状态、只记录，不重新初始化 */
  window.addEventListener('pageshow', function (e) {
    if (e.persisted) {
      var search = document.getElementById('search-input');
      REC.log('dict:resume-verified', {
        scrollY: Math.round(window.scrollY || 0),
        q: search ? search.value : '',
        cat: state.cat,
        expandedCount: state.expanded.length,
        sameDoc: true
      });
    }
  });

  /* 可选反模式开关：?resumeReinit=1 —— 模拟“pageshow 里再 init 一遍”的常见错误 */
  if (new URLSearchParams(location.search).get('resumeReinit') === '1') {
    window.addEventListener('pageshow', function (e) {
      if (e.persisted) {
        REC.log('dict:resume-reinit-hook', { reason: 'resumeReinit=1' });
        initDictionary('pageshow-resume');
      }
    });
  }

  // 脚本位于 body 末尾，DOM 已就绪
  initDictionary('bootstrap');
})();
