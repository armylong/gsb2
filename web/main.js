// The always-loaded entry: wire the ruler, keep the replay module un-fetched until asked.
// Prefetch is deliberately disabled so the first replay request is measurable.

import { mountRuler } from './ui.js';
import { createLayoutLog } from './measure.js';

const params = new URLSearchParams(location.search);
const paramsObj = Object.fromEntries(params);
window.__RULER_PARAMS = paramsObj;

const root = document.getElementById('app');

const logToggle = document.getElementById('log-toggle');
const logBox = document.getElementById('log');
let renderingLog = false;

const layoutLog = createLayoutLog({
  onChange(s) {
    if (logToggle) logToggle.textContent = `布局读 ${s.layouts} / 写 ${s.writes}${s.active ? ' · 录制中' : ''}`;
    renderScheduled();
  },
});

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderLog(entries) {
  if (!logBox || renderingLog) return;
  renderingLog = true;
  const rows = entries.slice(-200).map((e) => {
    const cls = ['row', e.role];
    if (e.forced) cls.push('forced');
    if (e.skipped) cls.push('skipped');
    const tag = e.role === 'read'
      ? (e.forced ? `读 #${e.seq} 触发layout` : `读 #${e.seq}`)
      : `写 #${e.seq}${e.skipped ? ' 跳过' : ''}`;
    const val = e.value == null ? '' : String(e.value);
    return `<div class="${cls.join(' ')}"><span>${tag}</span><span>${escapeHtml(e.op)} · ${escapeHtml(String(e.target || ''))}${e.bulk ? ' ×' + e.bulk : ''} <span class="v">${escapeHtml(val)}</span></span></div>`;
  });
  logBox.innerHTML = rows.length ? rows.join('') : '<div class="row empty">暂无记录</div>';
  logBox.scrollTop = logBox.scrollHeight;
  const forced = entries.filter((e) => e.forced).slice(-1)[0];
  if (forced) note(`强制布局来自 #${forced.seq} ${forced.op} · ${forced.target}；它前面是写、后面紧跟写 #${forced.seq + 1}`);
  renderingLog = false;
}

let renderQueued = false;
function renderScheduled() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; renderLog(layoutLog.entries()); });
}

function refreshLog() {
  renderLog(layoutLog.entries());
}

function note(text) {
  const el = document.getElementById('replay-note');
  if (el && !el.dataset.locked) el.textContent = text;
}

function endGesture() {
  const s = layoutLog.end();
  const forced = layoutLog.entries().filter((e) => e.forced);
  if (!isDiag) return;
  const lastWrite = layoutLog.entries().filter((e) => e.role === 'write' && !e.skipped).slice(-1)[0];
  note(forced.length
    ? `手势中布局 ${s.layouts} 次；首次由 #${forced[0].seq} ${forced[0].op}（${forced[0].target}）触发；最后一次写 #${lastWrite ? lastWrite.seq : '-'}`
    : `手势中 0 次布局；写 ${s.writes} 次，跳过 ${s.skipped} 次`);
}

const logClear = document.getElementById('log-clear');
if (logClear) {
  logClear.addEventListener('click', () => { layoutLog.begin(); });
}
if (logBox) {
  layoutLog.begin();
  window.__gestureStart = () => layoutLog.begin();
  window.__gestureEnd = () => layoutLog.end();
  window.__gestureStats = () => layoutLog.stats();
  window.__gestureEntries = () => layoutLog.entries();
}

const isDiag = paramsObj.diag === '1';
if (isDiag) document.body.classList.add('diag');
const variant = paramsObj.variant === 'churn' ? 'churn' : 'clean';

const ruler = mountRuler(root, {
  variant,
  log: isDiag ? layoutLog : null,
  onGesture(phase) {
    if (!isDiag) return;
    if (phase === 'start') layoutLog.begin();
    else endGesture();
  },
  onReading(r) {
    window.__reading = r;
    const out = document.getElementById('live-out');
    if (out) out.textContent = r.text;
  },
});

let replayMod = null;
let replayRunning = false;
let replaySignal = null;
let loadMs = null;
let loadNote = document.getElementById('replay-note');
let replayBtn = document.getElementById('replay');
let replayFrames = document.getElementById('replay-frames');

// Expose a small test/bench surface; no replay code is imported to build it.
window.__ruler = {
  ruler,
  state: () => ruler.state,
  reading: () => ruler.reading(),
  setMm: (v, src) => ruler.setMm(v, src),
  setUnit: (u) => ruler.setUnit(u),
  setOffset: (x, y) => ruler.setOffset(x, y),
  reset: () => ruler.reset(),
  variant,
  params: paramsObj,
  gestureStart: () => layoutLog.begin(),
  gestureEnd: () => layoutLog.end(),
  gestureStats: () => layoutLog.stats(),
  gestureEntries: () => layoutLog.entries(),
  replayLoaded: () => Boolean(replayMod),
  async loadReplay() {
    if (replayMod) return replayMod;
    const t0 = performance.now();
    replayMod = await import('./replay.js');
    loadMs = performance.now() - t0;
    document.documentElement.dataset.replayLoaded = '1';
    if (loadNote) loadNote.textContent = `回放模块已加载 ${loadMs.toFixed(1)} ms`;
    return replayMod;
  },
  async replay(opts = {}) {
    await window.__ruler.loadReplay();
    if (replayRunning) return { busy: true };
    replayRunning = true;
    replaySignal = new AbortController();
    ruler.reset();
    const t0 = performance.now();
    const report = await replayMod.playReplay(ruler, {
      total: Number(opts.total) || 220,
      signal: replaySignal.signal,
      onFrame(f, i) {
        window.__reading = ruler.reading();
        if (replayFrames) replayFrames.textContent = String(i);
      },
    });
    const wall = performance.now() - t0;
    replayRunning = false;
    window.__replayReport = Object.assign({ loadMs, width: ruler.geometry().stage.w, wall }, report);
    if (loadNote) loadNote.textContent = `回放完成 · ${report.total} 帧 · ${report.fps.toFixed(1)} fps`;
    const out = document.getElementById('live-out');
    if (out) out.textContent = ruler.reading().text;
    return window.__replayReport;
  },
  stopReplay() { if (replaySignal) replaySignal.abort(); },
  geometry: () => ruler.geometry('外部查询'),
  flush: () => ruler.flush(),
};

// One-time replay drawer: the first click is what triggers the import.
if (replayBtn) {
  replayBtn.addEventListener('click', async () => {
    replayBtn.disabled = true;
    replayBtn.textContent = '加载回放…';
    const wasDiag = Boolean(layoutLog.stats().active);
    if (isDiag) layoutLog.begin();
    try {
      const report = await window.__ruler.replay({ total: 220 });
      replayBtn.textContent = report && report.aborted ? '回放已中止' : '回放完成';
    } catch (err) {
      replayBtn.textContent = '回放失败';
      console.error(err);
    } finally {
      replayBtn.disabled = false;
      if (isDiag) {
        const s = layoutLog.end();
        if (loadNote) {
          loadNote.textContent = `回放 ${s.entries} 条读写记录 · 强制布局 ${s.layouts} 次 · 跳过写 ${s.skipped} 次`;
          loadNote.dataset.locked = '1';
        }
        if (!wasDiag) refreshLog();
      }
    }
  });
}

if (paramsObj.autorun) {
  window.__ruler.replay({ total: Number(paramsObj.total) || 220 }).catch(() => {});
}



document.documentElement.dataset.ready = '1';
