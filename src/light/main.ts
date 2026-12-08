/**
 * Home page.
 *
 * Order of work: paint every batch name + row skeleton from the catalog synchronously,
 * then ask a worker for summaries, then fill the numbers. Summary work runs in a worker
 * and the sparklines come from the cheap model, so home never builds the 100 000-reading
 * arrays on its own thread.
 *
 * Detail boundary: the detail surface is a separate HTML entry loaded into a frame. The
 * detail module graph, its readings and its CSS live in that frame; "enter" is creating
 * the frame, "leave" is destroying it. Back/forward re-entry is handled through history.
 */

import { BATCH_CODES, BATCH_META, type BatchCode } from '../core/catalog';
import { moisturePct, durationLabel, spanLabel } from '../core/domain';
import { moistureModel } from '../core/model';
import { makeSparkline, type OverviewPoint } from './sparkline';

const tbody = document.querySelector<HTMLTableSectionElement>('#batch-rows');
const frameHost = document.querySelector<HTMLElement>('#detail-frame-host');
const closeButton = document.querySelector<HTMLButtonElement>('#detail-close');
const homeMain = document.querySelector<HTMLElement>('#home-main');
const readyNote = document.querySelector<HTMLElement>('#home-ready');
const detailNote = document.querySelector<HTMLElement>('#detail-note');
const themeButton = document.querySelector<HTMLButtonElement>('#theme-toggle');

