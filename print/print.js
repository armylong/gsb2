/* ============================================================
 * 设备校对单 · 印刷排版模块（懒加载，window.CalibPrint）
 * 仅在用户进入打印预览时由 assets/app.js 动态注入本脚本。
 * 职责：
 *   1. 按需注入 print/print.css 并等待专用字体真正就绪；
 *   2. 用真实 Chrome 排版度量（mm 几何 + 行高实测）贪心分页，
 *      保证长表每一行都有归属、每页重复表头与页码；
 *   3. 把「当次快照」渲染成 A4 纸面并做屏幕预览缩放；
 *   4. 渲染后回检溢出，必要时加大安全余量重新分页。
 * 本模块不读取也不修改屏幕勾选状态，只渲染传入的 snapshot。
 * ============================================================ */
(function (global) {
  'use strict';

  var CSS_URL = 'print/print.css';
  var FONT_FAMILY = 'ChecksheetPrint';
  /* 触发专用字体加载用的样例字符（字体本身是全量用字子集） */
  var FONT_SAMPLE = '设备校对单开机点检周度保养校准产线逐点长表跨页表头页码' +
    '核对已待编号工位点位标准要求允许偏差器具序号资料日期校对人车间' +
    '0123456789JC-KJ-ZB-A-LINE±≤≥℃φ°Ω·—-/().,:%✓';

  var SAFETY_SLACK_PX = 12;   /* 边框舍入 / 亚像素余量 */
  var MM_TO_PX = 96 / 25.4;   /* CSS 绝对长度换算 */

  var assetsPromise = null;
  var assetsReady = false;
  var measureRoot = null;

  function pad2(n) { return String(n).padStart(2, '0'); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function nextFrames(n) {
    return new Promise(function (resolve) {
      function tick() { if (--n <= 0) resolve(); else requestAnimationFrame(tick); }
      requestAnimationFrame(tick);
    });
  }
  function withTimeout(promise, ms, message, phase) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        var err = new Error(message);
        err.phase = phase;
        reject(err);
      }, ms);
      promise.then(function (v) { clearTimeout(timer); resolve(v); },
        function (e) { clearTimeout(timer); reject(e); });
    });
  }

  /* ---------------- 资源：印刷规则 + 专用字体 ---------------- */

  function injectCss(onPhase) {
    return new Promise(function (resolve, reject) {
      var existing = document.querySelector('link[data-print-css]');
      if (existing && existing.sheet) { resolve(); return; }
      if (existing) { existing.remove(); }
      var link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = CSS_URL;
      link.dataset.printCss = '1';
      link.addEventListener('load', function () { resolve(); });
      link.addEventListener('error', function () {
        link.remove();
        var err = new Error('印刷规则 print.css 加载失败（' + CSS_URL + '）');
        err.phase = 'css';
        reject(err);
      });
      document.head.appendChild(link);
    });
  }

  function ensureFont(onPhase) {
    if (!document.fonts || !document.fonts.load) {
      /* 极端旧环境：没有 FontFaceSet，不阻塞，回退系统字体栈 */
      return Promise.resolve();
    }
    var loadPromise = document.fonts.load('12px "' + FONT_FAMILY + '"', FONT_SAMPLE)
      .then(function (faces) {
        if (faces && faces.length === 0) {
          throw new Error('专用字体 "' + FONT_FAMILY + '" 未匹配到可用字形');
        }
        return document.fonts.ready;
      });
    return withTimeout(loadPromise, 20000,
      '专用印刷字体在 20 秒内未就绪（checksheet-print.woff2）', 'font')
      .catch(function (err) {
        if (err && err.phase === 'font') throw err;
        var e = new Error('专用印刷字体加载失败：' + (err && err.message ? err.message : '网络错误'));
        e.phase = 'font';
        throw e;
      });
  }

  function initAssets(options) {
    var onPhase = (options && options.onPhase) || function () {};
    if (assetsReady) {
      /* 第二次及以后打开：资源已在本页生命周期内就绪，立即回报完成 */
      Promise.resolve().then(function () {
        onPhase('css', 'done', 'print.css 已应用（缓存）');
        onPhase('font', 'done', '字体已就绪（缓存）');
      });
      return Promise.resolve();
    }
    if (assetsPromise) return assetsPromise;
    assetsPromise = (function () {
      onPhase('css', 'doing', '下载并应用印刷规则');
      return injectCss().then(function () {
        onPhase('css', 'done', 'print.css 已应用');
        onPhase('font', 'doing', '等待专用字体就绪');
        return ensureFont();
      }).then(function () {
        onPhase('font', 'done', '字体已就绪');
        assetsReady = true;
      }).catch(function (err) {
        assetsPromise = null; /* 允许「重新准备」重试 */
        throw err;
      });
    })();
    return assetsPromise;
  }

  /* ---------------- 快照 → 块序列 ---------------- */

  function buildBlocks(snapshot) {
    var blocks = [];
    var seq = 0;
    if (snapshot.kind === 'table') {
      snapshot.rows.forEach(function (r) {
        seq += 1;
        blocks.push({ type: 'row', seq: seq, row: r });
      });
    } else {
      snapshot.groups.forEach(function (g) {
        blocks.push({ type: 'band', title: g.title });
        g.rows.forEach(function (r) {
          seq += 1;
          blocks.push({ type: 'row', seq: seq, row: r });
        });
      });
    }
    return blocks;
  }

  function colgroupHtml(snapshot) {
    return '<colgroup>' + snapshot.columns.map(function (c) {
      return '<col' + (c.width ? ' style="width:' + c.width + '"' : '') + '>';
    }).join('') + '</colgroup>';
  }

  function theadHtml(snapshot) {
    return '<thead><tr>' + snapshot.columns.map(function (c) {
      var cls = c.align === 'center' ? ' class="tc-center"' : '';
      return '<th' + cls + '>' + esc(c.label) + '</th>';
    }).join('') + '</tr></thead>';
  }

  function checkCellHtml(snapshot, row) {
    var done = !!snapshot.checks[row.id];
    return '<td class="tc-center col-check">' +
      '<span class="pcheck' + (done ? ' pcheck--done' : '') + '">' +
      '<span class="pcheck-box" aria-hidden="true"></span>' +
      '<span class="pcheck-word">' + (done ? '已核对' : '待核对') + '</span>' +
      '</span></td>';
  }

  function blockRowHtml(snapshot, block) {
    if (block.type === 'band') {
      return '<tr class="group-band"><td colspan="' + snapshot.columns.length + '">' +
        esc(block.title) + '</td></tr>';
    }
    var row = block.row;
    var done = !!snapshot.checks[row.id];
    var tds = snapshot.columns.map(function (c) {
      if (c.key === '_check') return checkCellHtml(snapshot, row);
      var value;
      if (c.key === '_idx') value = pad2(block.seq);
      else value = row[c.key];
      var cls = [];
      if (c.align === 'center') cls.push('tc-center');
      if (c.key === 'code') cls.push('pcol-code');
      if (c.key === 'tolerance') cls.push('pcol-tolerance');
      if (c.key === '_idx') cls.push('pcol-_idx');
      var classAttr = cls.length ? ' class="' + cls.join(' ') + '"' : '';
      return '<td' + classAttr + '>' + esc(value) + '</td>';
    }).join('');
    var code = row.code || row.id || '';
    return '<tr class="p-row' + (done ? ' is-checked' : '') + '" data-code="' + esc(code) +
      '" data-item-id="' + esc(row.id) + '">' + tds + '</tr>';
  }

  function headerHtml(snapshot) {
    var meta = snapshot.meta || {};
    var pct = snapshot.total ? Math.round((snapshot.checked / snapshot.total) * 100) : 0;
    var operator = meta.operator ? esc(meta.operator) : '　　　　';
    return '<header class="sheet-header">' +
      '<div class="sh-top">' +
      '<span class="sh-brand">设备校对单</span>' +
      '<span class="sh-doc">单据编号：' + esc(snapshot.docNo) + '</span>' +
      '</div>' +
      '<h1 class="sh-title">' + esc(snapshot.title) + '</h1>' +
      '<div class="sh-meta">' +
      '<span>设备编号：<b>' + esc(meta.deviceCode || '—') + '</b></span>' +
      '<span>设备名称：<b>' + esc(meta.deviceName || '—') + '</b></span>' +
      '<span>位置 / 工位：<b>' + esc(meta.station || '—') + '</b></span>' +
      '<span>校对日期：<b>' + esc(meta.date || '—') + '</b></span>' +
      '<span>校对人：<b>' + operator + '</b></span>' +
      '</div>' +
      '<div class="sh-progress">' +
      '<span>本次勾选核对进度</span>' +
      '<span class="sh-progress-num">' + snapshot.checked + ' / ' + snapshot.total + ' 项</span>' +
      '<span class="sh-progress-pct">' + pct + '%</span>' +
      '<span class="sh-progress-hint">纸面内容为打开预览时的快照</span>' +
      '</div>' +
      '</header>';
  }

  function footerHtml(snapshot, pageIndex, pageCount) {
    return '<footer class="sheet-footer">' +
      '<span class="sf-left">' + esc(snapshot.title) + ' · ' + esc(snapshot.meta.deviceCode || '') + '</span>' +
      '<span class="sf-page">第 ' + pageIndex + ' 页 / 共 ' + pageCount + ' 页</span>' +
      '<span class="sf-sign">校对人签字：____________</span>' +
      '</footer>';
  }

  function sheetInnerHtml(snapshot, pageIndex, pageCount, pageBlocks) {
    var rowsHtml = pageBlocks.map(function (b) { return blockRowHtml(snapshot, b); }).join('');
    return headerHtml(snapshot) +
      '<div class="sheet-body"><table class="print-table">' +
      colgroupHtml(snapshot) + theadHtml(snapshot) +
      '<tbody>' + rowsHtml + '</tbody></table></div>' +
      footerHtml(snapshot, pageIndex, pageCount);
  }

  /* ---------------- 实测度量 + 贪心分页 ---------------- */

  function getMeasureRoot() {
    if (measureRoot && document.body.contains(measureRoot)) return measureRoot;
    measureRoot = document.createElement('div');
    measureRoot.id = 'print-measure';
    measureRoot.setAttribute('aria-hidden', 'true');
    measureRoot.style.cssText =
      'position:fixed;left:-20000px;top:0;width:' + (210 * MM_TO_PX) + 'px;' +
      'visibility:hidden;pointer-events:none;z-index:-1;';
    document.body.appendChild(measureRoot);
    return measureRoot;
  }

  function verticalMargin(el) {
    var cs = global.getComputedStyle(el);
    var top = parseFloat(cs.marginTop) || 0;
    var bottom = parseFloat(cs.marginBottom) || 0;
    return top + bottom;
  }

  function measureAndPack(snapshot, extraSlack) {
    var root = getMeasureRoot();
    var blocks = buildBlocks(snapshot);

    /* 度量用整张表（所有行），行高与分页后完全一致 */
    root.innerHTML = '<section class="sheet sheet--measure">' +
      headerHtml(snapshot) +
      '<div class="sheet-body"><table class="print-table">' +
      colgroupHtml(snapshot) + theadHtml(snapshot) +
      '<tbody>' + blocks.map(function (b) { return blockRowHtml(snapshot, b); }).join('') +
      '</tbody></table></div>' +
      footerHtml(snapshot, 1, 1) +
      '</section>';

    var sheet = root.querySelector('.sheet');
    var cs = global.getComputedStyle(sheet);
    var padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    var sheetContentH = sheet.clientHeight - padY;

    var headerEl = sheet.querySelector('.sheet-header');
    var footerEl = sheet.querySelector('.sheet-footer');
    var headerH = headerEl.offsetHeight + verticalMargin(headerEl);
    var footerH = footerEl.offsetHeight + verticalMargin(footerEl);
    var theadH = sheet.querySelector('thead tr').offsetHeight;

    var trs = sheet.querySelectorAll('tbody tr');
    var heights = [];
    trs.forEach(function (tr) { heights.push(tr.offsetHeight); });

    var rowBudget = sheetContentH - headerH - footerH - theadH -
      SAFETY_SLACK_PX - (extraSlack || 0);

    var pages = [];
    var current = [];
    var used = 0;
    blocks.forEach(function (b, i) {
      var h = heights[i] || 0;
      if (current.length > 0 && used + h > rowBudget) {
        pages.push(current);
        current = [];
        used = 0;
      }
      current.push(b);
      used += h;
    });
    if (current.length > 0 || pages.length === 0) pages.push(current);

    return {
      pages: pages,
      geometry: {
        sheetWidthPx: sheet.offsetWidth,
        sheetHeightPx: sheet.offsetHeight,
        rowBudgetPx: Math.round(rowBudget),
        theadHeightPx: theadH,
        maxRowHeightPx: Math.max.apply(null, heights.concat([0]))
      }
    };
  }

  function paginate(snapshot) {
    var packed = measureAndPack(snapshot, 0);
    return packed.pages;
  }

  /* ---------------- 渲染与预览缩放 ---------------- */

  function renderInto(stage, snapshot, pages) {
    stage.innerHTML = '';
    pages.forEach(function (pageBlocks, i) {
      var scaler = document.createElement('div');
      scaler.className = 'sheet-scaler';
      var sheet = document.createElement('section');
      sheet.className = 'sheet';
      sheet.setAttribute('data-page', String(i + 1));
      sheet.innerHTML = sheetInnerHtml(snapshot, i + 1, pages.length, pageBlocks);
      scaler.appendChild(sheet);
      stage.appendChild(scaler);
    });
    applyScales();
  }

  function applyScales() {
    var stage = document.getElementById('print-stage');
    if (!stage) return;
    var avail = stage.clientWidth - 2;
    stage.querySelectorAll('.sheet-scaler').forEach(function (scaler) {
      var sheet = scaler.querySelector('.sheet');
      if (!sheet) return;
      var w = sheet.offsetWidth;
      var h = sheet.offsetHeight;
      var scale = w > avail ? avail / w : 1;
      sheet.style.transform = scale < 0.999 ? 'scale(' + scale.toFixed(4) + ')' : '';
      scaler.style.width = Math.round(w * scale) + 'px';
      scaler.style.height = Math.round(h * scale) + 'px';
    });
  }

  function collectOverflow(stage) {
    var bad = [];
    stage.querySelectorAll('.sheet').forEach(function (sheet) {
      var vOverflow = sheet.scrollHeight - sheet.clientHeight;
      var hOverflow = sheet.scrollWidth - sheet.clientWidth;
      if (vOverflow > 1 || hOverflow > 1) {
        bad.push({ page: sheet.getAttribute('data-page'), v: vOverflow, h: hOverflow });
      }
    });
    return bad;
  }

  async function renderStage(stage, snapshot, pages) {
    var currentPages = pages;
    renderInto(stage, snapshot, currentPages);
    await nextFrames(2);

    /* 自愈：若真实渲染出现溢出（字体度量/舍入差异），加大余量重新分页 */
    var extra = 0;
    for (var guard = 0; guard < 5; guard += 1) {
      var overflow = collectOverflow(stage);
      if (overflow.length === 0) break;
      extra += 10;
      var repacked = measureAndPack(snapshot, extra).pages;
      currentPages = repacked;
      renderInto(stage, snapshot, currentPages);
      await nextFrames(2);
    }
    applyScales();
    return { pageCount: currentPages.length, overflow: collectOverflow(stage) };
  }

  global.addEventListener('resize', function () {
    var overlay = document.getElementById('print-overlay');
    if (overlay && !overlay.hidden) applyScales();
  });

  global.CalibPrint = {
    FONT_FAMILY: FONT_FAMILY,
    CSS_URL: CSS_URL,
    initAssets: initAssets,
    paginate: paginate,
    renderStage: renderStage,
    applyScales: applyScales,
    /* 便于自动化自查 */
    measureAndPack: measureAndPack
  };
})(window);
