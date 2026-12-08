/* 目录页逻辑：策略切换、预热触发、状态面板。
 *
 * 所有预热都通过 postMessage 交给 Service Worker；页面本身从不直接 fetch
 * 文档资产，这样预热与用户点击共享同一个缓存与在途队列。
 */
const DOC_IDS = ['install', 'calibration', 'maintenance'];
const DOC_STRATEGY = new Set(['off', 'eager', 'intent', 'shell']);

const STRATEGY_LIMITS = {
  // 复现原问题：划过就下、不限文档数与预算。并发取 4，是为了给浏览器留出
  // 用户连接（HTTP/1.1 每源 6 条），同时仍足以在慢网下制造“白下了”。
  eager: { concurrency: 4, maxDocs: 3, budget: 8 * 1024 * 1024, dwellMs: 0 },
  // 停留后才开始，且总量受限
  // 2 册 ≈ 348 KB；把总量上限设为 450 KB，第三册（237 KB）会因预算被挡下，
  // 让“总量上限”成为真正可触发的约束，而不是永远碰不到的数字。
  intent: { concurrency: 2, maxDocs: 3, budget: 450 * 1024, dwellMs: 150 },
  // 外壳先拿，数据与插图要停更久
  shell: { concurrency: 2, maxDocs: 3, budget: 450 * 1024, dwellMs: 150 },
  off: { concurrency: 0, maxDocs: 0, budget: 0, dwellMs: 0 },
};

const NET_LABELS = {
  fast: '本机直连',
  slow: '慢网 48 KB/s · 350 ms 延迟',
  slow3g: '极慢 24 KB/s · 700 ms 延迟',
};

const state = {
  manifest: null,
  strategy: 'intent',
  net: 'fast',
  stats: null,
  swReady: false,
  hoverTimers: new Map(),
  fired: new Set(),
};

const el = {
  netNote: document.querySelector('#net-note'),
  network: document.querySelector('#network'),
  badge: document.querySelector('#ready-badge'),
  rows: Object.fromEntries(DOC_IDS.map((id) => [id, document.querySelector(`#row-${id}`)])),
  states: Object.fromEntries(DOC_IDS.map((id) => [id, document.querySelector(`[data-state="${id}"]`)])),
  bytes: Object.fromEntries(DOC_IDS.map((id) => [id, document.querySelector(`[data-bytes="${id}"]`)])),
  totalBytes: document.querySelector('#total-bytes'),
  stats: {
    downloaded: document.querySelector('#stat-downloaded'),
    hits: document.querySelector('#stat-hits'),
    wasted: document.querySelector('#stat-wasted'),
    prewarmed: document.querySelector('#stat-prewarmed'),
    concurrency: document.querySelector('#stat-concurrency'),
    queue: document.querySelector('#stat-queue'),
    budget: document.querySelector('#stat-budget'),
    recovery: document.querySelector('#stat-recovery'),
  },
  statsNote: document.querySelector('#stats-note'),
  limits: {
    concurrency: document.querySelector('#limit-concurrency'),
    docs: document.querySelector('#limit-docs'),
    budget: document.querySelector('#limit-budget'),
    dwell: document.querySelector('#limit-dwell'),
  },
  reset: document.querySelector('#btn-reset'),
};

const fmtKB = (n) => {
  if (!Number.isFinite(n)) return '不限';
  if (n < 1024) return `${n} B`;
  return `${(n / 1024).toFixed(n < 100 * 1024 ? 1 : 0)} KB`;
};

function readSaved() {
  try { return JSON.parse(localStorage.getItem('doclab') || '{}'); } catch { return {}; }
}
function saveSettings() {
  try { localStorage.setItem('doclab', JSON.stringify({ strategy: state.strategy, net: state.net })); } catch { /* ignore */ }
}

function readQuery() {
  const q = new URLSearchParams(location.search);
  const saved = readSaved();
  const strategy = q.get('strategy') || saved.strategy || 'intent';
  const net = q.get('net') || saved.net || 'fast';
  return {
    strategy: DOC_STRATEGY.has(strategy) ? strategy : 'intent',
    net: net in NET_LABELS ? net : 'fast',
  };
}

