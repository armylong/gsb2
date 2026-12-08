/**
 * 检视核心 chunk（生产产物里输出为 assets/chunk-[内容哈希].js，文件名看不出用途）。
 *
 * 它被检视页主程序在点击后动态注入；加载执行后会：
 *   1) 带来结果面板的样式 inspect-panel-[hash].css（legacy 构建里注入并等待加载完成）；
 *   2) 带来分析数据 /api/wq/analysis、/api/wq/compare。
 *
 * 构建变体由打包期常量决定加载编排：
 *   - legacy   : 先等样式加载完，再请求数据（串联等待）；
 *   - improved : 样式已由 HTML 预链接/预加载，样式与数据并行，核心脚本本身也被 preload。
 */
/* global WQ */

var VARIANT = (typeof __WQ_VARIANT__ !== 'undefined') ? __WQ_VARIANT__ : 'legacy';
var PANEL_CSS_URL = (typeof __WQ_PANEL_CSS_URL__ !== 'undefined') ? __WQ_PANEL_CSS_URL__ : 'assets/inspect-panel.css';
var API_BASE = '/api/wq';

function popName(u) { return String(u).split('/').pop().split('?')[0]; }

function ensurePanelCss() {
  WQ.chain.mark('panel-css:ensure', { variant: VARIANT, url: popName(PANEL_CSS_URL) });

  // improved 产物的 HTML 已经直接链接了面板样式（或 preload），无需再注入等待
  var existing = document.querySelector('link[data-wq-panel-css]');
  if (existing) {
    WQ.chain.mark('panel-css:already-linked');
    return Promise.resolve({ reused: 'document-link' });
  }

  return new Promise(function (resolve, reject) {
    var link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = PANEL_CSS_URL;
    link.dataset.wqPanelCss = '1';

    var done = false;
    var timer = setTimeout(function () {
      if (done) return;
      done = true;
      reject(new Error('panel css load timeout'));
    }, 20000);

    link.onload = function () {
      if (done) return;
      done = true;
      clearTimeout(timer);
      WQ.chain.mark('panel-css:loaded', { url: popName(PANEL_CSS_URL) });
      resolve({ reused: 'injected' });
    };
    link.onerror = function () {
      if (done) return;
      done = true;
      clearTimeout(timer);
      WQ.chain.mark('panel-css:error', { url: popName(PANEL_CSS_URL) });
      reject(new Error('panel css failed: ' + PANEL_CSS_URL));
    };
    document.head.appendChild(link);
  });
}

function fetchJson(url) {
  WQ.chain.mark('data:fetch-start', { url: url.replace(API_BASE, '') });
  return fetch(url, { headers: { Accept: 'application/json' } }).then(function (resp) {
    WQ.chain.mark('data:response', { status: resp.status });
    return resp.json().then(function (body) {
      if (!resp.ok || (body && body.ok === false)) {
        var err = new Error((body && body.error && body.error.message) || ('HTTP ' + resp.status));
        err.status = resp.status;
        err.body = body;
        throw err;
      }
      WQ.chain.mark('data:parsed', { keys: body ? Object.keys(body).slice(0, 6) : [] });
      return body;
    });
  });
}

/* ---------------- 渲染：单样本分析结果 ---------------- */

function gradeToneClass(tone) {
  return tone === 'good' ? 'is-good' : tone === 'warning' ? 'is-warn' : tone === 'critical' ? 'is-critical' : 'is-muted';
}

