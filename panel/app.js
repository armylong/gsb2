/*
 * 资源请求详情面板前端（无构建、无依赖）。
 * 数据源：
 *   - 快照：/api/trace/legacy|improved（tools/repro.mjs 用真实 Chrome CDP 采集生成）
 *   - 实时：/api/cdp/stream（SSE，server/cdp-bridge.mjs 转发本机 Chrome 的 CDP 事件）
 * 四个视图共用同一套归一化模型，两版构建操作完全一致。
 */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const qs = new URLSearchParams(location.search);
  const STATE = {
    traces: { legacy: null, improved: null },
    traceError: { legacy: null, improved: null },
    build: qs.get('build') === 'improved' ? 'improved' : 'legacy',
    source: qs.get('mode') === 'live' ? 'live' : 'snapshot',
    view: 'tree',
    stepFilter: 'all',
    selectedId: null,
    live: { legacy: newLiveModel('legacy'), improved: newLiveModel('improved') },
    es: null,
    liveConnected: { legacy: false, improved: false },
    pendingTick: null
  };

  function newLiveModel(build) {
    return {
      live: true, build, buildLabel: '实时 · ' + build,
      capturedAt: new Date().toISOString(),
      chrome: null, server: null, manifest: null,
      steps: [{ id: 'live', label: '实时采集（在真实 Chrome 中点击页面）', kind: 'action', anchorKind: 'click', anchorPerfMs: 0, chain: [] }],
      requests: [], edges: [], analysis: null, entryRefs: [], summary: null
    };
  }

  /* ---------------- 元数据 / 颜色 / 状态 ---------------- */

  const ROLE_META = {
    coreChunk: { label: '延迟检视核心 chunk', hex: '#3987e5', kind: 'script' },
    inspectAppJs: { label: '检视页主程序', hex: '#3987e5', kind: 'script' },
    wqCommonJs: { label: '公共脚本 · 说明页/检视页共用', hex: '#3987e5', kind: 'script' },
    siteCss: { label: '站点公共样式', hex: '#d95926', kind: 'style' },
    panelCss: { label: '检视面板样式 · 延迟核心带来', hex: '#d95926', kind: 'style' },
    analysisApi: { label: '单样本分析数据', hex: '#199e70', kind: 'data' },
    compareApi: { label: '高级比对数据', hex: '#199e70', kind: 'data' }
  };

  const GLYPH = {
    script: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m8 6-6 6 6 6M16 6l6 6-6 6"/></svg>',
    style: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="13.5" cy="6.5" r="2.5"/><circle cx="17.5" cy="10.5" r="2.5"/><circle cx="8.5" cy="7.5" r="2.5"/><circle cx="6.5" cy="12.5" r="2.5"/><path d="M12 22a10 10 0 1 1 10-10c0 2-1.5 3-3 3h-2a2 2 0 0 0-1.5 3.3c.4.6.5 1 .5 1.7a2 2 0 0 1-4 2Z"/></svg>',
    data: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/></svg>',
    doc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/></svg>',
    other: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/></svg>'
  };

  function roleMeta(o) {
    if (o.role && ROLE_META[o.role]) return ROLE_META[o.role];
    const rt = o.resourceType || '';
    if (rt === 'Script') return { label: '脚本', hex: '#3987e5', kind: 'script' };
    if (rt === 'Stylesheet') return { label: '样式', hex: '#d95926', kind: 'style' };
    if (rt === 'XHR' || rt === 'Fetch') return { label: '数据请求', hex: '#199e70', kind: 'data' };
    if (rt === 'Document') return { label: '文档', hex: '#898781', kind: 'doc' };
    return { label: rt || '资源', hex: '#6b7280', kind: 'other' };
  }
  const glyph = (kind) => GLYPH[kind] || GLYPH.other;
  const typeGlyph = (o) => { const m = roleMeta(o); return `<span class="type-glyph tg-${m.kind}">${glyph(m.kind)}</span>`; };

  const isCached = (o) => !!(o.cache || o.cacheInferred);
  const cacheLabel = (o) => {
    if (o.cache && o.cache.source === 'cdp-request-served-from-cache') return 'CDP 缓存事件';
    if (o.cache) return '缓存';
    if (o.cacheInferred) return 'transferSize=0';
    return '';
  };

  function stateBadge(o, live) {
    if (live && (o.state === 'pending' || o._pending)) {
      return '<span class="badge pending"><span class="bi"></span>等待中</span>';
    }
    if (o.state === 'failed') return '<span class="badge failed"><span class="bi"></span>网络失败</span>';
    const st = o.response ? o.response.status : o.status;
    if (o.state === 'http-error' || (st && st >= 400)) {
      return `<span class="badge http-error"><span class="bi"></span>HTTP ${st}</span>`;
    }
    if (isCached(o)) return `<span class="badge cache"><span class="bi"></span>缓存</span>`;
    return `<span class="badge done"><span class="bi"></span>${st ? '完成 ' + st : '完成'}</span>`;
  }

  const fmtMs = (v) => (v == null || Number.isNaN(v) ? '—' : Math.round(v) + 'ms');
  const fmtSec = (v) => (v == null ? '—' : (v / 1000).toFixed(2) + 's');
  function fmtBytes(n) {
    if (n == null) return '—';
    if (n < 1024) return n + 'B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + 'KB';
    return (n / 1024 / 1024).toFixed(2) + 'MB';
  }
  const fmtTime = (iso) => { try { return new Date(iso).toLocaleString('zh-CN', { hour12: false }); } catch { return iso; } };

  function activeModel() {
    return STATE.source === 'live' ? STATE.live[STATE.build] : STATE.traces[STATE.build];
  }
  function activeTrace() { return STATE.traces[STATE.build]; }

  function liveSummary(model) {
    const reqs = model.requests;
    let network = 0, cache = 0, errors = 0, bytes = 0, pending = 0;
    for (const o of reqs) {
      if (o._pending || o.state === 'pending') pending++;
      if (o.state === 'failed' || o.state === 'http-error' || (o.status && o.status >= 400)) errors++;
      if (isCached(o)) cache++;
      else { network++; if (o.rt && o.rt.transferSize > 0) bytes += o.rt.transferSize; else if (o.durationMs != null && o.status) bytes += 0; }
    }
    return { total: reqs.length, network, cache, errors, bytesNetwork: bytes, pending, ttvrMs: null, criticalBusyMs: null, byState: {} };
  }

  /* ---------------- 数据加载 ---------------- */

  async function loadTraces() {
    const btn = $('#btn-reload');
    btn.classList.add('spinning');
    for (const build of ['legacy', 'improved']) {
      try {
        const r = await fetch(`/api/trace/${build}?t=${Date.now()}`);
        if (!r.ok) {
          const j = await r.json().catch(() => ({}));
          STATE.traceError[build] = j.error?.message || ('HTTP ' + r.status);
          STATE.traces[build] = null;
        } else {
          STATE.traces[build] = await r.json();
          STATE.traceError[build] = null;
        }
      } catch (e) {
        STATE.traceError[build] = e.message;
        STATE.traces[build] = null;
      }
    }
    btn.classList.remove('spinning');
    render();
  }

  /* ---------------- 实时 SSE ---------------- */

  function connectLive() {
    if (STATE.es) return;
    const es = new EventSource('/api/cdp/stream');
    STATE.es = es;
    es.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      handleLiveMessage(msg);
    };
    es.onerror = () => {
      $('#status-text').textContent = '实时连接断开，浏览器会自动重连（请确认 npm run live 的 Chrome 在运行）';
    };
  }

  function handleLiveMessage(msg) {
    if (msg.type === 'attached') {
      STATE.liveConnected[msg.build] = true;
      const m = STATE.live[msg.build];
      if (msg.url) m.chrome = { url: msg.url };
      setStatus(`已挂载真实 Chrome 目标（${msg.build}）：${msg.url}`);
      if (STATE.source === 'live' && STATE.build === msg.build) render();
      return;
    }
    if (msg.type === 'cdp-status') {
      setStatus(msg.available ? `CDP 可用，发现 ${msg.pageCount} 个页面目标` : '未发现 Chrome CDP：请运行 npm run live');
      return;
    }
    if (msg.type === 'hello') { setStatus(msg.message || '实时桥接已连接'); return; }
    if (msg.type === 'occ' && msg.build && STATE.live[msg.build]) {
      const m = STATE.live[msg.build];
      const occ = msg.occ;
      occ._pending = occ.state === 'pending';
      occ._localWall = Date.now();
      // 实时通道带来的是未映射的原始栈帧，归一化成抽屉/入口视图可渲染的结构
      if (!occ.initiatorMapped && Array.isArray(occ.initiatorFrames)) {
        occ.initiatorMapped = occ.initiatorFrames.map((f) => ({
          functionName: f.functionName, genUrl: f.url, genLine: f.line, genColumn: f.column,
          sourceRel: null, sourceAbs: null, line: null, column: null, mappedName: null
        }));
      }
      const idx = m.requests.findIndex((o) => o.id === occ.id);
      if (idx >= 0) m.requests[idx] = { ...m.requests[idx], ...occ };
      else m.requests.push(occ);
      m.summary = liveSummary(m);
      if (STATE.source === 'live' && STATE.build === msg.build) render();
    }
  }

  function setStatus(t) { const el = $('#status-text'); if (el) el.textContent = t; }

  /* ---------------- 渲染总入口 ---------------- */

  function render() {
    syncControls();
    renderMeta();
    renderFilterBar();
    renderStats();
    renderView();
    renderDrawer();
  }

  function syncControls() {
    $$('.seg-btn[data-build]').forEach((b) => b.classList.toggle('is-active', b.dataset.build === STATE.build));
    $$('.seg-source .seg-btn').forEach((b) => b.classList.toggle('is-active', b.dataset.source === STATE.source));
    $$('.tab').forEach((t) => t.classList.toggle('is-active', t.dataset.view === STATE.view));
    $('#live-dot').classList.toggle('live', STATE.source === 'live' || Object.values(STATE.liveConnected).some(Boolean));
  }

  function renderMeta() {
    const el = $('#meta-info');
    if (STATE.source === 'live') {
      const m = STATE.live[STATE.build];
      el.innerHTML = `实时模式 · <b>${esc(STATE.build)}</b> · 已记录 <b>${m.requests.length}</b> 个请求 · 数据来自本机 Chrome CDP 事件流`;
      return;
    }
    const t = STATE.traces[STATE.build];
    if (!t) {
      el.innerHTML = `<span style="color:var(--warn)">${esc(STATE.traceError[STATE.build] || 'trace 未加载')}</span>`;
      return;
    }
    const ch = t.chrome || {};
    const srv = t.server || {};
    el.innerHTML =
      `构建 <b>${esc(t.buildLabel || t.build)}</b> · 采集 ${esc(fmtTime(t.capturedAt))}` +
      (ch.version ? ` · Chrome <b>${esc(ch.version)}</b>` : '') +
      (srv.delayScale != null ? ` · 慢请求延迟缩放 ×${srv.delayScale}` : '');
  }

  function renderFilterBar() {
    const bar = $('#filter-bar');
    const model = activeModel();
    if (!model || model.live) { bar.innerHTML = ''; return; }
    const counts = new Map();
    for (const o of model.requests) counts.set(o.stepId, (counts.get(o.stepId) || 0) + 1);
    let html = `<button class="filter-chip ${STATE.stepFilter === 'all' ? 'is-active' : ''}" data-step="all">全部步骤 <span class="fc-count">${model.requests.length}</span></button>`;
    for (const s of model.steps) {
      const n = counts.get(s.id) || 0;
      const dot = s.id === 'analyze' ? 'var(--c-style)' : s.id === 'failure' ? 'var(--critical)' : 'var(--muted)';
      html += `<button class="filter-chip ${STATE.stepFilter === s.id ? 'is-active' : ''}" data-step="${esc(s.id)}">
        <span class="fc-dot" style="background:${dot}"></span>${esc(s.label)} <span class="fc-count">${n}</span></button>`;
    }
    bar.innerHTML = html;
  }

  function renderStats() {
    const wrap = $('#stats');
    const model = activeModel();
    if (!model) { wrap.innerHTML = ''; return; }
    const sum = model.summary || (model.live ? liveSummary(model) : null) || {};
    const ana = model.analysis;
    const ttvr = ana ? ana.ttvrMs : sum.ttvrMs;
    const busy = ana ? ana.chainBusyMs : sum.criticalBusyMs;
    wrap.innerHTML = [
      statTile('请求总数', sum.total ?? model.requests.length, 'CDP 全量事件'),
      statTile('本次实际网络', sum.network ?? 0, 'transferSize>0 / 非缓存事件', ''),
      statTile('缓存命中', sum.cache ?? 0, '跨页/重开引用', 'cache'),
      statTile('失败 / HTTP 错误', sum.errors ?? 0, '含 500 故障样本', 'bad'),
      statTile('点击→首个可见', ttvr == null ? '实时…' : fmtSec(ttvr), ana ? (ana.serialPattern === 'serial-chain' ? '三段串行链' : '预加载+并行') : '等待采集', 'accent-chain', ttvr == null ? '' : '<small>ms</small>'),
      statTile('关键链耗时', busy == null ? '—' : fmtMs(busy), ana ? (ana.path || []).map((p) => p.name).join(' → ') : '关键路径分析', 'accent-chain')
    ].join('');
  }
  function statTile(label, value, sub, cls = '', unit = '') {
    return `<div class="stat ${cls}"><span class="s-label">${label}</span><span class="s-value">${value}${unit || ''}</span><span class="s-sub" title="${esc(sub)}">${esc(sub)}</span></div>`;
  }

  /* ---------------- 视图：依赖顺序树 ---------------- */

  function renderTree(model) {
    if (model.live) return renderLiveTree(model);
    if (!model) return emptyTrace();
    const steps = STATE.stepFilter === 'all' ? model.steps : model.steps.filter((s) => s.id === STATE.stepFilter);
    let html = '<div class="panel-card"><div class="card-head"><h2>浏览器实际触发的依赖顺序</h2>' +
      '<span class="card-hint">连线来自 CDP initiator 调用栈（已用 sourcemap 映射回源码）；点击节点看触发栈与时序</span></div><div class="card-body">';
    for (const step of steps) html += renderStepTree(model, step);
    html += '</div></div>';
    return html;
  }

  function renderStepTree(model, step) {
    const reqs = model.requests.filter((o) => o.stepId === step.id);
    const ids = new Set(reqs.map((o) => o.id));
    const byId = new Map(model.requests.map((o) => [o.id, o]));
    const childMap = new Map();
    const external = [];
    for (const e of model.edges) {
      if (!ids.has(e.to)) continue;
      if (ids.has(e.from)) {
        if (!childMap.has(e.from)) childMap.set(e.from, []);
        childMap.get(e.from).push(e.to);
      } else {
        external.push(e);
      }
    }
    for (const arr of childMap.values()) arr.sort((a, b) => (byId.get(a).timeline?.startRelMs ?? 0) - (byId.get(b).timeline?.startRelMs ?? 0));
    const parentInStep = new Set();
    for (const [, kids] of childMap) kids.forEach((k) => parentInStep.add(k));
    const roots = reqs.filter((o) => !parentInStep.has(o.id))
      .sort((a, b) => (a.timeline?.startRelMs ?? 0) - (b.timeline?.startRelMs ?? 0));

    const resultBadge = step.result
      ? (step.result.status === 'ok'
        ? `<span class="badge done"><span class="bi"></span>${step.id === 'analyze' || step.id === 'reopen-analyze' ? '首屏 ' + fmtMs(step.result.ttvrMs) : '完成'}</span>`
        : `<span class="badge http-error"><span class="bi"></span>失败已复现</span>`)
      : `<span class="badge role">${step.kind === 'navigation' ? '导航' : '交互'}</span>`;

    let html = `<section class="step-block">
      <div class="step-head">
        <span class="step-title">${esc(step.label)}</span>
        <span class="step-meta">${reqs.length} 请求${step.anchorKind === 'click' ? ' · 轴原点=点击 t0' : ' · 轴原点=导航开始'}</span>
        <span class="step-result">${resultBadge}</span>
      </div>`;

    for (const e of external) {
      const p = byId.get(e.from);
      const pStep = p && model.steps.find((s) => s.id === p.stepId);
      html += `<div class="external-parent">跨步骤触发：<button data-select-id="${esc(e.from)}">${esc(p ? p.name : e.from)}</button>` +
        (pStep ? `（来自「${esc(pStep.label)}」）` : '') + ` 的 ${esc(e.kind)} 调用链 → 本步骤请求</div>`;
    }

    html += '<ul class="tree">';
    const renderNode = (o, depth) => {
      const kids = (childMap.get(o.id) || []).map((id) => byId.get(id)).filter(Boolean);
      let h = `<li>${reqRow(o, model)}`;
      if (kids.length) {
        h += '<ul>';
        for (const k of kids) h += renderNode(k, depth + 1);
        h += '</ul>';
      }
      return h + '</li>';
    };
    for (const r of roots) html += renderNode(r, 0);
    html += '</ul></section>';
    return html;
  }

  function reqRow(o, model) {
    const m = roleMeta(o);
    const selected = STATE.selectedId === o.id ? 'is-selected' : '';
    const critical = model.analysis && (model.analysis.path || []).some((n) => n.requestId === o.id) ? 'is-critical' : '';
    const errCls = (o.state === 'failed' || o.state === 'http-error') ? 'is-error' : '';
    const dur = o.timeline?.durMs ?? o.durationMs;
    const st = o.response ? o.response.status : o.status;
    return `<button class="req-row ${selected} ${critical} ${errCls}" data-select-id="${esc(o.id)}" data-tip-id="${esc(o.id)}">
      ${typeGlyph(o)}
      <span class="req-main">
        <span class="req-name-line">
          <span class="req-name">${esc(o.name)}</span>
          <span class="badge role" style="color:${m.hex};border-color:${m.hex}55;background:${m.hex}14">${esc(m.label)}</span>
        </span>
        <span class="req-sub">${esc(o.url.replace(/^https?:\/\/[^/]+/, ''))}</span>
      </span>
      <span class="req-right">
        ${stateBadge(o, model.live)}
        <span class="req-status-code">${st ? esc(st) : '—'}</span>
        <span class="req-time">${fmtMs(dur)}</span>
      </span>
    </button>`;
  }

  function renderLiveTree(model) {
    const reqs = model.requests.slice().sort((a, b) => (a._localWall || 0) - (b._localWall || 0));
    let html = `<div class="panel-card"><div class="card-head"><h2>实时请求流</h2>
      <span class="card-hint">在 Chrome 里点击页面按钮，这里会实时出现等待中的请求；失败标红、缓存有标记</span></div><div class="card-body"><ul class="tree">`;
    for (const o of reqs) html += `<li>${reqRow(o, model)}</li>`;
    html += '</ul>';
    if (!reqs.length) {
      html += `<div class="empty-state" style="padding:36px 20px"><h3>还没有收到请求</h3>
        <p>请运行 <code>npm run live</code> 启动带调试端口的真实 Chrome（会自动打开面板与两版检视页），<br>
        或在已打开的检视页里点击「开始检视」。也可以先切回「快照 Trace」查看已采集结果。</p></div>`;
    }
    html += '</div></div>';
    return html;
  }

  /* ---------------- 视图：瀑布时间线 ---------------- */

  function renderWaterfall(model) {
    if (model.live) return renderLiveWaterfall(model);
    if (!model) return emptyTrace();
    const steps = STATE.stepFilter === 'all' ? model.steps : model.steps.filter((s) => s.id === STATE.stepFilter);
    let html = '';
    for (const step of steps) html += renderStepWaterfall(model, step);
    return html || '<div class="empty-state">该步骤没有请求</div>';
  }

  function wfScale(step, reqs) {
    let maxEnd = 1000;
    for (const o of reqs) {
      const t = o.timeline;
      if (t && t.endRelMs != null) maxEnd = Math.max(maxEnd, t.endRelMs);
    }
    return maxEnd * 1.08;
  }

  function renderStepWaterfall(model, step) {
    const reqs = model.requests.filter((o) => o.stepId === step.id)
      .sort((a, b) => (a.timeline?.startRelMs ?? 0) - (b.timeline?.startRelMs ?? 0));
    if (!reqs.length) return '';
    const max = wfScale(step, reqs);
    const pathIds = new Set((model.analysis?.path || []).map((n) => n.requestId));
    const pathNodes = (model.analysis?.path || []).filter((n) => {
      const o = model.requests.find((x) => x.id === n.requestId);
      return o && o.stepId === step.id;
    });
    let band = '';
    if (pathNodes.length >= 2 && step.id === 'analyze') {
      const starts = pathNodes.map((n) => n.interval.start), ends = pathNodes.map((n) => n.interval.end);
      const l = Math.min(...starts) / max * 100, r = Math.max(...ends) / max * 100;
      band = `<div class="wf-path-band" style="left:${l}%;width:${Math.max(2, r - l)}%">
        <span class="wf-path-label">关键串行链 · 合计 ${fmtMs(model.analysis.chainBusyMs)}</span></div>`;
    }
    const ticks = [0, .25, .5, .75, 1].map((f) =>
      `<span class="wf-tick" style="left:${f * 100}%">${(max * f / 1000).toFixed(1)}s</span>`).join('');

    let rows = '';
    for (const o of reqs) {
      const m = roleMeta(o);
      const t = o.timeline || {};
      const start = t.startRelMs ?? 0;
      const dur = t.durMs ?? o.durationMs ?? 0;
      const leftPct = Math.max(0, start / max * 100);
      const widthPct = Math.max(0.8, dur / max * 100);
      const cached = isCached(o);
      const errCls = (o.state === 'failed' || o.state === 'http-error') ? 'is-error' : '';
      const pathCls = pathIds.has(o.id) ? 'is-path' : '';
      const rowPathCls = pathIds.has(o.id) ? 'is-path-row' : '';
      // 等待段（TTFB）占比：RT requestStart -> responseStart
      let waitSeg = '';
      if (o.rt && o.rt.duration > 0 && o.rt.responseStart != null && o.rt.requestStart != null) {
        const w = Math.max(0, (o.rt.responseStart - o.rt.requestStart) / o.rt.duration * 100);
        if (w > 2) waitSeg = `<span class="wf-seg-wait" style="width:${Math.min(100, w)}%"></span>`;
      }
      rows += `<div class="wf-row ${STATE.selectedId === o.id ? 'is-selected' : ''} ${rowPathCls}" data-select-id="${esc(o.id)}" data-tip-id="${esc(o.id)}">
        <span class="wf-label">${typeGlyph(o)}<span class="wf-role-dot" style="background:${m.hex}"></span><span class="wf-name">${esc(o.name)}</span></span>
        <span class="wf-track" style="--bar-color:${m.hex}">
          ${band && o === reqs[0] ? band : ''}
          <span class="wf-bar ${cached ? 'is-cache' : ''} ${errCls} ${pathCls}" style="left:${leftPct}%;width:${widthPct}%">
            ${waitSeg}
            <span class="wf-dur">${fmtMs(dur)}${cached ? ' · 缓存' : ''}</span>
          </span>
        </span>
      </div>`;
    }
    return `<div class="wf-block panel-card" style="padding:14px 4px 10px">
      <div class="step-head" style="padding:0 14px 8px"><span class="step-title">${esc(step.label)}</span>
        <span class="step-meta">${step.anchorKind === 'click' ? '相对点击 t0' : '相对导航开始'} · 时间轴 0–${(max / 1000).toFixed(1)}s</span></div>
      <div class="wf-axis"><span></span><span class="wf-axis-track">${ticks}</span></div>
      ${rows}
    </div>`;
  }

  function renderLiveWaterfall(model) {
    const reqs = model.requests.slice();
    const now = Date.now();
    let anchor = null;
    for (const o of reqs) { if (o.startCdpTs != null) { anchor = anchor == null ? o.startCdpTs : Math.min(anchor, o.startCdpTs); } }
    if (anchor == null) anchor = 0;
    const rowsData = reqs.map((o) => {
      const startMs = o.startCdpTs != null ? (o.startCdpTs - anchor) * 1000 : 0;
      let dur = o.durationMs;
      const pending = o.state === 'pending' || o._pending;
      if (pending && o._localWall) dur = now - o._localWall + (o.durationMs || 0);
      return { o, startMs, dur: Math.max(0, dur || 0), pending };
    });
    const max = Math.max(1500, ...rowsData.map((r) => r.startMs + r.dur)) * 1.08;
    let rows = '';
    for (const r of rowsData) {
      const o = r.o, m = roleMeta(o);
      const left = Math.max(0, r.startMs / max * 100);
      const width = Math.max(1.2, r.dur / max * 100);
      const cls = r.pending ? 'is-pending' : (o.state === 'failed' || o.state === 'http-error' ? 'is-error' : isCached(o) ? 'is-cache' : '');
      rows += `<div class="wf-row ${STATE.selectedId === o.id ? 'is-selected' : ''}" data-select-id="${esc(o.id)}" data-tip-id="${esc(o.id)}">
        <span class="wf-label">${typeGlyph(o)}<span class="wf-role-dot" style="background:${m.hex}"></span><span class="wf-name">${esc(o.name)}</span></span>
        <span class="wf-track" style="--bar-color:${m.hex}">
          <span class="wf-bar ${cls}" style="left:${left}%;width:${width}%">
            <span class="wf-dur">${r.pending ? '等待中 ' + fmtMs(r.dur) : fmtMs(r.dur)}${isCached(o) && !r.pending ? ' · 缓存' : ''}</span>
          </span>
        </span>
      </div>`;
    }
    return `<div class="panel-card"><div class="card-head"><h2>实时瀑布</h2><span class="card-hint">等待中的请求显示流动条纹并实时计时</span></div>
      <div class="card-body">
        <div class="wf-axis"><span></span><span class="wf-axis-track">${[0,.25,.5,.75,1].map((f)=>`<span class="wf-tick" style="left:${f*100}%">${(max*f/1000).toFixed(1)}s</span>`).join('')}</span></div>
        ${rows || '<div class="empty-state">暂无请求</div>'}
      </div></div>`;
  }

  /* ---------------- 视图：多入口回查 ---------------- */

  function renderEntries(model) {
    if (model.live) return renderLiveEntries(model);
    if (!model) return emptyTrace();
    // 按去 query 的 URL 分组脚本
    const groups = new Map();
    for (const o of model.requests) {
      if (o.resourceType !== 'Script' && !(o.role && ROLE_META[o.role] && ROLE_META[o.role].kind === 'script')) continue;
      const key = o.url.split('?')[0];
      if (!groups.has(key)) groups.set(key, { key, occs: [] });
      groups.get(key).occs.push(o);
    }
    const starOrder = { coreChunk: 0, wqCommonJs: 1, inspectAppJs: 2 };
    const groupArr = [...groups.values()].map((g) => ({
      ...g,
      role: g.occs[0].role,
      star: starOrder[g.occs[0].role] != null ? starOrder[g.occs[0].role] : 9
    })).sort((a, b) => a.star - b.star || a.key.localeCompare(b.key));

    let html = `<div class="banner info" style="margin-bottom:14px">
      <span class="banner-ico">${glyph('doc')}</span>
      <div>同一个脚本在多处被引用时，这里按 <b>URL 归组</b>列出每一次浏览器实际请求：关联到哪个步骤/入口、CDP 触发栈定位到哪段源码、本次是<b>真实网络</b>还是<b>取缓存</b>。
      同文档内重复注入同一经典脚本会被浏览器脚本缓存整体复用（不产生新请求），这类代码入口在组末以虚线引用条列出。</div></div>`;

    for (const g of groupArr) html += renderEntryGroup(model, g);

    // 代码打点中的引用入口（含同页复用）
    html += renderEntryRefs(model);
    return html;
  }

  function renderEntryGroup(model, g) {
    const meta = roleMeta(g.occs[0]);
    const name = g.occs[0].name;
    const net = g.occs.filter((o) => !isCached(o)).length;
    const cache = g.occs.filter(isCached).length;
    const errs = g.occs.filter((o) => o.state === 'failed' || o.state === 'http-error').length;
    const isStar = g.occs[0].role === 'coreChunk' || g.occs[0].role === 'wqCommonJs';
    let items = '';
    for (const o of g.occs) {
      const step = model.steps.find((s) => s.id === o.stepId);
      const frame = bestSourceFrame(o);
      const cached = isCached(o);
      const bytes = o.rt ? o.rt.transferSize : (o.finished ? o.finished.encodedDataLength : null);
      const isErr = o.state === 'failed' || o.state === 'http-error' || (o.status && o.status >= 400);
      let triggerText;
      if (frame) {
        triggerText = `触发栈顶映射：<code>${esc(frame.sourceRel || frame.genUrl)}</code>${frame.line ? ':' + frame.line : ''}${frame.fn && frame.fn !== '(anonymous)' ? ' · ' + esc(frame.fn) : ''}`;
      } else if (o.initiator?.type === 'parser') {
        const docName = o.initiator.url ? o.initiator.url.split('/').pop().split('?')[0] : '文档';
        triggerText = `HTML 解析器随 <code>${esc(docName)}</code> 插入（无 JS 调用栈）`;
      } else {
        triggerText = esc(o.initiator?.type || '触发关系未知');
      }
      items += `<div class="entry-item ${STATE.selectedId === o.id ? 'is-selected' : ''}" data-select-id="${esc(o.id)}" data-tip-id="${esc(o.id)}">
        <span class="ei-step"><b>${esc(step ? step.label : o.stepId || '未分组')}</b>${esc(o.method)} · ${esc(o.resourceType)}</span>
        <span class="ei-trigger">${triggerText}</span>
        <span class="ei-right">
          ${cached ? '<span class="badge cache"><span class="bi"></span>取缓存</span>' : '<span class="badge done"><span class="bi"></span>实际请求</span>'}
          ${isErr ? `<span class="badge http-error"><span class="bi"></span>${o.response?.status || o.status || '失败'}</span>` : `<span class="req-status-code">${o.response?.status || o.status || '200'}</span>`}
          <span class="req-time">${fmtMs(o.timeline?.durMs ?? o.durationMs)}</span>
          <span class="req-status-code">${fmtBytes(bytes)}</span>
        </span>
      </div>`;
    }
    return `<section class="entry-group ${isStar ? 'star' : ''}">
      <div class="entry-group-head">
        ${typeGlyph(g.occs[0])}
        <div style="min-width:0">
          <div class="eg-name">${esc(name)}</div>
          <div class="eg-role">${esc(meta.label)} · <span style="font-family:var(--mono)">${esc(g.key.replace(/^https?:\/\/[^/]+/, ''))}</span></div>
        </div>
        <div class="eg-split">
          <span class="eg-count net">实际请求 ×${net}</span>
          <span class="eg-count cache">缓存 ×${cache}</span>
          ${errs ? `<span class="eg-count err">失败 ×${errs}</span>` : ''}
        </div>
      </div>
      <div class="entry-list">${items}</div>
    </section>`;
  }

  function bestSourceFrame(o) {
    const frames = o.initiatorMapped || [];
    const src = frames.find((f) => f.sourceRel && f.sourceRel.startsWith('src/site'));
    return src || frames[0] || null;
  }

  function renderEntryRefs(model) {
    const refs = model.entryRefs || [];
    if (!refs.length) return '';
    const byEntry = new Map();
    for (const r of refs) {
      if (!byEntry.has(r.entry)) byEntry.set(r.entry, []);
      byEntry.get(r.entry).push(r);
    }
    let items = '';
    for (const [entry, list] of byEntry) {
      const file = list[0].file;
      const label = entry === 'analyze-primary' ? '「开始检视」主入口（inspect-app → core-client → loader）'
        : entry === 'compare-secondary' ? '「高级比对」第二入口（另一段代码调用同一 loader）'
        : entry;
      items += `<div class="ei-chainref"><span class="ref-ico">${glyph('script')}</span>
        <div>代码引用入口 <b style="color:var(--ink)">${esc(label)}</b><br>
        引用脚本 <code>${esc(file)}</code> · 注入调用 ${list.length} 次 · 页面链路打点 t≈${list.map((r) => Math.round(r.t)).join(' / ')}ms
        ${entry === 'compare-secondary' ? '· 同文档重复注入被浏览器脚本缓存复用，CDP 不产生新请求条目（见报告说明）' : ''}
      </div></div>`;
    }
    return `<section class="entry-group">
      <div class="entry-group-head"><h2 style="margin:0;font-size:14px">代码中的引用入口（页面链路打点旁证）</h2>
        <span class="card-hint" style="margin-left:auto">权威触发关系以上方 CDP 事件为准</span></div>
      <div class="entry-list">${items}</div></section>`;
  }

  function renderLiveEntries(model) {
    if (!model.requests.length) return '<div class="empty-state">实时模式暂无数据</div>';
    return renderEntries({ ...model, entryRefs: [] });
  }

  /* ---------------- 视图：首屏等待定位 ---------------- */

  function renderPath(model) {
    if (model.live) {
      return `<div class="banner warn"><span class="banner-ico">${glyph('data')}</span><div>
        关键路径分析由 <code>npm run repro</code> 用完整脚本化采集生成（含点击锚点、RT 合并与串联判定）。
        实时模式请使用「瀑布时间线」观察；切回快照即可查看 ${STATE.build} 的实测定位。</div></div>`;
    }
    if (!model || !model.analysis) return emptyTrace();
    const a = model.analysis;
    let html = `<div class="panel-card"><div class="card-body">
      <div class="path-hero">
        <span class="path-ttvr">${(a.ttvrMs / 1000).toFixed(2)}<small>秒</small></span>
        <div><div class="path-title">点击「开始检视」到首个可见结果</div>
        <div class="path-sub">页面双 rAF 打点 first-visible-result 与 CDP/ResourceTiming 实测对齐 · 构建 ${esc(model.build)}</div></div>
      </div>
      <div class="conclusion-box">${esc(a.conclusion)}</div>
      <div class="chain-diagram">`;
    a.path.forEach((n, i) => {
      const m = ROLE_META[n.role] || { hex: '#898781', label: n.role };
      html += `<div class="chain-seg" style="background:linear-gradient(180deg, ${m.hex}1f, ${m.hex}0d);border-color:${m.hex}55">
        <span class="cs-order" style="background:${m.hex};color:#0b0d10">${i + 1}</span>
        <div class="cs-name">${esc(n.name)}</div>
        <div class="cs-role" style="color:${m.hex}">${esc(m.label)}</div>
        <div class="cs-dur" style="color:${m.hex}">${Math.round(n.durationMs || 0)}<small> ms</small></div>
        <div class="cs-gap">${i === 0 ? '点击后 +' + fmtMs(n.interval.start) + ' 发起' : '前段结束后仅 ' + fmtMs(n.gapBeforeMs) + ' 发起'}</div>
      </div>`;
      if (i < a.path.length - 1) html += '<span class="chain-arrow"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg></span>';
    });
    html += `</div>
      <div class="chain-meta-row">
        <span class="meta-pill">关键请求合计 <b>${fmtMs(a.chainBusyMs)}</b></span>
        <span class="meta-pill">渲染/绘制约 <b>${fmtMs(a.renderOverheadMs)}</b></span>
        <span class="meta-pill">模式 <b>${a.serialPattern === 'serial-chain' ? '串联等待' : '预加载 + 并行'}</b></span>
        <span class="meta-pill">触发边 <b>${model.edges.length}</b> 条</span>
      </div>`;
    if (a.preloaded && a.preloaded.length) {
      html += `<h3 style="font-size:13.5px;margin:18px 0 8px;color:var(--ink-2)">改进：页面打开阶段已提前完成、点击时不在关键路径上的资源</h3><div class="chain-meta-row">`;
      for (const p of a.preloaded) {
        html += `<span class="meta-pill">${esc(p.name)} · ${fmtMs(p.navInterval.dur)} · ${p.cache ? '缓存' : '预加载网络'} · 点击前${p.completedBeforeClick ? '已完成' : '未完成'}</span>`;
      }
      html += '</div>';
    }
    if (a.failure) {
      html += `<div class="banner error" style="margin-top:16px"><span class="banner-ico">✕</span><div>
        故障样本链路：<code>${esc(a.failure.name)}</code> → HTTP ${a.failure.status}（${esc(a.failure.state)}）。
        面板的依赖树/瀑布/入口视图中该请求均以红色失败态保留，依赖关系不中断。</div></div>`;
    }
    html += `</div></div>`;

    // 两版对比（相同查看操作的数据对照）
    html += renderComparison();

    // 真实截图证据
    html += renderShots(model);
    return html;
  }

  function renderComparison() {
    const L = STATE.traces.legacy, I = STATE.traces.improved;
    if (!L || !I) return '';
    const row = (t, key) => {
      const a = t.analysis;
      const ttvr = a ? a.ttvrMs : null;
      const max = Math.max(L.analysis?.ttvrMs || 1, I.analysis?.ttvrMs || 1);
      const w = ttvr ? Math.max(4, ttvr / max * 100) : 0;
      return `<tr>
        <td><b>${t.build === 'legacy' ? '串联构建 legacy' : '改进产物 improved'}</b><br><span style="color:var(--muted);font-size:11.5px">${esc(t.buildLabel)}</span></td>
        <td class="num">${fmtSec(ttvr)}</td>
        <td><div class="compare-bar"><i style="width:${w}%;background:${t.build === 'legacy' ? '#d95926' : '#199e70'}"></i></div></td>
        <td>${a ? (a.serialPattern === 'serial-chain' ? 'chunk → CSS → 数据 串行' : 'preload + CSS直链 + 数据并行') : '—'}</td>
        <td class="num">${a ? a.path.map((p) => Math.round(p.durationMs)).join(' + ') : '—'}ms</td>
        <td class="num">${t.summary.network} / ${t.summary.cache} / ${t.summary.errors}</td>
      </tr>`;
    };
    return `<div class="panel-card"><div class="card-head"><h2>两版构建对照（同一套面板操作）</h2>
      <span class="card-hint">网络 / 缓存 / 错误 计数；点击顶部切换可在任一版上使用全部四个视图</span></div>
      <div class="card-body" style="padding:6px 10px">
      <table class="compare-table">
        <thead><tr><th>构建</th><th class="num">首屏 TTVR</th><th style="width:180px">相对耗时</th><th>关键编排</th><th class="num">关键请求耗时</th><th class="num">网络/缓存/错误</th></tr></thead>
        <tbody>${row(L) + row(I)}</tbody>
      </table></div></div>`;
  }

  function renderShots(model) {
    const shots = (model.steps || []).map((s) => s.screenshot).filter(Boolean);
    const uniq = [...new Set(shots)];
    if (!uniq.length) return '';
    const caps = {
      '01-explain': '01 普通说明页（冷启动）', '02-inspect-loaded': '02 检视页加载',
      '03-result': '03 主链路首个可见结果', '04-compare': '04 高级比对（第二入口）',
      '05-failure': '05 故障样本 500', '06-reopen': '06 跨文档重开', '07-reopen-result': '07 重开后缓存引用'
    };
    let cells = '';
    for (const rel of uniq) {
      const file = rel.split('/').pop();
      const key = Object.keys(caps).find((k) => file.startsWith(k));
      cells += `<figure class="shot-cell" data-shot="/${rel}" style="margin:0">
        <img src="/${rel}?t=${Date.now()}" alt="${esc(file)}" loading="lazy">
        <figcaption class="shot-cap">${esc(caps[key] || file)}</figcaption></figure>`;
    }
    return `<div class="panel-card"><div class="card-head"><h2>真实 Chrome 截图证据</h2><span class="card-hint">点击可放大</span></div>
      <div class="card-body"><div class="shot-grid">${cells}</div></div></div>`;
  }

  function emptyTrace() {
    const err = STATE.traceError[STATE.build] || 'trace 尚未采集';
    return `<div class="panel-card"><div class="empty-state">
      <h3>${esc(STATE.build)} 版的采集数据不可用</h3>
      <p>${esc(err)}</p>
      <p style="margin-top:14px">在仓库根目录运行 <code>npm run repro</code>（会启动真实 Chrome 与本地慢请求服务，约 1 分钟），<br>
      生成 <code>traces/${STATE.build}.json</code> 后点击右上角「刷新」。也可以运行 <code>npm run live</code> 使用实时模式。</p>
    </div></div>`;
  }

  function renderView() {
    const view = $('#view');
    const model = activeModel();
    if (STATE.view === 'tree') view.innerHTML = renderTree(model);
    else if (STATE.view === 'waterfall') view.innerHTML = renderWaterfall(model);
    else if (STATE.view === 'entries') view.innerHTML = renderEntries(model);
    else view.innerHTML = renderPath(model);
  }

  /* ---------------- 详情抽屉 ---------------- */

  function renderDrawer() {
    const empty = $('#drawer-empty'), body = $('#drawer-body');
    const model = activeModel();
    const o = model && model.requests.find((x) => x.id === STATE.selectedId);
    if (!o) { empty.hidden = false; body.hidden = true; body.innerHTML = ''; return; }
    empty.hidden = true; body.hidden = false;
    const m = roleMeta(o);
    const st = o.response ? o.response.status : o.status;
    body.innerHTML = `
      <div class="drawer-title">
        <div class="dt-name">${esc(o.name)}</div>
        <div class="dt-url">${esc(o.url)}</div>
        <div class="dt-badges">
          ${typeGlyph(o)}
          ${stateBadge(o, model.live)}
          <span class="badge role" style="color:${m.hex};border-color:${m.hex}55;background:${m.hex}14">${esc(m.label)}</span>
          ${o.method ? `<span class="badge role">${esc(o.method)}</span>` : ''}
          ${st ? `<span class="badge role">HTTP ${esc(st)}</span>` : ''}
        </div>
      </div>
      ${drawerTiming(o)}
      ${drawerRelations(o, model)}
      ${drawerStack(o)}
      ${drawerCache(o)}
      ${drawerHeaders(o)}`;
  }

  function drawerTiming(o) {
    const rt = o.rt;
    const dur = o.timeline?.durMs ?? o.durationMs ?? (rt ? rt.duration : null);
    let phases = '';
    if (rt) {
      const rows = [
        ['DNS 解析', rt.domainLookupEnd - rt.domainLookupStart, rt.domainLookupStart != null && rt.domainLookupEnd != null],
        ['TCP 连接', rt.connectEnd - rt.connectStart, rt.connectStart != null && rt.connectEnd != null && rt.connectEnd > rt.connectStart],
        ['TLS 握手', rt.secureConnectionStart ? (rt.connectEnd - rt.secureConnectionStart) : null, !!rt.secureConnectionStart],
        ['等待响应(TTFB)', rt.responseStart - rt.requestStart, rt.responseStart != null && rt.requestStart != null],
        ['内容下载', rt.responseEnd - rt.responseStart, rt.responseEnd != null && rt.responseStart != null]
      ];
      const maxV = Math.max(1, ...rows.map((r) => Math.max(0, r[1] || 0)));
      phases = `<div class="phase-list">` + rows.map(([label, val, ok]) => {
        const v = ok && val != null && val >= 0 ? val : null;
        return `<div class="phase-row"><span class="ph-label">${label}</span>
          <span class="phase-track"><i style="width:${v == null ? 0 : Math.max(2, v / maxV * 100)}%;background:${roleMeta(o).hex}"></i></span>
          <span class="ph-val">${v == null ? '—' : Math.round(v) + 'ms'}</span></div>`;
      }).join('') + `</div>`;
    } else if (o.response?.timing) {
      const t = o.response.timing;
      phases = `<div class="kv">
        <dt>requestTime</dt><dd>${Math.round(t.requestTime || 0)}</dd>
        <dt>receiveHeadersEnd</dt><dd>${Math.round(t.receiveHeadersEnd || 0)}ms</dd></div>`;
    } else {
      phases = '<div style="color:var(--muted);font-size:12px">请求仍在等待或时序数据尚未到达（实时模式下稍后自动补齐）。</div>';
    }
    return `<section class="drawer-section"><h3>时序 · 总耗时 ${fmtMs(dur)}</h3>${phases}</section>`;
  }

  function drawerRelations(o, model) {
    const byId = new Map((model.requests || []).map((x) => [x.id, x]));
    const parents = (model.edges || []).filter((e) => e.to === o.id);
    const children = (model.edges || []).filter((e) => e.from === o.id);
    const chip = (id, kind) => {
      const p = byId.get(id);
      if (!p) return `<span class="rel-chip" data-select-id="${esc(id)}">${esc(id.slice(0, 10))}…</span>`;
      return `<span class="rel-chip" data-select-id="${esc(id)}" title="${esc(kind)}">${glyph(roleMeta(p).kind)} ${esc(p.name)}</span>`;
    };
    return `<section class="drawer-section"><h3>浏览器触发关系</h3>
      <dl class="kv" style="margin-bottom:10px">
        <dt>initiator</dt><dd>${esc(o.initiator?.type || '—')}${o.initiator?.url ? ' · ' + esc(o.initiator.url) : ''}</dd>
        <dt>所属步骤</dt><dd>${esc((model.steps.find((s) => s.id === o.stepId) || {}).label || o.stepId || '—')}</dd>
      </dl>
      ${parents.length ? `<div style="font-size:12px;color:var(--muted);margin-bottom:6px">触发它的上游入口（${parents.length}）：</div><div>${parents.map((e) => chip(e.from, e.kind)).join('')}</div>` : '<div style="font-size:12px;color:var(--muted)">无已采集的上游触发边（可能是导航解析或实时未补齐）</div>'}
      ${children.length ? `<div style="font-size:12px;color:var(--muted);margin:12px 0 6px">它继续带出的下游资源（${children.length}）：</div><div>${children.map((e) => chip(e.to, e.kind)).join('')}</div>` : ''}
    </section>`;
  }

  function drawerStack(o) {
    const frames = o.initiatorMapped || [];
    if (!frames.length) {
      const raw = o.initiator?.stack?.frames;
      if (!raw || !raw.length) return `<section class="drawer-section"><h3>触发调用栈</h3><div style="color:var(--muted);font-size:12px">该请求由 HTML 解析器插入或无调用栈。</div></section>`;
      return `<section class="drawer-section"><h3>触发调用栈（原始）</h3><div class="stack">${raw.map((f) =>
        `<div class="stack-frame"><div class="sf-fn">${esc(f.functionName)}</div><div class="sf-raw">${esc(f.url)}:${f.line + 1}:${f.column}</div></div>`).join('')}</div></section>`;
    }
    return `<section class="drawer-section"><h3>触发调用栈 · sourcemap 映射回源码</h3><div class="stack">${frames.map((f) => `
      <div class="stack-frame">
        <div class="sf-fn">${esc(f.mappedName || f.functionName || '(anonymous)')}</div>
        ${f.sourceRel ? `<div class="sf-src">${esc(f.sourceRel)}:${f.line ?? '?'}${f.column != null ? ':' + f.column : ''}</div>` : ''}
        <div class="sf-raw">${esc((f.genUrl || '').replace(/^https?:\/\/[^/]+/, ''))}:${f.genLine != null ? f.genLine + 1 : '?'}:${f.genColumn ?? '?'}</div>
      </div>`).join('')}</div></section>`;
  }

  function drawerCache(o) {
    const cached = isCached(o);
    const rt = o.rt;
    return `<section class="drawer-section"><h3>本次请求 vs 缓存</h3>
      <dl class="kv">
        <dt>交付方式</dt><dd>${cached ? '<span style="color:#c9d2ff">缓存命中</span>（' + esc(cacheLabel(o) || '浏览器缓存') + '）' : '<span style="color:#8fc0ff">本次实际网络请求</span>'}</dd>
        <dt>transferSize</dt><dd>${rt ? rt.transferSize + ' B' : '—'}</dd>
        <dt>encodedBody</dt><dd>${rt ? rt.encodedBodySize + ' B' : (o.finished ? o.finished.encodedDataLength + ' B' : '—')}</dd>
        <dt>CDP 缓存标志</dt><dd>${o.cache ? 'requestServedFromCache' : (o.response?.fromDiskCache ? 'fromDiskCache=true' : '无')}</dd>
        <dt>协议</dt><dd>${esc(o.response?.protocol || '—')}</dd>
      </dl></section>`;
  }

  function drawerHeaders(o) {
    const h = o.response?.headers;
    if (!h || !Object.keys(h).length) return '';
    const interesting = ['content-type', 'cache-control', 'x-wq-delay-role', 'x-wq-delay-ms', 'server', 'content-length'];
    const picked = interesting.filter((k) => h[k] != null).map((k) => `${k}: ${h[k]}`);
    const all = Object.entries(h).map(([k, v]) => `${k}: ${v}`).join('\n');
    return `<section class="drawer-section"><details class="raw-headers" ${picked.length ? 'open' : ''}>
      <summary>响应头（${Object.keys(h).length}）</summary>
      <pre>${esc(picked.length ? picked.join('\n') : all)}</pre>
      <details style="margin-top:8px"><summary>全部响应头</summary><pre>${esc(all)}</pre></details>
    </details></section>`;
  }

  /* ---------------- Tooltip / Lightbox / 事件 ---------------- */

  const tooltip = $('#tooltip');
  function tipHtml(o) {
    const m = roleMeta(o);
    const step = activeModel()?.steps.find((s) => s.id === o.stepId);
    return `<b>${esc(o.name)}</b><br>${esc(o.url)}<br>状态：${o.state}${o.response?.status ? ' / ' + o.response.status : ''} · ${esc(m.label)}` +
      (step ? `<br>步骤：${esc(step.label)}` : '') +
      (isCached(o) ? '<br>交付：缓存' : '<br>交付：实际网络');
  }
  document.addEventListener('mouseover', (e) => {
    const el = e.target.closest('[data-tip-id]');
    if (!el) { tooltip.hidden = true; return; }
    const o = activeModel()?.requests.find((x) => x.id === el.dataset.tipId);
    if (!o) return;
    tooltip.innerHTML = tipHtml(o);
    tooltip.hidden = false;
  });
  document.addEventListener('mousemove', (e) => {
    if (tooltip.hidden) return;
    const pad = 14;
    let x = e.clientX + pad, y = e.clientY + pad;
    const r = tooltip.getBoundingClientRect();
    if (x + r.width > innerWidth - 8) x = e.clientX - r.width - pad;
    if (y + r.height > innerHeight - 8) y = e.clientY - r.height - pad;
    tooltip.style.left = x + 'px'; tooltip.style.top = y + 'px';
  });
  document.addEventListener('mouseout', (e) => { if (e.target.closest('[data-tip-id]')) tooltip.hidden = true; });

  const lightbox = document.createElement('div');
  lightbox.className = 'lightbox';
  lightbox.hidden = true;
  lightbox.innerHTML = '<img alt="截图放大">';
  document.body.appendChild(lightbox);
  lightbox.addEventListener('click', () => { lightbox.hidden = true; });

  $('#view').addEventListener('click', (e) => {
    const shot = e.target.closest('.shot-cell');
    if (shot) {
      lightbox.querySelector('img').src = shot.dataset.shot;
      lightbox.hidden = false;
      return;
    }
    const sel = e.target.closest('[data-select-id]');
    if (sel) {
      STATE.selectedId = sel.dataset.selectId;
      renderView();
      renderDrawer();
      const drawer = $('#drawer');
      if (window.innerWidth <= 1180) drawer.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });

  $('#filter-bar').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-step]');
    if (!chip) return;
    STATE.stepFilter = chip.dataset.step;
    renderFilterBar(); renderView();
  });

  $$('.tab').forEach((t) => t.addEventListener('click', () => { STATE.view = t.dataset.view; render(); }));
  $$('.seg-btn[data-build]').forEach((b) => b.addEventListener('click', () => {
    STATE.build = b.dataset.build;
    STATE.stepFilter = 'all';
    STATE.selectedId = null;
    history.replaceState(null, '', `?build=${STATE.build}${STATE.source === 'live' ? '&mode=live' : ''}`);
    render();
  }));
  $$('.seg-source .seg-btn').forEach((b) => b.addEventListener('click', () => {
    STATE.source = b.dataset.source;
    if (STATE.source === 'live') connectLive();
    render();
  }));
  $('#btn-reload').addEventListener('click', loadTraces);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') lightbox.hidden = true; });

  // 实时模式下等待中请求的计时动画
  setInterval(() => {
    if (STATE.source !== 'live') return;
    const m = STATE.live[STATE.build];
    if (m.requests.some((o) => o._pending || o.state === 'pending')) {
      if (STATE.view === 'waterfall' || STATE.view === 'tree') renderView();
      renderStats();
    }
  }, 300);

  // 启动
  loadTraces().then(() => {
    if (STATE.source === 'live') connectLive();
    if (!STATE.traces[STATE.build] && STATE.source !== 'live') {
      setStatus('未找到快照 trace：请先运行 npm run repro，或切换到「实时 Chrome」');
    } else {
      const t = STATE.traces[STATE.build];
      setStatus(t ? `已加载 ${STATE.build} trace：${t.requests.length} 个请求 / ${t.edges.length} 条触发边` : '');
    }
  });
})();