function updateLimitsUI() {
  const lim = STRATEGY_LIMITS[state.strategy];
  const on = state.strategy !== 'off';
  el.limits.concurrency.textContent = on ? String(lim.concurrency) : '0';
  el.limits.docs.textContent = on ? `${lim.maxDocs} 册` : '0';
  el.limits.budget.textContent = on ? fmtKB(lim.budget) : '0';
  el.limits.dwell.textContent = on ? `${lim.dwellMs} ms` : '—';
}

/* ---------- Service Worker ---------- */
async function registerSW() {
  if (!('serviceWorker' in navigator)) {
    el.badge.textContent = '浏览器不支持 Service Worker';
    el.badge.className = 'panel-badge error';
    return;
  }
  try {
    await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    await navigator.serviceWorker.ready;

    if (!navigator.serviceWorker.controller) {
      if (sessionStorage.getItem('doclab-sw') !== '1') {
        sessionStorage.setItem('doclab-sw', '1');
        location.reload();
        return;
      }
    }
    navigator.serviceWorker.addEventListener('message', (event) => {
      const data = event.data || {};
      if (data.type === 'LAB_STATE' || data.type === 'STATS') {
        state.stats = data.stats;
        renderStats();
      }
    });
    navigator.serviceWorker.controller?.postMessage({ type: 'GET_STATS' });
    state.swReady = true;
    el.badge.textContent = '预热通道就绪';
    el.badge.className = 'panel-badge';
  } catch (err) {
    el.badge.textContent = 'Service Worker 注册失败';
    el.badge.className = 'panel-badge error';
    console.warn(err);
    window.__labError = String(err);
  }
}

/* ---------- 资产清单 ---------- */
async function loadManifest() {
  const res = await fetch('/docs/manifest.json', { cache: 'no-store' });
  state.manifest = await res.json();
  let total = 0;
  for (const id of DOC_IDS) {
    const doc = state.manifest.docs[id];
    if (!doc) continue;
    const bytes = doc.assets.reduce((n, a) => n + a.bytes, 0);
    total += bytes;
    el.bytes[id].textContent = fmtKB(bytes);
    el.rows[id].dataset.bytes = String(bytes);
  }
  el.totalBytes.textContent = fmtKB(total);
}

function assetsFor(docId, phase) {
  const doc = state.manifest?.docs?.[docId];
  if (!doc) return [];
  if (phase === 'shell') {
    return doc.assets.filter((a) => a.type === 'shell' || a.type === 'style' || a.type === 'script');
  }
  return doc.assets;
}

function sendPrewarm(docId, phase) {
  state.fired.add(`${docId}:${phase}`);
  const lim = STRATEGY_LIMITS[state.strategy];
  const assets = assetsFor(docId, phase);
  if (!assets.length) return;
  navigator.serviceWorker.controller?.postMessage({
    type: 'PREWARM',
    doc: docId,
    phase,
    assets,
    limits: { concurrency: lim.concurrency, maxDocs: lim.maxDocs, budget: lim.budget },
  });
}

/* ---------- 悬停策略 ---------- */
function clearHoverTimers(docId) {
  const timers = state.hoverTimers.get(docId);
  if (timers) {
    for (const t of timers) clearTimeout(t);
    state.hoverTimers.delete(docId);
  }
}

function onRowEnter(docId) {
  const strategy = state.strategy;
  if (strategy === 'off') {
    setRowState(docId, 'skipped', '预热已关闭');
    return;
  }
  if (strategy === 'eager') {
    if (!state.fired.has(`${docId}:full`)) sendPrewarm(docId, 'full');
    return;
  }
  const lim = STRATEGY_LIMITS[strategy];

  if (strategy === 'intent') {
    if (state.fired.has(`${docId}:full`)) return;
    state.hoverTimers.set(docId, [setTimeout(() => {
      if (!state.fired.has(`${docId}:full`)) sendPrewarm(docId, 'full');
    }, lim.dwellMs)]);
    return;
  }

  if (strategy === 'shell') {
    if (state.fired.has(`${docId}:full`)) return;
    const shellTimer = setTimeout(() => {
      if (!state.fired.has(`${docId}:shell`)) sendPrewarm(docId, 'shell');
      const fullTimer = setTimeout(() => {
        if (!state.fired.has(`${docId}:full`)) sendPrewarm(docId, 'full');
      }, 700 - lim.dwellMs);
      state.hoverTimers.set(docId, (state.hoverTimers.get(docId) || []).concat(fullTimer));
    }, lim.dwellMs);
    state.hoverTimers.set(docId, [shellTimer]);
  }
}

