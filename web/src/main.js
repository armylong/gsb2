// 页面入口：只启动基础彩图浏览（viewer + palette 静态依赖）。
// 取样模块（含全精度数值场）在用户第一次打开开关时才动态 import / fetch。
import { ThermalViewer } from './viewer.js';

const params = new URLSearchParams(location.search);
const ENGINE = params.get('engine') === 'legacy' ? 'legacy' : 'fast';

const $ = (id) => document.getElementById(id);

const els = {
  engineBadge: $('engine-badge'),
  dataBadge: $('data-badge'),
  toast: $('toast'),
  statusLine: $('status-line'),
  heatCanvas: $('heat-canvas'),
  overlayCanvas: $('overlay-canvas'),
  stageHint: $('stage-hint'),
  stageLoading: $('stage-loading'),
  stageLoadingText: $('stage-loading-text'),
  colorbar: $('colorbar'),
  cbMax: $('cb-max'),
  cbMid: $('cb-mid'),
  cbMin: $('cb-min'),
  cbUnit: $('cb-unit'),
  unitSegment: $('unit-segment'),
  rangeSegment: $('range-segment'),
  rangeMinInput: $('range-min-input'),
  rangeMaxInput: $('range-max-input'),
  paletteSelect: $('palette-select'),
  dataSourceNote: $('data-source-note'),
  sampleToggle: $('sample-toggle'),
  sampleToggleText: $('sample-toggle-text'),
  windowSize: $('window-size'),
  readoutCard: $('readout-card'),
  readoutValue: $('readout-value'),
  readoutUnit: $('readout-unit'),
  readoutCoord: $('readout-coord'),
  extMaxValue: $('ext-max-value'),
  extMaxUnit: $('ext-max-unit'),
  extMaxCoord: $('ext-max-coord'),
  extMinValue: $('ext-min-value'),
  extMinUnit: $('ext-min-unit'),
  extMinCoord: $('ext-min-coord'),
  extAvgValue: $('ext-avg-value'),
  extAvgUnit: $('ext-avg-unit'),
  extAvgCoord: $('ext-avg-coord'),
  readoutNote: $('readout-note'),
};

function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { els.toast.hidden = true; }, 4200);
}

// ---------- 性能采集（页面侧证据；基准脚本通过 window.__THERMAL__.bench 读取） ----------
const perf = { longtasks: [], pointerEvents: [] };
try {
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      perf.longtasks.push({ startTime: e.startTime, duration: e.duration, name: e.name });
    }
  }).observe({ entryTypes: ['longtask'] });
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      if (e.name === 'pointermove') {
        perf.pointerEvents.push({
          startTime: e.startTime,
          duration: e.duration,
          processingStart: e.processingStart,
          processingEnd: e.processingEnd,
        });
      }
    }
  }).observe({ type: 'event', durationThreshold: 0 });
} catch (err) {
  console.warn('PerformanceObserver 不可用', err);
}

const benchApi = {
  ledger: [],
  marks: [],
  perf,
  frameTicks: [],
  push(rec) {
    this.ledger.push(rec);
    if (this.ledger.length > 8000) this.ledger.shift();
  },
  reset() {
    this.ledger.length = 0;
    this.marks.length = 0;
    this.frameTicks.length = 0;
    perf.longtasks.length = 0;
    perf.pointerEvents.length = 0;
  },
  mark(name) {
    const t = performance.now();
    this.marks.push({ name, t });
    try { performance.mark(`thermal:${name}`); } catch { /* noop */ }
  },
};

// 全局帧间隔监视：无论哪条引擎路径都记录 rAF 节拍，用于量化拖动期间的掉帧/停顿。
let lastFrameT = performance.now();
function frameMonitor(t) {
  benchApi.frameTicks.push({ t: Math.round(t * 100) / 100, dt: Math.round((t - lastFrameT) * 100) / 100 });
  lastFrameT = t;
  if (benchApi.frameTicks.length > 6000) benchApi.frameTicks.shift();
  requestAnimationFrame(frameMonitor);
}
requestAnimationFrame(frameMonitor);

const viewer = new ThermalViewer({
  heatCanvas: els.heatCanvas,
  colorbarCanvas: els.colorbar,
  tickMax: els.cbMax,
  tickMid: els.cbMid,
  tickMin: els.cbMin,
  cbUnit: els.cbUnit,
  status: els.statusLine,
});

// ---------- 取样开关状态机：off -> loading -> on；loading 中再点 = 取消 ----------
let phase = 'off'; // 'off' | 'loading' | 'on'
let generation = 0;
let controller = null;
let windowRadius = Number(els.windowSize.value) || 10;

window.__THERMAL__ = {
  version: 1,
  engine: ENGINE,
  errors: [],
  get samplingPhase() { return phase; },
  get samplingReady() { return phase === 'on' && !!controller; },
  getState: () => (controller ? controller.getState() : null),
  getDims: () => (viewer.meta ? { width: viewer.meta.width, height: viewer.meta.height } : null),
  getViewRect: () => {
    const r = viewer.getRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  },
  getScale: () => viewer.getScaleSnapshot(),
  bench: benchApi,
};
window.addEventListener('error', (e) => {
  window.__THERMAL__.errors.push({ kind: 'error', message: String(e.message), at: performance.now() });
});
window.addEventListener('unhandledrejection', (e) => {
  window.__THERMAL__.errors.push({ kind: 'rejection', message: String(e.reason && e.reason.message || e.reason), at: performance.now() });
});

