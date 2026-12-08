/**
 * Detail page controller. Reads the batch code from the query string, builds the model,
 * mounts the chart + navigator + inspector, and exposes a small perf API for the
 * benchmark harness. Nothing here runs on the home entry.
 */

import { BATCH_META, isBatchCode, type BatchCode } from '../core/catalog';
import {
  clampWindow,
  formatTimestamp,
  moisturePct,
  spanLabel,
  type WindowRange,
} from '../core/domain';
import { Plot, SERIES_COLORS, type RenderMode } from './plot';
import type { PerfApi } from './perf';
import { modelFor } from './store';

interface FrameSample {
  readonly t: number;
  /** Gap since the previous painted frame (ms); 0 for the first sample. */
  readonly gap: number;
}


function checksumOf(code: BatchCode): string {
  const data = model.dataOf(code);
  const u32 = new Uint32Array(data.values.buffer, data.values.byteOffset, data.values.length);
  let h = 0x811c9dc5;
  for (let i = 0; i < u32.length; i += 1) {
    h ^= u32[i] as number;
    h = Math.imul(h, 0x01000193);
  }
  let p = 0x811c9dc5;
  for (let i = 0; i < data.present.length; i += 1) {
    p ^= data.present[i] as number;
    p = Math.imul(p, 0x01000193);
  }
  return `${(h >>> 0).toString(16)}/${(p >>> 0).toString(16)}`;
}

const mountStarted = performance.now();
document.addEventListener(
  'detail:mount-requested',
  () => {
    window.parent?.postMessage({ type: 'detail:mount-requested', t: mountStarted }, '*');
  },
  { once: true },
);

const params = new URLSearchParams(location.search);
const requestedBatch = params.get('batch');
const primary: BatchCode = isBatchCode(requestedBatch) ? requestedBatch : 'A';
const compareCode = params.get('compare');
const compare: BatchCode | null = isBatchCode(compareCode) && compareCode !== primary ? compareCode : null;
const mode: RenderMode = params.get('mode') === 'full' ? 'full' : 'optimized';

const model = modelFor(primary);
if (compare) model.setCompare(compare);

const stage = document.querySelector<HTMLElement>('#plot-stage');
const canvas = document.querySelector<HTMLCanvasElement>('#plot');
const nav = document.querySelector<HTMLCanvasElement>('#navigator');
const tooltip = document.querySelector<HTMLElement>('#tooltip');
const windowCopy = document.querySelector<HTMLElement>('#window-copy');
const brushButton = document.querySelector<HTMLButtonElement>('#tool-brush');
const zoomInButton = document.querySelector<HTMLButtonElement>('#tool-zoom-in');
const zoomOutButton = document.querySelector<HTMLButtonElement>('#tool-zoom-out');
const resetButton = document.querySelector<HTMLButtonElement>('#tool-reset');
const batchButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-batch]')];
const compareButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-compare]')];
const pinButton = document.querySelector<HTMLButtonElement>('#tool-pin');
const pinTable = document.querySelector<HTMLTableSectionElement>('#pin-rows');
const pinEmpty = document.querySelector<HTMLElement>('#pin-empty');
const pinClear = document.querySelector<HTMLButtonElement>('#pin-clear');
const readingRows = document.querySelector<HTMLTableSectionElement>('#reading-rows');
const readingNote = document.querySelector<HTMLElement>('#reading-note');
const selectionReadout = document.querySelector<HTMLElement>('#selection-readout');
const selectionEmpty = document.querySelector<HTMLElement>('#selection-empty');
const statPrimary = document.querySelector<HTMLElement>('#stat-primary');
const statCompare = document.querySelector<HTMLElement>('#stat-compare');
const windowReadout = document.querySelector<HTMLElement>('#window-readout');
const themeButton = document.querySelector<HTMLButtonElement>('#theme-toggle');
const pointsReadout = document.querySelector<HTMLElement>('#points-readout');
const perfHud = document.querySelector<HTMLElement>('#perf-hud');

if (!stage || !canvas || !nav || !tooltip) throw new Error('detail page is missing its chart elements');
const plotStage: HTMLElement = stage;

const requests: string[] = [];

/** Bounded request log: enough to prove ordering, never a leak. */
function logRequest(kind: string): void {
  requests.push(kind);
  if (requests.length > 500) requests.splice(0, requests.length - 500);
}
const frames: FrameSample[] = [];
let selectionUpdate: { index: number; selectionCount: number; atMs: number; inputAtMs: number } | null = null;
let selectionSeq = 0;
let lastPaintMs = 0;

