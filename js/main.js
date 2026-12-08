// main.js —— 入口：全局控件、加载核对面板、路由与预载策略启动
import { startRouter } from './router.js';
import { initPreload, preloadStatus } from './preload.js';
import { getSnapshot, setStrategy, setManualReducedMotion, subscribe } from './settings.js';
import { getEvents, getResources, clearEvents, subscribe as subscribeEvents } from './telemetry.js';
import { MANIFEST, ENTRY_CHUNKS, scopeOf } from './manifest.js';

const $ = (sel) => document.querySelector(sel);

// ---- 全局设置控件 ----
const strategySelect = $('#strategy-select');
const motionToggle = $('#reduced-motion-toggle');
const debugToggle = $('#debug-toggle');
const debugPanel = $('#debug-panel');

strategySelect.value = getSnapshot().strategy;
motionToggle.checked = getSnapshot().manualReducedMotion;

strategySelect.addEventListener('change', () => setStrategy(strategySelect.value));
motionToggle.addEventListener('change', () => setManualReducedMotion(motionToggle.checked));
subscribe(() => {
  const s = getSnapshot();
  strategySelect.value = s.strategy;
  motionToggle.checked = s.manualReducedMotion;
});

// ---- 加载核对面板 ----
function renderManifest() {
  const lines = [];
  lines.push('【入口（首屏必有）】');
  ENTRY_CHUNKS.forEach((c) => lines.push('  ' + c));
  Object.entries(MANIFEST).forEach(([id, m]) => {
    lines.push(`【${m.title}】${m.route}`);
    scopeOf(id).forEach((s) => lines.push('  ' + s));
  });
  $('#debug-manifest').textContent = lines.join('\n');
}

function renderResources() {
  const res = getResources();
  const host = $('#debug-resources');
  if (!res.length) { host.textContent = '暂无记录'; return; }
  host.innerHTML = res.map((r) => `
    <div class="res-row">
      <span class="res-name">${r.short}</span>
      <span class="res-meta">${r.transferSize}B · ${r.duration}ms · ${r.initiatorType}</span>
    </div>`).join('');
}

function renderEvents() {
  const ol = $('#debug-events');
  ol.innerHTML = getEvents().map((e) => {
    const stale = e.type === 'navigate:stale-drop' || e.detail?.stale === true;
    return `<li class="${stale ? 'stale' : ''}">+${Math.round(e.t)}ms ${e.type} ${
      Object.keys(e.detail).length ? JSON.stringify(e.detail) : ''
    }</li>`;
  }).join('');
}

function renderAll() {
  renderResources();
  renderEvents();
  const status = preloadStatus();
  $('#footer-status').textContent = status
    .map((s) => `${s.id}: ${s.loaded}/${s.total}`).join('　');
}

debugToggle.addEventListener('click', () => {
  const open = debugPanel.hidden;
  debugPanel.hidden = !open;
  debugToggle.setAttribute('aria-expanded', String(open));
  if (open) { renderManifest(); renderAll(); }
});
$('#debug-clear').addEventListener('click', () => {
  clearEvents();
  renderAll();
});

subscribeEvents(() => renderAll());
setInterval(renderAll, 800);

// 暴露给测试脚本的只读探针
window.__PAPER_BRIDGE__ = {
  getEvents,
  getResources,
  preloadStatus,
  getSnapshot,
  manifest: MANIFEST,
  scopeOf,
};

initPreload();
startRouter();
