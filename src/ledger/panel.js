/**
 * 记账区面板（启用后才加载）
 *
 * 显示与导出共用 buildVisitSnapshot：面板里的 JSON 就是导出内容。
 * 面板打开期间才订阅归档变更；关闭后不保留任何监听。
 */
import {
  getVisits,
  getSessionId,
  onChange,
  flushNow,
  syncArchive,
} from '../reading/visit-store.js';
import { buildVisitSnapshot, buildVisitSummary } from '../shared/snapshot.js';

const styleUrl = new URL('./panel.css', import.meta.url).href;
if (!document.querySelector(`link[href="${styleUrl}"]`)) {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = styleUrl;
  document.head.appendChild(link);
}

const panel = document.createElement('aside');
panel.id = 'ledger-panel';
panel.setAttribute('aria-label', '本地体验记账');
panel.innerHTML = `
  <header class="ledger-head">
    <div>
      <h2>体验记账</h2>
      <p class="ledger-sub">会话 <span data-ledger="session"></span> · 打开后只统计本会话已归档的访问</p>
    </div>
    <button type="button" data-ledger="close" aria-label="关闭记账">×</button>
  </header>
  <div class="ledger-scroll">
    <div class="ledger-list" data-ledger="list" role="list"></div>
    <div class="ledger-query">
      <label>按访问编号查询
        <input type="text" data-ledger="visit-id" placeholder="如 #3 或完整编号" />
      </label>
      <button type="button" data-ledger="lookup">查询</button>
    </div>
    <pre class="ledger-detail" data-ledger="detail" hidden></pre>
  </div>
  <footer class="ledger-actions">
    <button type="button" data-ledger="export-current">导出当前访问</button>
    <button type="button" data-ledger="export-all">导出全部访问</button>
  </footer>
`;
document.body.appendChild(panel);

const listEl = panel.querySelector('[data-ledger="list"]');
const detailEl = panel.querySelector('[data-ledger="detail"]');
const inputEl = panel.querySelector('[data-ledger="visit-id"]');
const sessionEl = panel.querySelector('[data-ledger="session"]');

let unsubscribe = null;
let selectedId = null;
let refreshTimer = null;

const STATUS_LABEL = {
  ok: '已测',
  empty: '无事件',
  unsupported: '不支持',
  'not-applicable': '不适用',
  'not-found': '找不到',
};

function esc(text) {
  return String(text ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}

function badge(metric) {
  if (!metric) return '<span class="badge bad">缺失</span>';
  const tone =
    metric.status === 'ok' ? 'good' : metric.status === 'empty' ? 'neutral' : 'bad';
  const label = STATUS_LABEL[metric.status] || metric.status;
  return `<span class="badge ${tone}" title="${esc(metric.reason || '')}">${label}</span>`;
}

function fmtMs(value) {
  return typeof value === 'number' ? `${Math.round(value)}ms` : '—';
}

function valueOf(metric, path) {
  const v = metric?.value;
  if (!v || typeof v !== 'object') return null;
  return path.split('.').reduce((acc, key) => (acc == null ? null : acc[key]), v);
}

function visitByAnyId(id) {
  const text = String(id ?? '').trim();
  if (!text) return null;
  const direct = getVisits().find((v) => v.visitId === text);
  if (direct) return direct;
  if (text.startsWith('#')) return getVisits().find((v) => String(v.seq) === text.slice(1)) || null;
  if (/^\d+$/.test(text)) return getVisits().find((v) => String(v.seq) === text) || null;
  return null;
}

function renderList() {
  const visits = getVisits();
  listEl.innerHTML = '';
  if (!visits.length) {
    listEl.innerHTML = '<p class="ledger-empty">本会话还没有访问记录。浏览章节后回到这里。</p>';
    return;
  }
  for (const visit of visits.slice().reverse()) {
    const snap = buildVisitSnapshot(visit);
    const row = document.createElement('button');
    row.type = 'button';
    row.className = `ledger-row${visit.visitId === selectedId ? ' is-selected' : ''}`;
    row.dataset.visitId = visit.visitId;
    row.innerHTML = `
      <span class="row-top">
        <b>#${visit.seq}</b>
        <span class="kind">${esc(visit.kind)}</span>
        <span class="path">${esc(visit.path + (visit.search || ''))}</span>
      </span>
      <span class="row-metrics">
        <span>到达 ${fmtMs(valueOf(snap.metrics.arrival, 'responseStart'))} ${badge(snap.metrics.arrival)}</span>
        <span>LCP ${fmtMs(valueOf(snap.metrics.lcp, 'renderTime'))} ${badge(snap.metrics.lcp)}</span>
        <span>挪动 ${snap.metrics.cls?.value?.cls ?? '—'} ${badge(snap.metrics.cls)}</span>
        <span>键入 ${fmtMs(valueOf(snap.metrics.typing, 'medianFrameMs'))} ${badge(snap.metrics.typing)}</span>
      </span>
    `;
    row.addEventListener('click', () => selectVisit(visit.visitId));
    listEl.appendChild(row);
  }
}

function selectVisit(visitId) {
  selectedId = visitId;
  const visit = getVisits().find((v) => v.visitId === visitId);
  inputEl.value = visit?.visitId ?? visitId;
  renderList();
  renderDetail(visit || null);
}

function renderDetail(visit) {
  detailEl.hidden = false;
  const snap = buildVisitSnapshot(visit);
  if (!visit) {
    snap.reason = '归档中没有这个访问编号（只能查询本会话已归档的访问）';
  }
  detailEl.textContent = JSON.stringify(snap, null, 2);
}

function download(filename, payload) {
  const blob = new Blob([payload], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

function exportOne(visit) {
  const snap = buildVisitSnapshot(visit);
  download(`ledger-${visit.visitId}.json`, JSON.stringify(snap, null, 2));
}

function exportCurrent() {
  const visits = getVisits();
  if (!visits.length) return;
  const target = visitByAnyId(inputEl.value || '') || visits[visits.length - 1];
  exportOne(target);
}

function exportAll() {
  download(
    `ledger-session-${getSessionId()}.json`,
    JSON.stringify(
      {
        sessionId: getSessionId(),
        exportedAt: new Date().toISOString(),
        visits: getVisits().map((visit) => buildVisitSummary(visit)),
      },
      null,
      2,
    ),
  );
}

function scheduleRefresh() {
  if (refreshTimer != null) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    renderList();
    if (selectedId) renderDetail(visitByAnyId(selectedId) || null);
  }, 350);
}

panel.addEventListener('click', (event) => {
  const action = event.target.closest('[data-ledger]')?.dataset.ledger;
  if (action === 'close') closeLedger();
  if (action === 'lookup') selectVisit(visitByAnyId(inputEl.value)?.visitId || inputEl.value);
  if (action === 'export-current') {
    flushNow();
    exportCurrent();
  }
  if (action === 'export-all') {
    flushNow();
    exportAll();
  }
});

function onKeydown(event) {
  if (event.key === 'Escape') closeLedger();
}

export function openLedger() {
  panel.classList.add('is-open');
  /* 打开时同步一次：把同会话其他文档已落盘的访问合并进来 */
  syncArchive();
  sessionEl.textContent = getSessionId().slice(0, 10);
  renderList();
  unsubscribe = onChange(scheduleRefresh);
  document.addEventListener('keydown', onKeydown);
  document.dispatchEvent(
    new CustomEvent('reading:ledger-opened', { detail: { sessionId: getSessionId() } }),
  );
}

export function closeLedger() {
  panel.classList.remove('is-open');
  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
  if (refreshTimer != null) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
  document.removeEventListener('keydown', onKeydown);
}