const plot = new Plot({
  model,
  canvas,
  stage,
  nav,
  tooltip,
  mode,
  onSelection(selection, inputAt) {
    // Commit synchronously on release: this instant ends the selection request.
    selectionSeq += 1;
    model.setSelection(selection);
    selectionUpdate = {
      index: selectionSeq,
      selectionCount: selection?.sampleCount ?? 0,
      atMs: performance.now(),
      inputAtMs: inputAt,
    };
    logRequest(`selection:${selectionSeq}`);
    renderInspector();
  },
  onWindowInput(window) {
    logRequest('window');
    applyWindow(window);
    scheduleFrame();
  },
  onDrawn(_snapshot, info) {
    if (frames.length > 4000) frames.shift();
    const now = performance.now();
    const prev = lastPaintMs;
    lastPaintMs = now;
    if (prev > 0 && now - prev > 0.5) frames.push({ t: now, gap: now - prev });
    // The draw is the source of truth for point counts; reflect it on the same frame.
    if (pointsReadout) {
      pointsReadout.textContent = `${info.points.toLocaleString('zh-CN')} 点 · ${info.drawMs.toFixed(1)} ms/帧`;
    }
  },
});

let brushMode = false;
let pinMode = false;

function applyWindow(next: WindowRange): void {
  model.setWindow(clampWindow(next, model.durationMs));
  scheduleFrame();
  scheduleInspector();
}

function scheduleFrame(): void {
  requestAnimationFrame(() => plot.invalidate());
}

let inspectorFrame = 0;
function scheduleInspector(): void {
  if (inspectorFrame) return;
  inspectorFrame = requestAnimationFrame(() => {
    inspectorFrame = 0;
    renderInspector();
  });
}

function renderInspector(): void {
  const snap = model.snapshot();
  const stats = model.seriesStats();
  const span = snap.window.t1 - snap.window.t0;

  if (windowCopy) {
    windowCopy.textContent = `${formatTimestamp(snap.window.t0)} – ${formatTimestamp(snap.window.t1)} · ${spanLabel(span)}`;
  }
  if (windowReadout) {
    windowReadout.textContent = `${formatTimestamp(snap.window.t0)} – ${formatTimestamp(snap.window.t1)}`;
  }
  renderStats(statPrimary, stats[0], snap.primary);
  renderStats(statCompare, stats[1], snap.compare);

  renderSelection(snap.selection, snap.window);
  renderReadings(snap);
  renderPins(snap.pins);
  renderBatchButtons(snap.primary, snap.compare);
}