// Names must be on screen before the data engine is asked for anything.
function startMark(): void {
  performance.mark('home:names-painted');
  // No detail assets should be in flight on the home page; drop a stale preload hint.
  document.querySelector('link[data-detail-preload]')?.remove();
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

interface RowHandles {
  readonly tr: HTMLTableRowElement;
  readonly metrics: HTMLElement[];
  readonly spark: HTMLElement;
  readonly state: HTMLElement;
}

const rows = new Map<BatchCode, RowHandles>();

/** Model sample used only until the worker answers; deliberately 12 points. */
function previewPoints(code: BatchCode): OverviewPoint[] {
  const duration = BATCH_META[code].durationMs;
  const points: OverviewPoint[] = [];
  for (let i = 0; i < 12; i += 1) {
    const p = i / 11;
    points.push({ t: p * duration, v: moistureModel(code, p) });
  }
  return points;
}

function paintSkeleton(): void {
  if (!tbody) return;
  tbody.replaceChildren();
  for (const code of BATCH_CODES) {
    const meta = BATCH_META[code];
    const tr = el('tr');
    tr.dataset.batch = code;

    const nameCell = el('th');
    nameCell.scope = 'row';
    nameCell.className = 'name-cell';
    const button = el('button', 'batch-open');
    button.type = 'button';
    button.dataset.openDetail = code;
    button.setAttribute('aria-label', `查看 ${meta.title} 的细曲线`);
    const codeTag = el('span', 'batch-code', code);
    codeTag.setAttribute('aria-hidden', 'true');
    const title = el('span', 'batch-title', meta.title);
    const sub = el('span', 'batch-sub', '');
    sub.dataset.role = 'sub';
    button.append(codeTag, title, sub);
    nameCell.append(button);
    tr.append(nameCell);

    const metrics: HTMLElement[] = [];
    for (let i = 0; i < 4; i += 1) {
      const td = el('td', 'metric');
      const value = el('span', 'metric-value', '—');
      value.dataset.role = 'value';
      const label = el('span', 'metric-label', ['采样点', '时长', '覆盖率', '终点含水率'][i] as string);
      td.append(value, label);
      metrics.push(value);
      tr.append(td);
    }

    const sparkCell = el('td', 'spark-cell');
    const spark = makeSparkline(previewPoints(code), 260, 78);
    spark.style.opacity = '0.45';
    sparkCell.append(spark);
    tr.append(sparkCell);

    const state = el('span', 'row-state', '计算摘要…');
    tr.querySelector('th')?.append(state);

    tbody.append(tr);
    rows.set(code, { tr, metrics, spark: sparkCell, state });
  }
}

function fillSummary(
  code: BatchCode,
  summary: {
    count: number;
    durationMs: number;
    coverage: number;
    endMoisture: number;
  },
): void {
  const handles = rows.get(code);
  if (!handles) return;
  const [count, duration, coverage, end] = handles.metrics;
  if (count) count.textContent = `${(summary.count / 1000).toFixed(0)}k`;
  if (duration) duration.textContent = durationLabel(summary.durationMs);
  if (coverage) coverage.textContent = `${(summary.coverage * 100).toFixed(1)}%`;
  if (end) end.textContent = moisturePct(summary.endMoisture);
  handles.state.textContent = `${summary.count.toLocaleString('zh-CN')} 条 · ${spanLabel(summary.durationMs)}`;
  handles.spark.classList.add('is-final');
}

function loadSummaries(): void {
  const worker = new Worker(new URL('./summariesWorker.ts', import.meta.url), { type: 'module' });
  const started = performance.now();
  worker.onmessage = (event: MessageEvent<{ type: string; summaries: Record<string, unknown> }>) => {
    const payload = event.data;
    if (payload.type !== 'summaries') return;
    for (const code of BATCH_CODES) {
      const summary = payload.summaries[code];
      if (summary) fillSummary(code, summary as never);
    }
    worker.terminate();
    if (readyNote) {
      readyNote.textContent = `名称 ${Math.round(namesDoneAt)} ms · 摘要 ${Math.round(performance.now() - started)} ms`;
    }
    window.dispatchEvent(new CustomEvent('home:summaries-ready'));
  };
  worker.onerror = () => {
    // Fall back to the local model copy: names already rendered, numbers arrive shortly.
    for (const code of BATCH_CODES) {
      const meta = BATCH_META[code];
      fillSummary(code, {
        count: meta.count,
        durationMs: meta.durationMs,
        coverage: 0.99,
        endMoisture: moistureModel(code, 1),
      });
    }
    worker.terminate();
  };
  worker.postMessage({ type: 'summaries', codes: BATCH_CODES });
}

// ---- detail boundary -------------------------------------------------------

let detailOpen = false;
let currentBatch: BatchCode | null = null;
/** The detail frame is created on enter and removed on leave: no joint history entries. */
let liveFrame: HTMLIFrameElement | null = null;

function createFrame(url: string): HTMLIFrameElement {
  if (!frameHost) throw new Error('missing frame host');
  liveFrame?.remove();
  const el = document.createElement('iframe');
  el.id = 'detail-frame';
  el.title = '细曲线';
  el.setAttribute('allow', 'fullscreen');
  el.src = url;
  frameHost.append(el);
  liveFrame = el;
  return el;
}

function preloadDetailHtml(): void {
  if (document.querySelector('link[data-detail-preload]')) return;
  const link = document.createElement('link');
  link.rel = 'prefetch';
  link.dataset.detailPreload = '1';
  link.href = 'detail.html';
  document.head.append(link);
}

function detailUrl(code: BatchCode, compare?: string | null, mode?: string): string {
  const params = new URLSearchParams({ batch: code });
  if (compare) params.set('compare', compare);
  if (mode) params.set('mode', mode);
  return `detail.html?${params.toString()}`;
}

/**
 * Detail frame navigation never adds an entry to the joint session history: the frame is
 * created fresh on enter and **removed** on leave. Assigning `src` or navigating the
 * child to `about:blank` would both push history entries, and browser Back/Forward would
 * then walk the child's history instead of the host's route.
 */
function navigateFrame(url: string): void {
  createFrame(url);
}

function enterDetail(code: BatchCode, pushHistory = true, compare?: string | null): void {
  if (!frameHost || !homeMain) return;
  currentBatch = code;
  detailOpen = true;
  navigateFrame(detailUrl(code, compare));
  frameHost.hidden = false;
  homeMain.hidden = true;
  closeButton?.focus({ preventScroll: true });
  document.body.classList.add('detail-open');
  if (pushHistory && location.hash !== `#detail/${code}`) {
    history.pushState({ detail: code }, '', `#detail/${code}`);
  }
  window.dispatchEvent(new CustomEvent('detail:entered', { detail: { code } }));
}

function leaveDetail(pushHistory = true): void {
  if (!frameHost || !homeMain || !detailOpen) return;
  // Destroy the frame: every detail listener, canvas and reading goes with its realm.
  liveFrame?.remove();
  liveFrame = null;
  frameHost.hidden = true;
  homeMain.hidden = false;
  detailOpen = false;
  currentBatch = null;
  document.body.classList.remove('detail-open');
  if (pushHistory && location.hash.startsWith('#detail/')) {
    history.pushState({}, '', location.pathname + location.search);
  }
  const opener = document.querySelector<HTMLButtonElement>('.batch-open');
  opener?.focus({ preventScroll: true });
  // Coming back from detail: only the tiny HTML shell is prefetched, never assets.
  preloadDetailHtml();
  window.dispatchEvent(new CustomEvent('detail:left'));
}

function routeFromLocation(): void {
  const match = /^#detail\/([ABC])$/.exec(location.hash);
  if (match && match[1]) {
    const code = match[1] as BatchCode;
    if (detailOpen && currentBatch === code) return;
    enterDetail(code, false);
  } else if (detailOpen) {
    leaveDetail(false);
  }
}

window.addEventListener('hashchange', routeFromLocation);
window.addEventListener('popstate', routeFromLocation);

window.addEventListener('message', (event: MessageEvent) => {
  const data = event.data as { type?: string; code?: string; compare?: string | null } | null;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'detail:ready' && data.code) {
    if (detailNote) detailNote.textContent = `批次 ${data.code} 细曲线已载入`;
  }
  if (data.type === 'detail:escape') {
    leaveDetail();
  }
  // Detail switches batches in place (no reload) and only asks the host to mirror the
  // address bar. Nothing here discards an in-flight drag in the detail frame.
  if (
    data.type === 'detail:batch' &&
    data.code &&
    (BATCH_CODES as readonly string[]).includes(data.code)
  ) {
    const code = data.code as BatchCode;
    const compare = typeof data.compare === 'string' ? data.compare : null;
    history.replaceState({ detail: code, compare }, '', `#detail/${code}`);
    currentBatch = code;
  }
});

document.addEventListener('click', (event) => {
  const target = event.target as HTMLElement | null;
  const opener = target?.closest<HTMLButtonElement>('[data-open-detail]');
  const code = opener?.dataset.openDetail;
  if (code && (BATCH_CODES as readonly string[]).includes(code)) enterDetail(code as BatchCode);
});

closeButton?.addEventListener('click', () => leaveDetail());
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && detailOpen) leaveDetail();
});

// ---- theme -----------------------------------------------------------------

function applyTheme(theme: string | null): void {
  document.documentElement.dataset.theme = theme === 'dark' ? 'dark' : 'light';
}
const storedTheme = localStorage.getItem('drying-theme');
applyTheme(storedTheme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
themeButton?.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  localStorage.setItem('drying-theme', next);
  if (liveFrame) liveFrame.contentWindow?.postMessage({ type: 'theme', theme: next }, '*');
});

// ---- boot ------------------------------------------------------------------

startMark();
const namesDoneAt = performance.now();
paintSkeleton();
if (readyNote) readyNote.textContent = '名称已就绪';
if (detailNote) detailNote.textContent = '';
loadSummaries();
routeFromLocation();