function renderAnalysis(container, data) {
  var g = WQ.gradeOfTurbidity(data.turbidityNtu);
  var barPct = Math.max(4, Math.min(100, (data.turbidityNtu / 3) * 100));
  var series = data.series || [];
  var maxV = Math.max.apply(null, series.map(function (p) { return p.value; }).concat([1]));

  var bars = series.map(function (p, i) {
    var h = Math.round((p.value / maxV) * 100);
    var tone = p.value > 1 ? 'over' : 'ok';
    return '<div class="wq-bar-col" title="' + p.label + '：' + WQ.fmt(p.value) + ' NTU">' +
      '<span class="wq-bar-val">' + WQ.fmt(p.value, 2) + '</span>' +
      '<span class="wq-bar ' + tone + '" style="height:' + h + '%"></span>' +
      '<span class="wq-bar-x">' + p.label + '</span></div>';
  }).join('');

  container.innerHTML =
    '<div class="wq-result-head">' +
      '<div>' +
        '<div class="wq-result-sample">' + escapeHtml(data.sampleName) +
          ' <code>' + escapeHtml(data.sampleId) + '</code></div>' +
        '<div class="wq-result-sub">' + escapeHtml(data.location || '') + ' · 采集时间 ' + escapeHtml(data.measuredAt || '—') + '</div>' +
      '</div>' +
      '<span class="wq-grade-badge ' + gradeToneClass(g.tone) + '">' + g.label + '</span>' +
    '</div>' +
    '<div class="wq-metric-grid">' +
      '<div class="wq-metric">' +
        '<span class="wq-metric-label">浊度</span>' +
        '<span class="wq-metric-value">' + WQ.fmt(data.turbidityNtu) + '<small>NTU</small></span>' +
      '</div>' +
      '<div class="wq-metric"><span class="wq-metric-label">pH</span><span class="wq-metric-value">' + WQ.fmt(data.ph, 2) + '</span></div>' +
      '<div class="wq-metric"><span class="wq-metric-label">余氯</span><span class="wq-metric-value">' + WQ.fmt(data.residualChlorine, 2) + '<small>mg/L</small></span></div>' +
      '<div class="wq-metric"><span class="wq-metric-label">水温</span><span class="wq-metric-value">' + WQ.fmt(data.temperature, 1) + '<small>℃</small></span></div>' +
    '</div>' +
    '<div class="wq-gauge">' +
      '<div class="wq-gauge-track"><div class="wq-gauge-fill ' + gradeToneClass(g.tone) + '" style="width:' + barPct + '%"></div>' +
      '<span class="wq-gauge-limit" style="left:' + (1 / 3 * 100) + '%"></span></div>' +
      '<div class="wq-gauge-scale"><span>0</span><span>限值 1 NTU</span><span>3 NTU</span></div>' +
    '</div>' +
    '<div class="wq-chart-block">' +
      '<div class="wq-chart-title">近 12 次巡检浊度序列（NTU）</div>' +
      '<div class="wq-bars">' + bars + '</div>' +
    '</div>' +
    '<p class="wq-conclusion ' + gradeToneClass(g.tone) + '">' + escapeHtml(data.conclusion) + '</p>';

  container.dataset.ready = '1';
  WQ.chain.mark('result:rendered', { sample: data.sampleId });
  // 等两帧让浏览器完成布局/绘制，再标记“首个可见结果”
  requestAnimationFrame(function () {
    requestAnimationFrame(function () {
      var t0 = window.__WQ_CLICK_T0__ || 0;
      window.__WQ_TTVR__ = Math.round((performance.now() - t0) * 100) / 100;
      WQ.chain.mark('first-visible-result', { ttvrMs: window.__WQ_TTVR__ });
      document.dispatchEvent(new CustomEvent('wq:first-result', { detail: { ttvrMs: window.__WQ_TTVR__ } }));
    });
  });
}

function renderError(container, err, context) {
  container.dataset.ready = '0';
  container.dataset.error = '1';
  container.innerHTML =
    '<div class="wq-error-card" role="alert">' +
      '<h4><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16.5v.5"/></svg>' +
        '检视失败：' + escapeHtml(context || '分析请求') + '</h4>' +
      '<p>请求未能拿到有效结果（状态 <code>' + (err.status || 'network') + '</code>）。' +
        '资源请求详情面板中对应的数据请求会标红，依赖链仍可展开查看。</p>' +
      '<p style="margin-top:6px;font-family:var(--mono);font-size:12.5px">' + escapeHtml(err.message || String(err)) + '</p>' +
    '</div>';
  WQ.chain.mark('result:error', { message: err.message, status: err.status || null });
  document.dispatchEvent(new CustomEvent('wq:result-error', { detail: { message: err.message } }));
}