function renderToggleState() {
  const on = phase === 'on';
  const loading = phase === 'loading';
  els.sampleToggle.setAttribute('aria-checked', String(on));
  els.sampleToggle.classList.toggle('is-loading', loading);
  els.sampleToggleText.textContent = loading ? '加载中…' : on ? '已开启' : '已关闭';
  els.stageLoading.hidden = !loading;
  els.readoutCard.classList.toggle('is-active', on);
  els.readoutNote.textContent = on
    ? '读数与十字线同帧更新；极值来自加载的全精度温度场。'
    : '取样未开启：页面只运行基础彩图浏览。';
}

async function enableSampling() {
  const gen = ++generation;
  phase = 'loading';
  renderToggleState();
  els.stageLoadingText.textContent = ENGINE === 'legacy'
    ? '正在加载旧架构对照模块与数值场…'
    : '正在加载取样模块与数值场…';
  try {
    const { createSampling } = await import('./sampling/sampling.js');
    if (gen !== generation) return; // 加载期间被取消
    const c = await createSampling({
      viewer,
      overlayCanvas: els.overlayCanvas,
      els,
      bench: benchApi,
      engine: ENGINE,
      radius: windowRadius,
    });
    if (gen !== generation) { c.dispose(); return; } // 晚到的模块/数据：直接丢弃，绝不挂载
    controller = c;
    controller.mount();
    phase = 'on';
    renderToggleState();
    benchApi.mark('sampling-on');
  } catch (err) {
    console.error('取样加载失败', err);
    if (gen !== generation) return;
    phase = 'off';
    renderToggleState();
    showToast(`取样功能加载失败：${err.message || err}`);
  }
}

function disableSampling() {
  generation += 1; // 使任何在途加载结果失效
  try { controller?.dispose(); } catch (err) { console.error(err); }
  controller = null;
  phase = 'off';
  renderToggleState();
  benchApi.mark('sampling-off');
}

els.sampleToggle.addEventListener('click', () => {
  if (phase === 'on') disableSampling();
  else if (phase === 'loading') disableSampling(); // 加载中点击 = 取消，晚来结果由代际守卫丢弃
  else enableSampling();
});

// ---------- 温标单位 ----------
els.unitSegment.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-unit]');
  if (!btn) return;
  for (const b of els.unitSegment.querySelectorAll('.seg-btn')) {
    const active = b === btn;
    b.classList.toggle('is-active', active);
    b.setAttribute('aria-pressed', String(active));
  }
  viewer.setUnit(btn.dataset.unit);
  controller?.rerender();
});

// ---------- 量程预设 ----------
function syncPresetActive(value) {
  for (const b of els.rangeSegment.querySelectorAll('.seg-btn')) {
    const active = b.dataset.rangePreset === value;
    b.classList.toggle('is-active', active);
    b.setAttribute('aria-pressed', String(active));
  }
}
els.rangeSegment.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-range-preset]');
  if (!btn) return;
  const p = btn.dataset.rangePreset;
  syncPresetActive(p);
  if (p === 'auto') {
    viewer.setRange('auto');
    els.rangeMinInput.value = '';
    els.rangeMaxInput.value = '';
  } else {
    const [lo, hi] = p.split(',').map(Number);
    viewer.setRange('preset', { minC: lo, maxC: hi });
    els.rangeMinInput.value = lo;
    els.rangeMaxInput.value = hi;
  }
  controller?.rerender();
});

function commitCustomRange() {
  const lo = Number(els.rangeMinInput.value);
  const hi = Number(els.rangeMaxInput.value);
  if (els.rangeMinInput.value === '' || els.rangeMaxInput.value === '' || !Number.isFinite(lo) || !Number.isFinite(hi) || lo >= hi) {
    return;
  }
  syncPresetActive(null);
  viewer.setRange('custom', { minC: lo, maxC: hi });
  controller?.rerender();
}
els.rangeMinInput.addEventListener('change', commitCustomRange);
els.rangeMaxInput.addEventListener('change', commitCustomRange);
els.rangeMinInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') els.rangeMaxInput.focus(); });
els.rangeMaxInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') commitCustomRange(); });

// ---------- 色带 / 窗口 ----------
els.paletteSelect.addEventListener('change', () => {
  viewer.setPalette(els.paletteSelect.value);
  controller?.rerender();
});
els.windowSize.addEventListener('change', () => {
  windowRadius = Number(els.windowSize.value) || 10;
  controller?.setRadius(windowRadius);
});

// ---------- 启动基础彩图（不依赖取样模块） ----------
if (ENGINE === 'legacy') {
  els.engineBadge.hidden = false;
  els.engineBadge.textContent = '旧架构对照 · legacy';
  els.engineBadge.dataset.state = 'warn';
} else {
  els.engineBadge.hidden = false;
  els.engineBadge.textContent = '优化路径 · fast';
  els.engineBadge.dataset.state = 'ok';
}

viewer.load()
  .then(() => {
    els.dataBadge.textContent = `内置热图 ${viewer.meta.width}×${viewer.meta.height} · 种子 ${viewer.meta.seed}`;
    els.dataBadge.dataset.state = 'ok';
    if (els.dataSourceNote) {
      els.dataSourceNote.textContent = `数据：固定种子 ${viewer.meta.seed} · ${viewer.meta.width}×${viewer.meta.height} · 本地可重复生成`;
    }
    benchApi.mark('viewer-ready');
  })
  .catch((err) => {
    console.error('彩图加载失败', err);
    els.dataBadge.textContent = '彩图数据加载失败';
    els.dataBadge.dataset.state = 'warn';
    viewer.setStatus(`彩图初始化失败：${err.message || err}`);
    showToast(`彩图加载失败：${err.message || err}`);
  });
