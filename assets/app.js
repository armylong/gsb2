/* ============================================================
 * 设备校对单 · 屏幕阅读版逻辑
 * 负责：单据切换、元信息、勾选状态与本机持久化、打印预览编排。
 * 印刷排版/渲染在懒加载的 print/print.js（window.CalibPrint）中。
 * ============================================================ */
(function () {
  'use strict';

  var DATA = window.CALIB_DATA;
  var STORAGE_KEY = 'calib-checksheet-v1';

  /* ---------------- 状态 ---------------- */

  function todayStr() {
    var d = new Date();
    var m = String(d.getMonth() + 1).padStart(2, '0');
    var day = String(d.getDate()).padStart(2, '0');
    return d.getFullYear() + '-' + m + '-' + day;
  }

  function defaultState() {
    var metaBySheet = {};
    DATA.sheets.forEach(function (s) {
      metaBySheet[s.id] = {
        deviceCode: s.defaultMeta.deviceCode || '',
        deviceName: s.defaultMeta.deviceName || '',
        station: s.defaultMeta.station || '',
        date: todayStr(),
        operator: ''
      };
    });
    return {
      sheetId: DATA.sheets[0].id,
      meta: metaBySheet,
      checks: { startup: {}, weekly: {}, 'line-long': {} }
    };
  }

  function loadState() {
    var base = defaultState();
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return base;
      var saved = JSON.parse(raw);
      if (!saved || typeof saved !== 'object') return base;
      if (saved.sheetId && DATA.getSheet(saved.sheetId)) base.sheetId = saved.sheetId;
      if (saved.meta) {
        DATA.sheets.forEach(function (s) {
          if (saved.meta[s.id]) base.meta[s.id] = Object.assign(base.meta[s.id], saved.meta[s.id]);
        });
      }
      if (saved.checks) {
        DATA.sheets.forEach(function (s) {
          if (saved.checks[s.id] && typeof saved.checks[s.id] === 'object') {
            base.checks[s.id] = saved.checks[s.id];
          }
        });
      }
    } catch (e) {
      /* 隐私模式 / file:// 限制等情况下退回内存状态 */
    }
    return base;
  }

  var state = loadState();
  var saveTimer = null;
  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) { /* 忽略持久化失败，当前会话仍可用 */ }
  }

  /* ---------------- DOM 引用 ---------------- */

  var tabsEl = document.getElementById('sheet-tabs');
  var viewEl = document.getElementById('sheet-view');
  var titleEl = document.getElementById('current-sheet-title');
  var barDone = document.getElementById('bar-done');
  var barTotal = document.getElementById('bar-total');
  var barFill = document.getElementById('bar-fill');
  var topDone = document.getElementById('top-done');
  var topTotal = document.getElementById('top-total');
  var topFill = document.getElementById('top-fill');

  var overlay = document.getElementById('print-overlay');
  var stage = document.getElementById('print-stage');
  var statusCard = document.getElementById('preview-status-card');
  var statusErrorText = document.getElementById('status-error-text');
  var pill = document.getElementById('preview-state-pill');
  var btnOpenPrint = document.getElementById('btn-open-print');
  var btnDoPrint = document.getElementById('btn-do-print');
  var btnClosePreview = document.getElementById('btn-close-preview');
  var btnRetry = document.getElementById('btn-retry-preview');
  var phaseEls = {
    module: document.querySelector('.phase[data-phase="module"]'),
    css: document.querySelector('.phase[data-phase="css"]'),
    font: document.querySelector('.phase[data-phase="font"]'),
    layout: document.querySelector('.phase[data-phase="layout"]')
  };

  /* ---------------- 工具 ---------------- */

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  function currentSheet() { return DATA.getSheet(state.sheetId); }

  function checkedCount(sheet) {
    var map = state.checks[sheet.id] || {};
    return DATA.flattenItems(sheet).filter(function (it) { return !!map[it.id]; }).length;
  }

  /* ---------------- 渲染：切换页签 ---------------- */

  function renderTabs() {
    tabsEl.innerHTML = DATA.sheets.map(function (s) {
      var active = s.id === state.sheetId;
      return '<button type="button" class="sheet-tab' + (active ? ' is-active' : '') +
        '" role="tab" aria-selected="' + active + '" data-sheet="' + s.id + '">' +
        '<span class="sheet-tab-name"><span class="sheet-tab-dot"></span>' + esc(s.tabLabel) +
        '<span class="sheet-tab-badge">' + esc(s.lengthLabel) + '</span></span>' +
        '<span class="sheet-tab-meta">' + esc(s.title) + '</span>' +
        '</button>';
    }).join('');
  }

  function renderMeta() {
    var meta = state.meta[state.sheetId];
    document.querySelectorAll('[data-meta]').forEach(function (input) {
      var key = input.getAttribute('data-meta');
      input.value = meta[key] == null ? '' : meta[key];
    });
  }

  /* ---------------- 渲染：核对视图 ---------------- */

  function checkBoxHtml(id, checked, label) {
    return '<label class="check">' +
      '<input type="checkbox" data-check-id="' + esc(id) + '"' + (checked ? ' checked' : '') +
      ' aria-label="' + esc(label) + '">' +
      '<span class="check-box" aria-hidden="true"></span>' +
      '</label>';
  }

  function renderListView(sheet) {
    var map = state.checks[sheet.id] || {};
    var globalIdx = 0;
    var html = sheet.groups.map(function (g) {
      var rowsHtml = g.rows.map(function (r) {
        globalIdx += 1;
        var checked = !!map[r.id];
        return '<div class="check-row' + (checked ? ' is-checked' : '') + '" data-item-id="' + esc(r.id) + '">' +
          checkBoxHtml(r.id, checked, r.name) +
          '<div class="check-body">' +
          '<div class="check-name"><span class="check-idx">' + pad2(globalIdx) + '</span>' + esc(r.name) +
          '<span class="check-state-tag">已核对</span></div>' +
          '<div class="check-standard">' + esc(r.standard) + '</div>' +
          '</div></div>';
      }).join('');
      var gDone = g.rows.filter(function (r) { return !!map[r.id]; }).length;
      return '<section class="group-card">' +
        '<header class="group-head"><h2>' + esc(g.title) + '</h2>' +
        '<span class="group-count"><b>' + gDone + '</b> / ' + g.rows.length + ' 已核对</span></header>' +
        rowsHtml + '</section>';
    }).join('');
    return html;
  }

  function renderTableView(sheet) {
    var map = state.checks[sheet.id] || {};
    var realCols = sheet.columns.filter(function (c) { return c.key !== '_check'; });
    var headHtml = '<tr><th class="col-center check-cell" scope="col">核对</th>' +
      realCols.map(function (c) {
        return '<th scope="col" class="' + (c.align === 'center' ? 'col-center' : '') + '">' + esc(c.label) + '</th>';
      }).join('') + '</tr>';

    var bodyHtml = sheet.rows.map(function (r, i) {
      var checked = !!map[r.id];
      var cells = realCols.map(function (c) {
        var v = c.key === '_idx' ? pad2(i + 1) : r[c.key];
        var cls = '';
        if (c.key === 'code') cls = 'code-cell';
        else if (c.key === 'station') cls = 'station-cell';
        else if (c.key === 'tolerance') cls = 'tol-cell';
        else if (c.key === 'instrument') cls = 'inst-cell';
        if (c.align === 'center') cls += ' col-center';
        return '<td class="' + cls.trim() + '">' + esc(v) + '</td>';
      }).join('');
      return '<tr data-item-id="' + esc(r.id) + '" class="' + (checked ? 'is-checked' : '') + '">' +
        '<td class="check-cell">' + checkBoxHtml(r.id, checked, r.code + ' ' + r.point) + '</td>' +
        cells + '</tr>';
    }).join('');

    var done = checkedCount(sheet);
    var columnCount = sheet.columns.filter(function (c) { return c.key !== '_check'; }).length;
    return '<div class="table-card"><div class="table-scroll">' +
      '<table class="screen-table"><thead>' + headHtml + '</thead>' +
      '<tbody>' + bodyHtml + '</tbody></table></div>' +
      '<div class="table-foot">共 <b>' + sheet.rows.length + '</b> 个校对点（' +
      columnCount + ' 列）· 已核对 <b>' + done + '</b> 项 · ' +
      '印刷时按 A4 自动分页，每页重复表头与页码</div></div>';
  }

  function renderView() {
    var sheet = currentSheet();
    titleEl.textContent = sheet.title;
    viewEl.innerHTML = sheet.kind === 'table' ? renderTableView(sheet) : renderListView(sheet);
    refreshProgress();
  }

  /* 勾选变化后，只同步样式与计数（不重建 DOM，保留焦点与滚动） */
  function refreshCheckState() {
    var sheet = currentSheet();
    var map = state.checks[sheet.id] || {};
    viewEl.querySelectorAll('[data-item-id]').forEach(function (row) {
      var id = row.getAttribute('data-item-id');
      row.classList.toggle('is-checked', !!map[id]);
      var cb = row.querySelector('input[data-check-id]');
      if (cb) cb.checked = !!map[id];
    });
    /* 分组计数 */
    if (sheet.kind === 'list') {
      var groupCards = viewEl.querySelectorAll('.group-card');
      sheet.groups.forEach(function (g, gi) {
        var card = groupCards[gi];
        if (!card) return;
        var done = g.rows.filter(function (r) { return !!map[r.id]; }).length;
        var countEl = card.querySelector('.group-count b');
        if (countEl) countEl.textContent = String(done);
      });
    } else {
      var footB = viewEl.querySelector('.table-foot b');
      if (footB) footB.textContent = String(checkedCount(sheet));
    }
    refreshProgress();
  }

  function refreshProgress() {
    var sheet = currentSheet();
    var total = DATA.flattenItems(sheet).length;
    var done = checkedCount(sheet);
    var pct = total ? Math.round((done / total) * 100) : 0;
    barDone.textContent = String(done);
    barTotal.textContent = String(total);
    barFill.style.width = pct + '%';
    topDone.textContent = String(done);
    topTotal.textContent = String(total);
    topFill.style.width = pct + '%';
  }

  function selectSheet(id, pushHash) {
    if (!DATA.getSheet(id) || id === state.sheetId) {
      if (pushHash) history.replaceState(null, '', '#sheet/' + state.sheetId);
      return;
    }
    state.sheetId = id;
    save();
    renderTabs();
    renderMeta();
    renderView();
    if (pushHash) history.replaceState(null, '', '#sheet/' + id);
  }

  /* ---------------- 事件绑定 ---------------- */

  tabsEl.addEventListener('click', function (e) {
    var btn = e.target.closest('.sheet-tab');
    if (!btn) return;
    selectSheet(btn.getAttribute('data-sheet'), true);
  });

  document.querySelectorAll('[data-meta]').forEach(function (input) {
    input.addEventListener('input', function () {
      var key = input.getAttribute('data-meta');
      state.meta[state.sheetId][key] = input.value;
      save();
    });
  });

  viewEl.addEventListener('change', function (e) {
    var cb = e.target.closest('input[data-check-id]');
    if (!cb) return;
    var id = cb.getAttribute('data-check-id');
    if (!state.checks[state.sheetId]) state.checks[state.sheetId] = {};
    state.checks[state.sheetId][id] = cb.checked;
    save();
    refreshCheckState();
  });

  document.getElementById('btn-check-all').addEventListener('click', function () {
    var sheet = currentSheet();
    var map = {};
    DATA.flattenItems(sheet).forEach(function (it) { map[it.id] = true; });
    state.checks[sheet.id] = map;
    save();
    refreshCheckState();
  });

  document.getElementById('btn-clear-all').addEventListener('click', function () {
    state.checks[currentSheet().id] = {};
    save();
    refreshCheckState();
  });

  window.addEventListener('hashchange', function () {
    var m = /^#sheet\/([\w-]+)$/.exec(location.hash || '');
    if (m) selectSheet(m[1], false);
  });

  /* ---------------- 打印预览：资源按需加载 + 快照 + 代数隔离 ---------------- */

  var previewGen = 0;
  var printModulePromise = null;
  var currentSnapshot = null;

  function loadPrintModule() {
    if (window.CalibPrint) return Promise.resolve(window.CalibPrint);
    if (printModulePromise) return printModulePromise;
    printModulePromise = new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = 'print/print.js';
      script.async = true;
      script.dataset.lazyPrint = 'module';
      script.addEventListener('load', function () {
        if (window.CalibPrint) resolve(window.CalibPrint);
        else reject(new Error('print.js 已加载但未注册 CalibPrint'));
      });
      script.addEventListener('error', function () {
        printModulePromise = null;
        reject(new Error('印刷排版模块 print.js 加载失败'));
      });
      document.head.appendChild(script);
    });
    return printModulePromise;
  }

  function setPhase(name, stateName, detail) {
    var el = phaseEls[name];
    if (!el) return;
    el.setAttribute('data-state', stateName);
    if (detail != null) {
      var d = el.querySelector('.phase-detail');
      if (d) d.textContent = detail;
    }
  }

  function resetPhases() {
    Object.keys(phaseEls).forEach(function (name) {
      setPhase(name, 'pending', name === 'module' ? 'print.js'
        : name === 'css' ? 'print.css'
        : name === 'font' ? 'checksheet-print.woff2' : '页头 · 页码 · 跨页表头');
    });
  }

  function setPill(text, kind) {
    pill.textContent = text;
    pill.className = 'preview-state-pill' + (kind ? ' is-' + kind : '');
  }

  function buildSnapshot(sheet) {
    var meta = state.meta[sheet.id] || {};
    var map = state.checks[sheet.id] || {};
    var items = DATA.flattenItems(sheet);
    var checked = items.filter(function (it) { return !!map[it.id]; }).length;
    var now = new Date();
    var rand = Math.random().toString(36).slice(2, 6).toUpperCase();
    return {
      token: 'ps_' + Date.now().toString(36) + '_' + rand.toLowerCase(),
      docNo: sheet.docPrefix + '-' + now.getFullYear() + pad2(now.getMonth() + 1) + pad2(now.getDate()) + '-' + rand,
      createdAt: now.toISOString(),
      sheetId: sheet.id,
      title: sheet.title,
      subtitle: sheet.subtitle,
      kind: sheet.kind,
      columns: sheet.columns.map(function (c) { return Object.assign({}, c); }),
      groups: sheet.groups ? JSON.parse(JSON.stringify(sheet.groups)) : null,
      rows: sheet.rows ? JSON.parse(JSON.stringify(sheet.rows)) : null,
      meta: {
        deviceCode: meta.deviceCode || '',
        deviceName: meta.deviceName || '',
        station: meta.station || '',
        date: meta.date || todayStr(),
        operator: meta.operator || ''
      },
      checks: Object.assign({}, map),
      total: items.length,
      checked: checked
    };
  }

  function failPreview(gen, err, phaseName) {
    if (gen !== previewGen) return;
    // 把仍在进行/等待的阶段标成错误，已完成的保留
    Object.keys(phaseEls).forEach(function (name) {
      var st = phaseEls[name].getAttribute('data-state');
      if (st === 'doing' || (name === phaseName && st === 'pending')) setPhase(name, 'error', '失败');
    });
    statusErrorText.textContent = (err && err.message ? err.message : '印刷资源准备失败') +
      '。可点击「重新准备」重试；屏幕上的勾选内容不会丢失。';
    statusCard.classList.add('has-error');
    overlay.classList.add('is-error-state');
    setPill('准备失败', 'error');
    btnDoPrint.disabled = true;
    btnOpenPrint.classList.remove('is-loading');
    delete overlay.dataset.ready;
    if (window && window.console) console.error('[print-preview]', err);
  }

  function openPreview() {
    var gen = ++previewGen;
    var sheet = currentSheet();
    var snapshot = buildSnapshot(sheet);
    currentSnapshot = snapshot;

    overlay.hidden = false;
    overlay.classList.remove('is-ready', 'is-error-state');
    overlay.dataset.ready = 'false';
    statusCard.classList.remove('has-error');
    stage.innerHTML = '';
    btnDoPrint.disabled = true;
    btnOpenPrint.classList.add('is-loading');
    btnOpenPrint.disabled = true;
    document.getElementById('preview-sheet-sub').textContent =
      sheet.tabLabel + ' · ' + sheet.lengthLabel + ' · 单据号 ' + snapshot.docNo;
    setPill('正在准备印刷资源…', '');
    resetPhases();
    setPhase('module', 'doing');

    loadPrintModule()
      .then(function (CalibPrint) {
        if (gen !== previewGen) return null;
        setPhase('module', 'done', '已加载');
        return CalibPrint.initAssets({
          onPhase: function (phase, phaseState, detail) {
            if (gen === previewGen) setPhase(phase, phaseState, detail);
          }
        }).then(function () { return CalibPrint; });
      })
      .then(function (CalibPrint) {
        if (gen !== previewGen || !CalibPrint) return null;
        setPhase('layout', 'doing');
        var pages = CalibPrint.paginate(snapshot);
        if (gen !== previewGen) return null;
        return CalibPrint.renderStage(stage, snapshot, pages).then(function (result) {
          if (gen !== previewGen) return null;
          if (result.overflow && result.overflow.length) {
            throw new Error('纸面排版溢出：第 ' +
              result.overflow.map(function (o) { return o.page; }).join('、') + ' 页');
          }
          return result.pageCount;
        });
      })
      .then(function (pageCount) {
        if (gen !== previewGen || pageCount == null) return;
        setPhase('layout', 'done', pageCount + ' 页');
        overlay.classList.add('is-ready');
        overlay.dataset.ready = 'true';
        setPill('已就绪 · 共 ' + pageCount + ' 页', 'ready');
        btnDoPrint.disabled = false;
        btnOpenPrint.classList.remove('is-loading');
        btnOpenPrint.disabled = false;
        // 供自动化验证 / 自查读取当前那次快照
        window.__calibPreview = {
          token: snapshot.token,
          docNo: snapshot.docNo,
          sheetId: snapshot.sheetId,
          pageCount: pageCount,
          checked: snapshot.checked,
          total: snapshot.total
        };
      })
      .catch(function (err) {
        var phase = err && err.phase ? err.phase : 'css';
        failPreview(gen, err, phase);
      });
  }

  function closePreview() {
    previewGen += 1; // 使任何尚未完成的准备回调失效
    overlay.hidden = true;
    overlay.classList.remove('is-ready', 'is-error-state');
    overlay.dataset.ready = 'false';
    stage.innerHTML = '';
    btnDoPrint.disabled = true;
    btnOpenPrint.classList.remove('is-loading');
    btnOpenPrint.disabled = false;
    currentSnapshot = null;
    delete window.__calibPreview;
  }

  btnOpenPrint.addEventListener('click', openPreview);
  btnClosePreview.addEventListener('click', closePreview);
  btnRetry.addEventListener('click', openPreview);
  btnDoPrint.addEventListener('click', function () {
    if (btnDoPrint.disabled || overlay.dataset.ready !== 'true') return;
    // 打印的是当前预览里这一份快照的纸面；重复点击只重复提交同一份内容，
    // 不会向纸面追加任何旧页面（stage 在每次打开时整体重建）。
    window.print();
  });
  overlay.addEventListener('click', function (e) {
    if (e.target === overlay) closePreview();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !overlay.hidden) closePreview();
  });

  /* ---------------- 启动 ---------------- */

  (function init() {
    var m = /^#sheet\/([\w-]+)$/.exec(location.hash || '');
    if (m && DATA.getSheet(m[1])) state.sheetId = m[1];
    renderTabs();
    renderMeta();
    renderView();
    if (!location.hash) history.replaceState(null, '', '#sheet/' + state.sheetId);
    window.__CALIB_APP_READY__ = true;
    document.documentElement.setAttribute('data-app-ready', 'true');
  })();
})();