function renderCompare(container, data) {
  var rows = (data.pairs || []).map(function (p) {
    var ga = WQ.gradeOfTurbidity(p.a.turbidityNtu);
    var gb = WQ.gradeOfTurbidity(p.b.turbidityNtu);
    return '<tr>' +
      '<td>' + escapeHtml(p.label) + '</td>' +
      '<td class="num">' + WQ.fmt(p.a.turbidityNtu) + ' <span class="wq-grade-dot ' + gradeToneClass(ga.tone) + '"></span></td>' +
      '<td class="num">' + WQ.fmt(p.b.turbidityNtu) + ' <span class="wq-grade-dot ' + gradeToneClass(gb.tone) + '"></span></td>' +
      '<td class="num">' + (p.delta >= 0 ? '+' : '') + WQ.fmt(p.delta) + '</td>' +
      '<td>' + escapeHtml(p.verdict) + '</td>' +
    '</tr>';
  }).join('');
  container.innerHTML =
    '<div class="wq-table-wrap"><table class="wq-table"><thead><tr>' +
      '<th>比对项</th><th>' + escapeHtml(data.aName) + '</th><th>' + escapeHtml(data.bName) + '</th><th>差值</th><th>结论</th>' +
    '</tr></thead><tbody>' + rows + '</tbody></table></div>' +
    '<p class="wq-note">' + escapeHtml(data.note || '') + '</p>';
  container.dataset.ready = '1';
  WQ.chain.mark('compare:rendered');
  requestAnimationFrame(function () {
    requestAnimationFrame(function () {
      WQ.chain.mark('compare:first-visible');
      document.dispatchEvent(new CustomEvent('wq:compare-result'));
    });
  });
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

/* ---------------- 对外入口（供 inspect-app 调用） ---------------- */

function runAnalysis(opts) {
  var sampleId = opts.sampleId || 'qinghe-01';
  var indicator = opts.indicator || 'turbidity';
  var panel = document.getElementById('result-panel');
  panel.dataset.error = '0';

  var cssReady = ensurePanelCss();
  var dataUrl = API_BASE + '/analysis?sample=' + encodeURIComponent(sampleId) +
    '&indicator=' + encodeURIComponent(indicator) + '&variant=' + VARIANT;

  // legacy：样式先注入并等待 load，之后才发起数据请求 —— 严格串联；
  // improved：HTML 已预链接样式，样式就绪与数据请求并行。
  var flow;
  if (VARIANT === 'improved') {
    var dataReadyParallel = fetchJson(dataUrl);
    flow = Promise.all([cssReady.catch(function (e) { WQ.chain.mark('panel-css:swallow', { m: e.message }); }), dataReadyParallel]);
  } else {
    flow = cssReady.then(function () { return fetchJson(dataUrl); });
  }

  return flow.then(function (results) {
    var data = VARIANT === 'improved' ? results[1] : results;
    renderAnalysis(panel, data);
    return data;
  }).catch(function (err) {
    renderError(panel, err, '采样点 ' + sampleId + ' 的分析数据');
    throw err;
  });
}

function runCompare(opts) {
  var a = (opts && opts.a) || 'qinghe-01';
  var b = (opts && opts.b) || 'reservoir-02';
  var panel = document.getElementById('compare-panel');
  document.getElementById('compare-card').hidden = false;

  var cssReady = ensurePanelCss();
  var url = API_BASE + '/compare?a=' + encodeURIComponent(a) + '&b=' + encodeURIComponent(b) + '&variant=' + VARIANT;

  var flow;
  if (VARIANT === 'improved') {
    flow = Promise.all([cssReady.catch(function () {}), fetchJson(url)]);
  } else {
    flow = cssReady.then(function () { return fetchJson(url); });
  }

  return flow.then(function (results) {
    var data = VARIANT === 'improved' ? results[1] : results;
    renderCompare(panel, data);
    return data;
  }).catch(function (err) {
    panel.innerHTML = '<div class="wq-error-card" role="alert"><h4>比对数据获取失败</h4><p>' +
      escapeHtml(err.message || String(err)) + '</p></div>';
    panel.dataset.ready = '0';
    throw err;
  });
}

window.WQInspectCore = {
  version: '1.0.0',
  variant: VARIANT,
  runAnalysis: runAnalysis,
  runCompare: runCompare
};

WQ.chain.mark('core:executed', { variant: VARIANT, file: popName(PANEL_CSS_URL).replace(/inspect-panel/, 'chunk') });
