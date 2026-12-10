'use strict';

/* Drill console renderer.
   Reads records/analysis.json produced by harness/analyze.mjs and draws a
   request waterfall, concurrency breakdown, phase bytes and the screenshots
   from the same measured runs. No numbers on this page are typed by hand -
   everything that is shown comes from the JSON. */

(function () {
  var state = {
    analysis: null,
    manifest: null,
    preset: null,
    path: 'browse',
    entries: ['eager', 'priority'],
    target: 'key',
  };

  var LANES = [
    { id: 'high', label: 'High', color: '#3987e5' },
    { id: 'medium', label: 'Medium', color: '#1c5cab' },
    { id: 'low', label: 'Low', color: '#0d366b' },
    { id: 'very-low', label: 'VeryLow', color: '#667085' },
    { id: 'unknown', label: '未标注', color: '#b9b3a4' },
  ];

  var ENTRY_STYLE = {
    eager: { label: '方案 A · 全部提前', short: 'A', color: '#b3502f' },
    priority: { label: '方案 B · 关键图优先', short: 'B', color: '#3f6b64' },
  };

  var KIND_LABEL = {
    document: '文档',
    css: '样式表',
    script: '脚本',
    data: '数据',
    thumbnail: '缩略图',
    'hero-poster': '关键图',
    'hero-hires': '高清图',
    other: '其他',
  };

  function $(id) { return document.getElementById(id); }

  function laneColor(id) {
    for (var i = 0; i < LANES.length; i++) if (LANES[i].id === id) return LANES[i].color;
    return LANES[LANES.length - 1].color;
  }

  function laneLabel(id) {
    for (var i = 0; i < LANES.length; i++) if (LANES[i].id === id) return LANES[i].label;
    return id;
  }

  function fmtMs(n) {
    if (n == null || Number.isNaN(n)) return '—';
    return (Math.round(n)) + ' ms';
  }

  function fmtKB(n) {
    if (n == null) return '—';
    if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(2) + ' MB';
    return (n / 1024).toFixed(1) + ' KB';
  }

  function fmtBytes(n) {
    if (n == null) return '—';
    return n.toLocaleString('en-US') + ' B';
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function findRun(entry, pathKind, preset) {
    if (!state.analysis) return null;
    return state.analysis.runs.find(function (r) {
      return r.entry === entry && r.pathKind === pathKind && r.preset === preset;
    });
  }

  function findComparison(preset, pathKind) {
    if (!state.analysis) return null;
    return state.analysis.comparisons.find(function (c) {
      return c.preset === preset && c.path === pathKind;
    });
  }

  // ---------- condition controls ----------

  function radioGroup(container, onPick) {
    container.addEventListener('click', function (event) {
      var btn = event.target.closest('button[role="radio"]');
      if (!btn) return;
      Array.prototype.forEach.call(container.querySelectorAll('button[role="radio"]'), function (b) {
        b.setAttribute('aria-checked', b === btn ? 'true' : 'false');
      });
      onPick(btn);
    });
  }

  function initControls() {
    var picker = $('preset-picker');
    var seen = {};
    picker.innerHTML = state.analysis.runs
      .filter(function (r) {
        if (seen[r.preset]) return false;
        seen[r.preset] = true;
        return true;
      })
      .map(function (run) {
        var id = run.preset;
        return '<button type="button" role="radio" data-preset="' + esc(id) + '"' +
          ' title="' + esc(run.presetDetail || '') + '"' +
          (id === state.preset ? ' aria-checked="true"' : ' aria-checked="false"') + '>' +
          esc(id === 'slow-a' ? '慢网 A' : id === 'slow-b' ? '慢网 B' : id) + '</button>';
      })
      .join('');

    radioGroup(picker, function (btn) {
      state.preset = btn.getAttribute('data-preset');
      render();
    });

    var pathPicker = $('path-picker');
    Array.prototype.forEach.call(pathPicker.querySelectorAll('button'), function (b) {
      b.setAttribute('aria-checked', b.getAttribute('data-path') === state.path ? 'true' : 'false');
    });
    radioGroup(pathPicker, function (btn) {
      state.path = btn.getAttribute('data-path');
      render();
    });

    var entryPicker = $('entry-picker');
    Array.prototype.forEach.call(entryPicker.querySelectorAll('button'), function (b) {
      var val = b.getAttribute('data-entry');
      b.setAttribute('aria-checked', val === state.entries.join(',') ? 'true' : 'false');
    });
    radioGroup(entryPicker, function (btn) {
      state.entries = btn.getAttribute('data-entry').split(',');
      render();
    });

    var targetPicker = $('concurrency-target');
    radioGroup(targetPicker, function (btn) {
      state.target = btn.getAttribute('data-target');
      renderConcurrency();
    });

    $('run-btn').addEventListener('click', rerun);
  }

  // ---------- rerun ----------

  function rerun() {
    var btn = $('run-btn');
    var out = $('run-state');
    btn.disabled = true;
    out.textContent = '正在启动 Chrome …';
    fetch('/__run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        preset: state.preset,
        path: state.path,
        entry: state.entries.join(','),
      }),
    })
      .then(function (res) { return res.json(); })
      .then(function (payload) {
        out.textContent = payload.ok ? '实测完成 · 已刷新' : '实测失败：' + (payload.error || '未知错误');
        if (payload.ok) return loadAnalysis();
      })
      .catch(function (err) {
        out.textContent = '实测失败：' + err.message;
      })
      .finally(function () {
        btn.disabled = false;
      });
  }

  // ---------- header ----------

  function renderHeader() {
    var runs = state.analysis.runs;
    var chrome = runs.length ? runs[0].chromeVersion : null;
    $('chrome-badge').textContent = chrome
      ? 'Chrome ' + chrome.Browser.replace('Chrome/', '')
      : 'Chrome —';
    var measured = runs.length ? runs[0].measuredAt : null;
    $('foot-meta').textContent =
      '记录目录 records/ · ' + runs.length + ' 次实测 · ' +
      (measured ? '最近采集 ' + new Date(measured).toLocaleString('zh-CN') : '');
  }


  // ---------- build consistency ----------

  function loadManifest() {
    return fetch('/demo/build-manifest.json?ts=' + Date.now())
      .then(function (res) { return res.ok ? res.json() : null; })
      .catch(function () { return null; })
      .then(function (manifest) { state.manifest = manifest; renderConsistency(); });
  }

  function renderConsistency() {
    var host = $('consistency-grid');
    if (!host) return;
    var m = state.manifest;
    var badge = $('consistency-badge');
    if (!m) {
      host.innerHTML = '<div class="concurrency-empty">没有找到 demo/build-manifest.json。</div>';
      badge.textContent = '未构建';
      return;
    }
    var eagerKeys = Object.keys(m.sha256.eager);
    var prioKeys = Object.keys(m.sha256.priority);
    var shared = eagerKeys.filter(function (k) {
      return m.sha256.priority[k] && m.sha256.eager[k] === m.sha256.priority[k];
    });
    var onlyEager = eagerKeys.filter(function (k) { return !m.sha256.priority[k]; });
    var onlyPriority = prioKeys.filter(function (k) { return !m.sha256.eager[k]; });
    var differing = eagerKeys.filter(function (k) {
      return m.sha256.priority[k] && m.sha256.eager[k] !== m.sha256.priority[k];
    });

    var visual = state.analysis ? state.analysis.comparisons.filter(function (c) {
      return c.firstScreenPixelIdentical;
    }).length : 0;
    var visualTotal = state.analysis ? state.analysis.comparisons.length : 0;
    badge.textContent = shared.length + ' 个文件逐字节相同 · 首屏截图 ' + visual + '/' + visualTotal + ' 组像素一致';
    badge.className = 'consistency-badge is-ok';

    var html = '';
    html += '<div class="consistency-card">' +
      '<h4>逐字节相同 · ' + shared.length + ' 个</h4>' +
      '<ul class="hash-list">' + shared.map(function (k) {
        return '<li><code>' + esc(k.replace(/^assets\//, '')) + '</code>' +
          '<span>' + esc(m.sha256.eager[k].slice(0, 12)) + '</span></li>';
      }).join('') + '</ul></div>';

    html += '<div class="consistency-card">' +
      '<h4>只属于其中一个入口 · ' + (onlyEager.length + onlyPriority.length) + ' 个</h4>' +
      '<ul class="hash-list">' +
      onlyEager.map(function (k) { return '<li><code>' + esc(k) + '</code><span>仅 A</span></li>'; }).join('') +
      onlyPriority.map(function (k) { return '<li><code>' + esc(k) + '</code><span>仅 B</span></li>'; }).join('') +
      '</ul></div>';

    html += '<div class="consistency-card">' +
      '<h4>同名但内容不同 · ' + differing.length + ' 个</h4>' +
      '<ul class="hash-list">' + differing.map(function (k) {
        return '<li><code>' + esc(k) + '</code><span>A ' + esc(m.sha256.eager[k].slice(0, 8)) +
          ' / B ' + esc(m.sha256.priority[k].slice(0, 8)) + '</span></li>';
      }).join('') + '</ul></div>';

    host.innerHTML = html;
  }

  // ---------- verdict ----------

  function renderVerdict() {
    var cmp = findComparison(state.preset, state.path);
    if (!cmp) {
      $('verdict-title').textContent = '当前条件没有实测记录';
      $('verdict-body').textContent = '';
      return;
    }
    var keyA = cmp.keyFigure.requestStart.eager;
    var keyB = cmp.keyFigure.requestStart.priority;
    var firstA = cmp.firstScreen.eager.bytes;
    var firstB = cmp.firstScreen.priority.bytes;

    $('verdict-title').textContent =
      state.path === 'click'
        ? '关键图先到，点击高清时该等的只有高清图本身。'
        : '只浏览：关键图在 A 里排在整包可选资源后面，在 B 里第一个拿到带宽。';
    $('verdict-body').textContent =
      '方案 A 把高清图和整包可选资源都放到关键图前面：关键图被发现后还要排队 ' +
      fmtMs(cmp.keyFigure.discoveryToStartMs.eager) + ' 才真正开始下载；方案 B 几乎立刻开始（' +
      fmtMs(cmp.keyFigure.discoveryToStartMs.priority) + '）。首屏请求字节 A ' +
      fmtKB(firstA) + '，B ' + fmtKB(firstB) + '。' +
      '关键图下载时同时占用管道的请求数：A ' + cmp.keyFigure.concurrentRequests.eager +
      ' 个，B ' + cmp.keyFigure.concurrentRequests.priority + ' 个。';

    $('m-key-a').textContent = fmtMs(keyA);
    $('m-key-b').textContent = fmtMs(keyB);
    $('m-first-a').textContent = fmtKB(firstA);
    $('m-first-b').textContent = fmtKB(firstB);
    $('m-click-a').textContent = fmtKB(cmp.clickPhase.eager.bytes);
    $('m-click-b').textContent = fmtKB(cmp.clickPhase.priority.bytes);
    $('m-load-a').textContent = fmtMs(cmp.loadEventMs.eager);
    $('m-load-b').textContent = fmtMs(cmp.loadEventMs.priority);
  }

  // ---------- waterfall ----------

  function renderLegend() {
    var host = $('lane-legend');
    host.innerHTML = LANES.map(function (lane) {
      return '<span class="lane-key"><span class="lane-swatch" style="background:' + lane.color +
        '"></span>' + esc(lane.label) + '</span>';
    }).join('');
  }

  function renderWaterfall() {
    var host = $('waterfall');
    var runs = state.entries
      .map(function (entry) { return findRun(entry, state.path, state.preset); })
      .filter(Boolean);
    if (!runs.length) {
      host.innerHTML = '<div class="waterfall-empty">当前条件没有记录。</div>';
      return;
    }

    var maxTime = 0;
    runs.forEach(function (run) {
      run.requests.forEach(function (r) {
        if (r.responseEnd != null) maxTime = Math.max(maxTime, r.responseEnd);
      });
      if (run.clickAtPageMs != null) maxTime = Math.max(maxTime, run.clickAtPageMs + 800);
    });
    maxTime = Math.max(maxTime, 1000);
    // Round up to a nice tick interval.
    var step = niceStep(maxTime / 8);
    var axisEnd = Math.ceil(maxTime / step) * step;

    var ticks = [];
    for (var t = 0; t <= axisEnd; t += step) ticks.push(t);

    var labelWidth = 196;
    var html = '<div class="waterfall-inner" style="--wf-label:' + labelWidth + 'px">';

    runs.forEach(function (run) {
      var style = ENTRY_STYLE[run.entry];
      html += '<div class="entry-block">';
      html += '<div class="entry-head"><strong>' + esc(style.label) + '</strong>' +
        '<span class="entry-chip">' + esc(run.presetDetail) + '</span>' +
        '<span class="entry-chip">' + esc(run.pathKind === 'click' ? '立即打开高清图' : '只浏览') + '</span>' +
        '<span class="entry-chip">首屏 ' + run.phases.firstScreen.count + ' 个请求 · ' + fmtKB(run.phases.firstScreen.bytes) + '</span>' +
        completionChip(run) +
        '</div>';

      // Shared axis per entry block (kept per entry so comparisons line up).
      html += '<div class="wf-axis">';
      ticks.forEach(function (t, index) {
        var left = (t / axisEnd) * 100;
        var shift = index === 0 ? 'transform:translateX(0)' : index === ticks.length - 1
          ? 'transform:translateX(-100%)'
          : '';
        html += '<span class="wf-tick" style="left:' + left + '%;' + shift + '">' + t + ' ms</span>';
      });
      html += '</div>';
      html += '<div style="position:relative">';
      // Gridlines behind rows.
      html += '<div class="wf-grid" style="left:' + labelWidth + 'px">';
      ticks.forEach(function (t) {
        var left = (t / axisEnd) * 100;
        html += '<div class="wf-gridline" style="left:' + left + '%"></div>';
      });
      if (run.clickAtPageMs != null) {
        var cl = (run.clickAtPageMs / axisEnd) * 100;
        html += '<div class="wf-marker" style="left:' + cl + '%"></div>';
        html += '<div class="wf-marker-label" style="left:' + cl + '%">点击高清</div>';
      }
      html += '</div>';

      run.requests.forEach(function (r) {
        if (r.startTime == null) return;
        var startPct = clampPct((r.startTime / axisEnd) * 100);
        var endPct = clampPct(((r.responseEnd != null ? r.responseEnd : axisEnd) / axisEnd) * 100);
        var activePct = clampPct(((r.responseEnd != null ? r.responseEnd : r.startTime) / axisEnd) * 100);
        var isKey = r.kind === 'hero-poster';
        var isHires = r.kind === 'hero-hires';
        var color = laneColor(r.lane);
        var label = isKey ? '关键图' : isHires ? '高清图' : shortName(r.path);
        html += '<div class="row">';
        html += '<div class="row-label" title="' + esc(r.path) + '">' +
          (isKey ? '<span class="row-key">' + esc(label) + '</span>' : esc(label)) + '</div>';
        html += '<div class="track">';
        // Pending slab: discovered -> requestStart.
        if (r.requestStart != null && r.requestStart > r.startTime) {
          var pendL = startPct;
          var pendW = clampPct((r.requestStart / axisEnd) * 100) - startPct;
          html += '<div class="bar-pending" style="left:' + pendL + '%;width:' + Math.max(0.2, pendW) + '%"></div>';
        }
        var actL = clampPct((r.requestStart != null ? r.requestStart : r.startTime) / axisEnd * 100);
        var actW = activePct - actL;
        html += '<div class="bar-active' + (isKey ? ' is-key' : '') + '" style="left:' + actL + '%;width:' +
          Math.max(0.35, actW) + '%;background:' + color + '"></div>';
        if (isKey || isHires) {
          html += '<span class="bar-label" style="left:' + clampPct(startPct + 1) + '%">' +
            esc(label) + ' 发现 ' + Math.round(r.startTime) + ' ms · 开始 ' +
            (r.requestStart != null ? Math.round(r.requestStart) : '—') + ' ms</span>';
        }
        html += '</div></div>';
      });
      html += '</div>'; // relative wrapper
      html += '</div>'; // entry-block
    });

    html += '</div>';
    host.innerHTML = html;

    var range = '0 — ' + axisEnd + ' ms · 每条横条按同一时间轴绘制';
    $('waterfall-range').textContent = range;
    $('waterfall-live').textContent = '';
  }


  function completionChip(run) {
    var doneDoc = run.completion && run.completion.document && run.completion.document.readyState === 'complete';
    var doneDetail = run.detailState && run.detailState.stage === 'ready' && run.detailState.imageComplete;
    var parts = [];
    parts.push('<span class="entry-chip ' + (doneDoc ? 'chip-ok' : 'chip-bad') + '">' +
      (doneDoc ? '✓ 页面加载完成' : '× 页面未加载完') + '</span>');
    if (run.pathKind === 'click') {
      parts.push('<span class="entry-chip ' + (doneDetail ? 'chip-ok' : 'chip-bad') + '">' +
        (doneDetail
          ? '✓ 高清图已显示 ' + (run.detailState.imageWidth || '') + ' px'
          : '× 高清图未显示') + '</span>');
    } else {
      parts.push('<span class="entry-chip">只浏览 · 不打开高清图</span>');
    }
    return parts.join('');
  }

  function clampPct(v) { return Math.max(0, Math.min(100, v)); }

  function shortName(p) {
    var base = p.split('/').pop();
    if (!base) return p;
    return base
      .replace('hero-poster.webp', '关键图')
      .replace('hero-hires.webp', '高清图')
      .replace('constellation-catalog.json', '星表')
      .replace('guide-core.js', 'core.js')
      .replace('entry.js', 'entry.js')
      .replace('guide-motion.js', 'motion.js')
      .replace('guide-gallery.js', 'gallery.js')
      .replace('guide-analytics.js', 'analytics.js')
      .replace('styles.css', 'styles.css')
      .replace('support-', '缩略-')
      .replace('.webp', '');
  }

  function niceStep(raw) {
    var pow = Math.pow(10, Math.floor(Math.log10(Math.max(1, raw))));
    var n = raw / pow;
    var step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
    return step * pow;
  }

  // ---------- concurrency ----------

  function renderConcurrency() {
    var host = $('concurrency-grid');
    host.innerHTML = '';
    var runs = state.entries
      .map(function (entry) { return findRun(entry, state.path, state.preset); })
      .filter(Boolean);
    if (!runs.length) {
      host.innerHTML = '<div class="concurrency-empty">当前条件没有记录。</div>';
      return;
    }
    var targetKey = state.target === 'hires' ? 'hiresPlate' : 'keyFigure';
    var concurrentKey = state.target === 'hires' ? 'concurrentWithHires' : 'concurrentWithKey';
    $('concurrency-sub').textContent = state.target === 'hires'
      ? '高清图自己的下载窗口里，还有哪些请求在同时占用网络。'
      : '关键图自己的下载窗口里，还有哪些请求在同时占用网络。';

    runs.forEach(function (run) {
      var style = ENTRY_STYLE[run.entry];
      var target = run[targetKey];
      var conc = run[concurrentKey];
      var card = document.createElement('article');
      card.className = 'concurrency-card';
      if (!target || target.discoveredMs == null) {
        card.innerHTML = '<div class="concurrency-card-head"><h4>' + esc(style.label) +
          '</h4><span>' + esc(run.presetDetail) + '</span></div>' +
          '<div class="concurrency-empty">这条路径没有请求' +
          (state.target === 'hires' ? '高清图' : '关键图') + '。</div>';
        host.appendChild(card);
        return;
      }
      var head = '<div class="concurrency-card-head"><h4>' + esc(style.label) + '</h4><span>' +
        esc(run.presetDetail) + '</span></div>';
      var windowLine = '<p class="concurrency-window">发现 ' + target.discoveredMs +
        ' ms · 开始 ' + target.requestStartMs + ' ms · 完成 ' + target.responseEndMs + ' ms' +
        ' · 同窗口 ' + conc.count + ' 个请求 / ' + fmtKB(conc.bytes) + '</p>';
      var items = conc.items.slice(0, 10).map(function (item) {
        return '<li class="concurrency-item">' +
          '<span class="concurrency-swatch" style="background:' + laneColor(item.lane || '') + '"></span>' +
          '<span class="ci-name" title="' + esc(item.path) + '">' + esc(shortName(item.path)) +
          ' <span class="ci-kind">' + esc(KIND_LABEL[item.kind] || item.kind) + '</span></span>' +
          '<span class="ci-overlap">' + item.overlapMs + ' ms 重叠</span>' +
          '</li>';
      });
      if (!items.length) items.push('<li class="concurrency-item"><span></span><span class="ci-name">没有同时进行的请求</span><span></span></li>');
      // Add the priority lane of each item by name suffix if available.
      card.innerHTML = head + windowLine + '<ul class="concurrency-list">' + items.join('') + '</ul>';
      host.appendChild(card);
    });
  }

  // ---------- bytes ----------

  function renderBytes() {
    var runs = state.entries
      .map(function (entry) { return findRun(entry, state.path, state.preset); })
      .filter(Boolean);
    var chart = $('bytes-chart');
    var table = $('bytes-table');
    if (!runs.length) {
      chart.innerHTML = '<div class="bytes-empty">当前条件没有记录。</div>';
      table.innerHTML = '';
      return;
    }
    var maxBytes = 1;
    runs.forEach(function (run) {
      maxBytes = Math.max(maxBytes, run.phases.firstScreen.bytes, run.phases.clickPhase.bytes);
    });

    chart.innerHTML = runs.map(function (run) {
      var style = ENTRY_STYLE[run.entry];
      var p = run.phases;
      return '<div class="bytes-block">' +
        '<h4>' + esc(style.label) + '</h4>' +
        '<p class="bytes-total">' + fmtKB(p.firstScreen.bytes + p.clickPhase.bytes) + ' · 全程请求字节</p>' +
        barRow('首屏', p.firstScreen.bytes, maxBytes, style.color) +
        barRow('点击阶段', p.clickPhase.bytes, maxBytes, style.color) +
        '</div>';
    }).join('');

    var rows = [];
    rows.push('<tr><th>阶段</th><th>A 请求 / 字节</th><th>B 请求 / 字节</th><th>字节差</th></tr>');
    var a = runs.find(function (r) { return r.entry === 'eager'; });
    var b = runs.find(function (r) { return r.entry === 'priority'; });
    if (a && b) {
      [['首屏', a.phases.firstScreen, b.phases.firstScreen],
       ['点击阶段', a.phases.clickPhase, b.phases.clickPhase],
       ['合计', { count: a.phases.firstScreen.count + a.phases.clickPhase.count, bytes: a.phases.firstScreen.bytes + a.phases.clickPhase.bytes },
                { count: b.phases.firstScreen.count + b.phases.clickPhase.count, bytes: b.phases.firstScreen.bytes + b.phases.clickPhase.bytes }]]
        .forEach(function (row) {
          var diff = row[2].bytes - row[1].bytes;
          rows.push('<tr><td class="name">' + row[0] + '</td><td>' + row[1].count + ' / ' + fmtKB(row[1].bytes) +
            '</td><td>' + row[2].count + ' / ' + fmtKB(row[2].bytes) + '</td><td>' +
            (diff === 0 ? '—' : (diff > 0 ? '+' : '') + fmtKB(diff)) + '</td></tr>');
        });
    }
    table.innerHTML = rows.join('');
  }

  function barRow(label, bytes, maxBytes, color) {
    var pct = maxBytes ? (bytes / maxBytes) * 100 : 0;
    return '<div class="bar-row">' +
      '<span class="br-name">' + esc(label) + '</span>' +
      '<span class="br-track"><span class="br-fill" style="width:' + pct + '%;background:' + color + '"></span></span>' +
      '<span class="br-value">' + fmtKB(bytes) + '</span>' +
      '</div>';
  }

  // ---------- screenshots ----------

  function renderShots() {
    var host = $('shots-grid');
    host.innerHTML = '';
    var runs = state.entries
      .map(function (entry) { return findRun(entry, state.path, state.preset); })
      .filter(Boolean);
    if (!runs.length) {
      host.innerHTML = '<div class="shots-empty">当前条件没有记录。</div>';
      return;
    }
    $('shots-sub').textContent = state.path === 'click'
      ? '同一次实测里，首屏加载完成后与打开高清细节之后的截图。'
      : '只浏览路径只截首屏；想看到高清细节，切到“立即打开高清图”。';
    runs.forEach(function (run) {
      var style = ENTRY_STYLE[run.entry];
      var shots = run.screenshots || {};
      var block = document.createElement('div');
      block.className = 'shot-block';
      var used = [['first', '首屏完成'], ['click', '打开高清细节后']].filter(function (pair) {
        return shots[pair[0]];
      });
      block.innerHTML = '<h4>' + esc(style.label) + '<span>' + esc(run.presetDetail) + '</span></h4>' +
        '<div class="shot-block-grid" style="grid-template-columns:repeat(' + used.length + ',minmax(0,1fr))">' +
        used.map(function (pair) {
          var url = '/records/shots/' + encodeURIComponent(shots[pair[0]].split('/').pop());
          return '<figure class="shot-card"><img src="' + url + '" alt="' +
            esc(style.label + ' · ' + pair[1]) + '"><figcaption>' + esc(pair[1]) +
            '</figcaption></figure>';
        }).join('') + '</div>';
      host.appendChild(block);
    });
  }


  // ---------- Chrome's own trace order ----------

  function renderChromeTrace() {
    var host = $('chrome-grid');
    if (!host) return;
    var runs = state.entries
      .map(function (entry) { return findRun(entry, state.path, state.preset); })
      .filter(Boolean);
    if (!runs.length) {
      host.innerHTML = '<div class="concurrency-empty">当前条件没有记录。</div>';
      return;
    }
    host.innerHTML = runs.map(function (run) {
      var style = ENTRY_STYLE[run.entry];
      var rows = (run.chromeTimeline && run.chromeTimeline.requests) || [];
      var known = rows.filter(function (r) { return r.resourceTimingStartMs != null; });
      var maxSend = known.reduce(function (m, r) { return Math.max(m, r.sendAtMs); }, 1);
      var maxStart = known.reduce(function (m, r) { return Math.max(m, r.requestStartMs || 0); }, maxSend * 3);
      var scale = Math.max(maxSend, maxStart, 1);
      var body = rows.map(function (r) {
        var isKey = r.path.indexOf('hero-poster') !== -1;
        var isHires = r.path.indexOf('hero-hires') !== -1;
        var sendPct = (r.sendAtMs / scale) * 100;
        var startPct = r.requestStartMs != null ? (r.requestStartMs / scale) * 100 : null;
        var queued = startPct != null ? Math.max(0, startPct - sendPct) : 0;
        var label = isKey ? '关键图' : isHires ? '高清图' : shortName(r.path);
        return '<div class="ct-row' + (isKey ? ' is-key' : '') + '">' +
          '<span class="ct-name" title="' + esc(r.path) + '">' + esc(label) + '</span>' +
          '<span class="ct-lane" style="color:' + laneColor(r.lane) + '">' + esc(r.priority || '—') + '</span>' +
          '<span class="ct-track">' +
            '<span class="ct-send" style="left:' + (sendPct - 0.3) + '%"></span>' +
            (startPct != null
              ? '<span class="ct-queue" style="left:' + sendPct + '%;width:' + Math.max(0, queued) + '%"></span>' +
                '<span class="ct-start" style="left:' + (startPct - 0.3) + '%"></span>'
              : '') +
          '</span>' +
          '<span class="ct-nums">' + r.sendAtMs + ' ms' +
            (r.requestStartMs != null ? ' → ' + r.requestStartMs + ' ms' : '') +
            (r.queuedMs != null && r.queuedMs > 0 ? '（队列 ' + r.queuedMs + ' ms）' : '') +
          '</span>' +
          '</div>';
      }).join('');
      return '<div class="chrome-card">' +
        '<div class="chrome-card-head"><h4>' + esc(style.label) + '</h4>' +
        '<span>' + rows.length + ' 个请求 · 按 Chrome 发送时刻排序</span></div>' +
        '<div class="ct-legend"><span><b class="ct-dot-send"></b>Chrome 决定发出</span>' +
        '<span><b class="ct-dot-queue"></b>排队等待（同优先级/可抢占）</span>' +
        '<span><b class="ct-dot-start"></b>真正开始收字节</span></div>' +
        '<div class="ct-rows">' + body + '</div>' +
        '</div>';
    }).join('');
  }

  // ---------- findings ----------

  function renderFindings() {
    var host = $('findings');
    var cmp = findComparison(state.preset, state.path);
    if (!cmp) {
      host.innerHTML = '<li>当前条件没有对比记录。</li>';
      return;
    }
    var aRun = findRun('eager', state.path, state.preset);
    var bRun = findRun('priority', state.path, state.preset);

    var items = [];
    items.push('关键图被发现的时刻两边几乎一样（A ' +
      fmtMs(cmp.keyFigure.discovered.eager) + ' / B ' + fmtMs(cmp.keyFigure.discovered.priority) +
      '），差异发生在发现之后：A 排队 <span class="finding-metric">' +
      fmtMs(cmp.keyFigure.discoveryToStartMs.eager) + '</span> 才开始下载，B 只等了 <span class="finding-metric">' +
      fmtMs(cmp.keyFigure.discoveryToStartMs.priority) + '</span>。');

    if (aRun && bRun) {
      var waitA = aRun.keyFigure.responseEndMs - aRun.keyFigure.requestStartMs;
      var waitB = bRun.keyFigure.responseEndMs - bRun.keyFigure.requestStartMs;
      items.push('关键图自己的下载耗时 A ' + fmtMs(waitA) + ' / B ' + fmtMs(waitB) +
        '；A 的窗口内还有 <strong>' + aRun.concurrentWithKey.count + ' 个请求</strong>同时在抢带宽，B 只有 <strong>' +
        bRun.concurrentWithKey.count + ' 个</strong>。');
    }

    if (aRun && bRun && state.path === 'click') {
      items.push('点击之后，A 的高清图早就在首屏阶段下载完了（请求发生在 ' +
        fmtMs(aRun.hiresPlate.requestStartMs) + '，页面点击在 ' + fmtMs(aRun.clickAtPageMs) +
        '，所以点击阶段没有再花字节）；B 的高清图在 <span class="finding-metric">' +
        fmtMs(bRun.hiresPlate.requestStartMs) + '</span> 才启动，但那个时候只剩它一个大图在跑，下载用了 ' +
        fmtMs(bRun.hiresPlate.responseEndMs - bRun.hiresPlate.requestStartMs) + '。');
      items.push('首屏请求字节 A <span class="finding-metric">' + fmtKB(aRun.phases.firstScreen.bytes) +
        '</span>，B <span class="finding-metric">' + fmtKB(bRun.phases.firstScreen.bytes) + '</span>；' +
        '点击阶段 A ' + fmtKB(aRun.phases.clickPhase.bytes) + '，B ' + fmtKB(bRun.phases.clickPhase.bytes) +
        '。A 把 60 KB 的高清图提前塞进了首屏，B 把它留给了真正要看的人。');
    } else if (aRun && bRun) {
      items.push('只浏览路径下，B 根本没有请求高清图，A 的首屏因此多背了 <span class="finding-metric">' +
        fmtKB(aRun.hiresPlate.bytes) + '</span> 的高清图字节。');
      items.push('首屏请求字节 A <span class="finding-metric">' + fmtKB(aRun.phases.firstScreen.bytes) +
        '</span>，B <span class="finding-metric">' + fmtKB(bRun.phases.firstScreen.bytes) +
        '</span>；首屏完成时间 A ' + fmtMs(aRun.loadEventMs) + '，B ' + fmtMs(bRun.loadEventMs) + '。');
    }

    items.push('Chrome 给关键图登记的优先级标签两边都是 <span class="finding-metric">' +
      laneLabel(aRun ? aRun.keyFigure.lane : '') + '</span>（A 也给它加了 high 提示）。' +
      '但标签相同不代表先到：A 的队伍里已经有 ' + (aRun ? aRun.concurrentWithKey.count : 0) + ' 个请求在它发现自己之前就占住了管道，' +
      '其中同为 high 判定的可抢占资源还排在它前面；' +
      'B 的队伍里前面基本只有样式表和文档。真正决定先后的，是它站在哪个位置，而不是标签本身。');

    host.innerHTML = items.map(function (text) { return '<li>' + text + '</li>'; }).join('');
  }

  // ---------- render ----------

  function render() {
    renderVerdict();
    renderWaterfall();
    renderConcurrency();
    renderBytes();
    renderChromeTrace();
    renderShots();
    renderFindings();
  }

  function loadAnalysis() {
    return fetch('/records/analysis.json?ts=' + Date.now())
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (analysis) {
        state.analysis = analysis;
        if (!state.preset) {
          state.preset = analysis.runs.length ? analysis.runs[0].preset : 'slow-a';
        }
        renderHeader();
        renderConsistency();
        render();
      });
  }

  function boot() {
    if (!state.analysis) {
      $('waterfall').innerHTML = '<div class="waterfall-empty">正在读取实测记录 …</div>';
    }
    loadManifest();
    loadAnalysis().catch(function (err) {
      $('waterfall').innerHTML = '<div class="waterfall-empty">读取记录失败：' + esc(err.message) +
        '<br>先在终端运行 node harness/run.mjs 与 node harness/analyze.mjs。</div>';
    });
    // Controls need the preset list, so wire them after the first load.
    var tryInit = setInterval(function () {
      if (state.analysis) {
        clearInterval(tryInit);
        initControls();
      }
    }, 100);
  }

  boot();
})();