function onRowLeave(docId) {
  clearHoverTimers(docId);
  // 已提交的预热不回滚：这正是“白下了”的来源，也是限量策略要解决的东西。
}

/* ---------- 状态渲染 ---------- */
function setRowState(docId, phase, text) {
  const node = el.states[docId];
  if (node.dataset.phase !== phase) node.dataset.phase = phase;
  if (node.textContent !== text) node.textContent = text;
}

function aggregateDoc(docId) {
  const stats = state.stats;
  if (!stats) return null;
  const prefix = `/docs/${docId}/`;
  const agg = { total: 0, ready: 0, used: 0, warming: 0, failed: 0, skipped: 0, aborted: 0, idle: 0 };
  for (const [key, st] of Object.entries(stats.assetState || {})) {
    if (!key.startsWith(prefix)) continue;
    agg.total += 1;
    if (agg[st] !== undefined) agg[st] += 1;
  }
  return agg.total ? agg : null;
}

function renderRowStates() {
  for (const id of DOC_IDS) {
    const agg = aggregateDoc(id);
    if (!agg) {
      setRowState(id, state.strategy === 'off' ? 'skipped' : 'idle', state.strategy === 'off' ? '预热已关闭' : '未预热');
      continue;
    }
    if (agg.failed > 0) setRowState(id, 'failed', `${agg.failed} 项失败 · 点击可恢复`);
    else if (agg.used > 0) setRowState(id, 'used', '已打开 / 命中缓存');
    else if (agg.warming > 0) setRowState(id, 'warming', `预热中 ${agg.ready}/${agg.total}`);
    else if (agg.ready === agg.total) setRowState(id, 'ready', `已预热 ${fmtKB(Number(el.rows[id].dataset.bytes || 0))}`);
    else if (agg.skipped > 0) setRowState(id, 'skipped', `超出限额 · ${agg.skipped} 项跳过`);
    else if (agg.aborted > 0) setRowState(id, 'idle', '预热被让出');
    else setRowState(id, 'idle', '未预热');
  }
}

function renderStats() {
  const s = state.stats;
  if (!s) return;
  el.stats.downloaded.textContent = fmtKB(s.downloadedBytes || 0);
  el.stats.hits.textContent = `${s.cacheHits || 0} 次 / ${fmtKB(s.cacheHitBytes || 0)}`;
  el.stats.wasted.textContent = fmtKB(s.wastedBytes || 0);
  const done = DOC_IDS.filter((id) => {
    const agg = aggregateDoc(id);
    return agg && agg.ready + agg.used === agg.total;
  }).length;
  el.stats.prewarmed.textContent = `${done} / 3`;
  el.stats.concurrency.textContent = `${s.peakPrewarm || 0} / ${s.activePrewarm || 0}`;
  el.stats.queue.textContent = String(s.queuePeak || 0);
  el.stats.budget.textContent = `${fmtKB(s.acceptedBytes || 0)} / ${fmtKB((s.limits?.budget) || 0)}`;
  el.stats.recovery.textContent = `${s.prewarmFailures || 0} / ${s.recovered || 0}`;
  const note = [`预热 ${fmtKB(s.prewarmBytes || 0)}，点击 ${fmtKB(s.userBytes || 0)}。`];
  if (s.prewarmFailures) note.push(`预热失败 ${s.prewarmFailures} 次，点击可恢复。`);
  if (s.lastSkip && s.lastSkip.at && Date.now() - s.lastSkip.at < 15000) {
    note.push(`${s.lastSkip.doc} 的 ${s.lastSkip.phase} 预热被跳过：${s.lastSkip.reason}。`);
  }
  if (s.recovered) note.push(`已从点击恢复 ${s.recovered} 次。`);
  if (s.duplicateNetwork) note.push(`重复下载 ${s.duplicateNetwork} 项（应为 0）。`);
  el.statsNote.textContent = note.join(' ');
  renderRowStates();
}