function renderStats(
  host: HTMLElement | null,
  stats: { title: string; code: BatchCode; visibleCount: number; minV: number; maxV: number; avgV: number; gapCount: number } | undefined,
  code: BatchCode | null,
): void {
  if (!host) return;
  if (!stats || !code) {
    host.replaceChildren();
    host.dataset.empty = 'true';
    const h = document.createElement('p');
    h.className = 'stat-empty';
    h.textContent = host.id === 'stat-compare' ? '未选择对照批次' : '—';
    host.append(h);
    return;
  }
  host.dataset.empty = 'false';
  host.replaceChildren();
  const head = document.createElement('div');
  head.className = 'stat-head';
  const key = document.createElement('i');
  key.className = 'line-key';
  key.style.background = SERIES_COLORS[code][document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'] as string;
  const title = document.createElement('span');
  title.textContent = `${code} · ${stats.title}`;
  head.append(key, title);

  const grid = document.createElement('dl');
  grid.className = 'stat-grid';
  addDl(grid, '窗口内读数', stats.visibleCount.toLocaleString('zh-CN'));
  addDl(grid, '可见区间', `${moisturePct(stats.minV)} – ${moisturePct(stats.maxV)}`);
  addDl(grid, '窗口均值', moisturePct(stats.avgV));
  addDl(grid, '断档', `${stats.gapCount} 段`);
  host.append(head, grid);
}

function addDl(dl: HTMLElement, label: string, value: string): void {
  const dt = document.createElement('dt');
  dt.textContent = label;
  const dd = document.createElement('dd');
  dd.textContent = value;
  dl.append(dt, dd);
}

/**
 * The no-hover path to values: every readable value is also reachable in this table.
 * Narrow windows list every reading; wide windows list an even spread plus the extremes.
 */
function renderReadings(snap: ReturnType<typeof model.snapshot>): void {
  if (!readingRows) return;
  readingRows.replaceChildren();
  const codes = snap.compare ? [snap.primary, snap.compare] : [snap.primary];
  let total = 0;
  for (const code of codes) {
    const list = model.visibleReadings(code, 60);
    total += list.length;
    for (const r of list) {
      const tr = document.createElement('tr');
      const batch = document.createElement('td');
      const key = document.createElement('i');
      key.className = 'line-key';
      key.style.background = SERIES_COLORS[code][document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'] as string;
      batch.append(key, document.createTextNode(` ${code}`));
      const idx = document.createElement('td');
      idx.textContent = `${r.index}`;
      const time = document.createElement('td');
      time.textContent = formatTimestamp(r.time);
      const value = document.createElement('td');
      value.textContent = moisturePct(r.value, 3);
      tr.append(batch, idx, time, value);
      tr.addEventListener('click', () => {
        const half = Math.max(20_000, (model.window.t1 - model.window.t0) / 8);
        applyWindow({ t0: r.time - half, t1: r.time + half });
      });
      readingRows.append(tr);
    }
  }
  if (readingNote) {
    const span = snap.window.t1 - snap.window.t0;
    const complete = total / Math.max(1, codes.length) <= 60;
    readingNote.textContent = complete
      ? `窗口 ${spanLabel(span)}，区间内 ${total} 条读数全部列出（含极值）。`
      : `窗口 ${spanLabel(span)} 较宽：每批给出 60 条等距读数加极值，共 ${total} 行；收窄窗口看全部。`;
  }
}

function renderSelection(selection: ReturnType<typeof model.snapshot>['selection'], win: WindowRange): void {
  if (!selectionReadout || !selectionEmpty) return;
  if (!selection) {
    selectionReadout.hidden = true;
    selectionEmpty.hidden = false;
    return;
  }
  selectionReadout.hidden = false;
  selectionEmpty.hidden = true;
  selectionReadout.replaceChildren();
  const list = document.createElement('ul');
  list.className = 'kv';
  addLi(list, '原始索引', `${selection.fromIndex} – ${selection.toIndex}`);
  addLi(list, '读数条数', `${selection.sampleCount.toLocaleString('zh-CN')} 条`);
  addLi(list, '批次时钟', `${formatTimestamp(selection.fromTime)} – ${formatTimestamp(selection.toTime)}`);
  addLi(list, '跨度', spanLabel(selection.toTime - selection.fromTime));
  // Selection is independent of the current window; show how much of it is on screen.
  const visible = Math.max(
    0,
    Math.min(selection.toTime, win.t1) - Math.max(selection.fromTime, win.t0),
  );
  addLi(list, '窗口内占比', `${Math.round((visible / Math.max(1, selection.toTime - selection.fromTime)) * 100)}%`);
  selectionReadout.append(list);
}

function addLi(list: HTMLElement, label: string, value: string): void {
  const li = document.createElement('li');
  const k = document.createElement('span');
  k.textContent = label;
  const v = document.createElement('span');
  v.textContent = value;
  li.append(k, v);
  list.append(li);
}

function renderPins(pins: ReturnType<typeof model.snapshot>['pins']): void {
  if (!pinTable) return;
  pinTable.replaceChildren();
  if (pinEmpty) pinEmpty.hidden = pins.length > 0;
  for (const pin of pins) {
    const tr = document.createElement('tr');
    const idx = document.createElement('td');
    idx.textContent = `${pin.index}`;
    const code = document.createElement('td');
    const key = document.createElement('i');
    key.className = 'line-key';
    key.style.background = SERIES_COLORS[pin.code][document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'] as string;
    code.append(key, document.createTextNode(` ${pin.code}`));
    const time = document.createElement('td');
    time.textContent = formatTimestamp(pin.time);
    const value = document.createElement('td');
    value.textContent = moisturePct(pin.value, 2);
    const note = document.createElement('td');
    note.textContent = pin.inGap
      ? `断档内点击（缺 ${pin.gap?.length ?? 0} 条），取最近读数`
      : '原始读数';
    const del = document.createElement('td');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pin-del';
    btn.textContent = '移除';
    btn.setAttribute('aria-label', `移除定位线 ${pin.index}`);
    btn.addEventListener('click', () => {
      model.removePin(pin.id);
      renderInspector();
    });
    del.append(btn);
    tr.addEventListener('click', (event) => {
      if (event.target === btn) return;
      const span = model.window.t1 - model.window.t0;
      applyWindow({ t0: pin.time - span / 2, t1: pin.time + span / 2 });
    });
    tr.append(code, idx, time, value, note, del);
    pinTable.append(tr);
  }
}


function renderBatchButtons(activePrimary: BatchCode, activeCompare: BatchCode | null): void {
  for (const btn of batchButtons) {
    const code = btn.dataset.batch as BatchCode;
    btn.setAttribute('aria-pressed', String(code === activePrimary));
    btn.dataset.active = String(code === activePrimary);
  }
  for (const btn of compareButtons) {
    const code = btn.dataset.compare as BatchCode;
    btn.setAttribute('aria-pressed', String(code === activeCompare));
    btn.dataset.active = String(code === activeCompare);
  }
  const t = document.querySelector<HTMLElement>('#batch-title');
  if (t) t.textContent = BATCH_META[activePrimary].title;
}

function selectPrimary(code: BatchCode): void {
  logRequest(`primary:${code}`);
  // Always apply in place: a batch switch that lands mid-drag must not discard the
  // newest window; the next frame simply reads the swapped model.
  model.setPrimary(code);
  renderInspector();
  scheduleFrame();
  askHostForBatch();
}


function selectCompare(code: BatchCode | null): void {
  logRequest(`compare:${code ?? 'none'}`);
  model.setCompare(code);
  renderInspector();
  scheduleFrame();
  askHostForBatch();
}

function setBrushMode(on: boolean): void {
  brushMode = on;
  pinMode = false;
  plot.setBrushMode(on);
  brushButton?.setAttribute('aria-pressed', String(on));
  if (pinButton) pinButton.setAttribute('aria-pressed', 'false');
  if (on) {
    plotStage.dataset.hint = '在图上拖出区间';
  } else {
    delete plotStage.dataset.hint;
  }
}

function setPinMode(on: boolean): void {
  pinMode = on;
  if (on) {
    brushMode = false;
    plot.setBrushMode(false);
    brushButton?.setAttribute('aria-pressed', 'false');
  }
  pinButton?.setAttribute('aria-pressed', String(on));
  if (on) plotStage.dataset.hint = '点图放置定位线（按批次记账）';
  else delete plotStage.dataset.hint;
}

canvas.addEventListener('click', (event) => {
  if (!pinMode) return;
  const win = model.window;
  const rect = canvas.getBoundingClientRect();
  const plotW = rect.width - 62 - 18;
  const t = win.t0 + Math.min(1, Math.max(0, (event.offsetX - 62) / plotW)) * (win.t1 - win.t0);
  const pin = model.addPin(model.primary, t);
  if (pin) {
    logRequest('pin');
    renderInspector();
    scheduleFrame();
  }
});

brushButton?.addEventListener('click', () => setBrushMode(!brushMode));
pinButton?.addEventListener('click', () => setPinMode(!pinMode));
pinClear?.addEventListener('click', () => {
  model.clearPins();
  renderInspector();
  scheduleFrame();
});
zoomInButton?.addEventListener('click', () => {
  const span = model.window;
  applyWindow(zoomBy(span, 1 / 1.8));
});
zoomOutButton?.addEventListener('click', () => {
  const span = model.window;
  applyWindow(zoomBy(span, 1.8));
});
resetButton?.addEventListener('click', () => {
  logRequest('reset');
  model.resetWindow();
  renderInspector();
  scheduleFrame();
});

function zoomBy(win: WindowRange, factor: number): WindowRange {
  const mid = (win.t0 + win.t1) / 2;
  const span = (win.t1 - win.t0) * factor;
  return { t0: mid - span / 2, t1: mid + span / 2 };
}

for (const btn of batchButtons) {
  btn.addEventListener('click', () => {
    const code = btn.dataset.batch;
    if (isBatchCode(code)) selectPrimary(code);
  });
}
for (const btn of compareButtons) {
  btn.addEventListener('click', () => {
    const code = btn.dataset.compare;
    if (!isBatchCode(code)) return;
    if (model.compare === code) selectCompare(null);
    else selectCompare(code);
  });
}

function setTheme(dark: boolean): void {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  localStorage.setItem('drying-theme', dark ? 'dark' : 'light');
  window.parent?.postMessage({ type: 'theme', theme: dark ? 'dark' : 'light' }, '*');
  renderInspector();
  scheduleFrame();
}

themeButton?.addEventListener('click', () => {
  setTheme(document.documentElement.dataset.theme !== 'dark');
});

const savedTheme = localStorage.getItem('drying-theme');
if (savedTheme === 'dark' || savedTheme === 'light') {
  document.documentElement.dataset.theme = savedTheme;
} else {
  document.documentElement.dataset.theme = 'light';
}

window.addEventListener('message', (event) => {
  const data = event.data as { type?: string; theme?: string } | null;
  if (data && data.type === 'bench:clear-frames') {
    frames.length = 0;
    return;
  }
  if (data && data.type === 'bench:selection') {
    model.setSelection(model.selectionFromTimes(event.data.t0, event.data.t1));
    renderInspector();
    scheduleFrame();
    return;
  }
  if (data && data.type === 'theme' && (data.theme === 'dark' || data.theme === 'light')) {
    document.documentElement.dataset.theme = data.theme;
    renderInspector();
    scheduleFrame();
  }
});

// Detail asks the host to swap batches rather than mutating its own route: one owner.
function askHostForBatch(): void {
  const snap = model.snapshot();
  try {
    if (window.parent !== window) {
      window.parent.postMessage({ type: 'detail:batch', code: snap.primary, compare: snap.compare }, '*');
    }
  } catch {
    // Cross-origin or detached frame: local model is still correct.
  }
}

window.addEventListener('keydown', (event) => {
  const alt = event.altKey;
  if (event.key === 'Escape') {
    if (brushMode || pinMode) {
      setBrushMode(false);
      setPinMode(false);
    } else {
      // Keys do not bubble across the frame boundary; ask the host to leave detail.
      window.parent?.postMessage({ type: 'detail:escape' }, '*');
    }
  } else if (event.key === 'ArrowLeft') applyWindow(panBy(model.window, alt ? -4 : -0.5));
  else if (event.key === 'ArrowRight') applyWindow(panBy(model.window, alt ? 4 : 0.5));
  else if (event.key === '=' || event.key === '+') applyWindow(zoomBy(model.window, 1 / 1.8));
  else if (event.key === '-') applyWindow(zoomBy(model.window, 1.8));
  else if (event.key === '0') applyWindow({ t0: 0, t1: model.durationMs });
});

function panBy(win: WindowRange, fraction: number): WindowRange {
  const span = win.t1 - win.t0;
  return { t0: win.t0 + span * fraction, t1: win.t1 + span * fraction };
}

// First responsive read: paint names/stats immediately, then flag the frame ready.
renderInspector();
scheduleFrame();

const api: PerfApi = {
  ready: true,
  bootMs: performance.now(),
  mode,
  requests,
  frames,
  clearFrames() {
    frames.length = 0;
    // Drop the carry-over paint time so the first gap after clearing isn't the idle gap.
    lastPaintMs = 0;
  },
  lastDraw() {
    const info = plot.lastInfo;
    return { mode: info.mode, points: info.points, drawMs: info.drawMs };
  },

  lastSelectionUpdate() {
    return selectionUpdate;
  },
  requestCount() {
    return requests.length;
  },
  window() {
    return model.window;
  },
  checksum() {
    const snap = model.snapshot();
    const batches: Record<string, string> = {};
    let total = 0;
    for (const code of snap.compare ? [snap.primary, snap.compare] : [snap.primary]) {
      batches[code] = checksumOf(code);
      total += model.dataOf(code).values.length;
    }
    return { batches, total };
  },
  setWindow(t0: number, t1: number) {
    applyWindow({ t0, t1 });
    return new Promise((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => resolve({ window: model.window, drawMs: plot.lastInfo.drawMs, points: plot.lastInfo.points }));
      });
    });
  },
};

window.__perf = api;
requests.length = 0;

window.parent?.postMessage({ type: 'detail:ready', code: primary, mode }, '*');

if (perfHud) {
  setInterval(() => {
    const info = plot.lastInfo;
    perfHud.textContent = `${mode} · ${info.points.toLocaleString('zh-CN')} 点 · ${info.drawMs.toFixed(1)} ms/帧`;
  }, 500);
}