/* ---------- 网络档位 ---------- */
async function applyNetwork(mode) {
  state.net = mode;
  saveSettings();
  try {
    await fetch('/__net', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode }),
    });
  } catch (err) { console.warn('net switch failed', err); }
  const url = new URL(location.href);
  url.searchParams.set('net', mode);
  url.searchParams.set('strategy', state.strategy);
  location.assign(url.toString());
}

/* ---------- 初始化 ---------- */
function wireEvents() {
  for (const radio of document.querySelectorAll('input[name="strategy"]')) {
    radio.addEventListener('change', () => {
      state.strategy = radio.value;
      state.fired.clear();
      for (const id of DOC_IDS) clearHoverTimers(id);
      saveSettings();
      updateLimitsUI();
      renderRowStates();
      navigator.serviceWorker.controller?.postMessage({
        type: 'SET_LIMITS',
        limits: STRATEGY_LIMITS[state.strategy],
      });
      el.statsNote.textContent = `策略已切换为「${radio.parentElement.querySelector('strong').textContent}」；缓存保留，可继续对比。`;
    });
  }
  for (const id of DOC_IDS) {
    const row = el.rows[id];
    row.addEventListener('mouseenter', () => onRowEnter(id));
    row.addEventListener('mouseleave', () => onRowLeave(id));
    row.addEventListener('focus', () => onRowEnter(id));
  }
  el.network.addEventListener('change', () => applyNetwork(el.network.value));

  el.reset.addEventListener('click', async () => {
    const done = new Promise((resolve) => {
      const onMsg = (ev) => {
        if (ev.data?.type === 'RESET_DONE') {
          navigator.serviceWorker.removeEventListener('message', onMsg);
          resolve();
        }
      };
      navigator.serviceWorker.addEventListener('message', onMsg);
      setTimeout(resolve, 1500);
    });
    navigator.serviceWorker.controller?.postMessage({ type: 'RESET' });
    await done;
    state.fired.clear();
    state.stats = null;
    for (const id of DOC_IDS) setRowState(id, 'idle', '未预热');
    el.stats.downloaded.textContent = '—';
    el.stats.hits.textContent = '—';
    el.stats.wasted.textContent = '—';
    el.stats.prewarmed.textContent = '0 / 3';
    el.stats.concurrency.textContent = '—';
    el.stats.queue.textContent = '—';
    el.stats.budget.textContent = '—';
    el.stats.recovery.textContent = '0 / 0';
    el.statsNote.textContent = '缓存与统计已重置。';
  });
}

async function init() {
  const q = readQuery();
  state.strategy = q.strategy;
  state.net = q.net;
  const radio = document.querySelector(`input[name="strategy"][value="${state.strategy}"]`);
  if (radio) radio.checked = true;
  el.network.value = state.net;
  el.netNote.textContent = `当前网络：${NET_LABELS[state.net]} · 预热策略：${state.strategy}`;
  updateLimitsUI();

  // 让服务器网速与 URL 一致（本机重放时由 URL 决定）
  fetch('/__net', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode: state.net }),
  }).catch(() => {});

  wireEvents();
  await loadManifest();
  // 目录可交互不依赖 Service Worker 注册完成：SW 在后台继续注册，
  // 目录自身的请求（p0）与页面渲染已经可用。
  window.__labReady = true;
  registerSW();

  window.__lab = {
    state,
    stats: () => state.stats,
    refreshStats: () => navigator.serviceWorker.controller?.postMessage({ type: 'GET_STATS' }),
    reset: () => navigator.serviceWorker.controller?.postMessage({ type: 'RESET' }),
    ready: () => state.swReady,
    /* 供页面内自动重放与调试使用：模拟真实划过顺序 */
    sweep: async (dwellMs = 80) => {
      for (const id of DOC_IDS) {
        el.rows[id].dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
        await new Promise((r) => setTimeout(r, dwellMs));
      }
      for (const id of DOC_IDS) el.rows[id].dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
    },
    /* 等某一册的预热与队列安静下来（失败也视为结束） */
    whenDocSettled: async (docId, timeoutMs = 15000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) {
        const agg = aggregateDoc(docId);
        if (agg && agg.warming === 0 && agg.idle === 0) return true;
        await new Promise((r) => setTimeout(r, 120));
      }
      return false;
    },
  };
}

init().catch((err) => {
  console.error(err);
  window.__labError = String(err);
});
